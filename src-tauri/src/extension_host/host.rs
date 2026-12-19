// SPDX-License-Identifier: GPL-3.0-or-later

use super::pack_fs;
use super::permissions::{parse_permissions, requires};
use super::types::{
    AggregatedContributions, ConfigContribution, ExtensionHostStatus, ExtensionPermission,
    ExtensionRuntimeState, FeaturePackManifest, HookContributionView,
    InstallablePack, InstalledPackRecord, PackInstallResult, FEATURE_PACK_API_VERSION,
};
use super::types_v2::{
    Engines, ExtensionContributionsV2, ExtensionKind, ManifestGeneration,
};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// 旧清单标记为不兼容时写入 `last_error` 的前缀，前端据此提示「需重装」。
pub const LEGACY_MANIFEST_MARKER: &str = "legacy-manifest:";

/// 宿主内部统一表示：把两代清单归一化，后续聚合与运行时只看这一层。
#[derive(Debug, Clone)]
struct NormalizedExtension {
    id: String,
    name: String,
    version: String,
    generation: ManifestGeneration,
    kind: ExtensionKind,
    /// 旧枚举权限 + v2 字符串映射；v2 service 档自动补 SpawnSidecar。
    permissions: Vec<ExtensionPermission>,
    contributions: ExtensionContributionsV2,
    main: Option<String>,
    engines: Engines,
    activation_events: Vec<String>,
}

/// In-process Feature Pack host.
#[derive(Default)]
pub struct ExtensionHost {
    /// 本机 Feature Pack 安装根对应的 APPDATA 目录。
    app_data_dir: Mutex<Option<PathBuf>>,
    packs: Mutex<BTreeMap<String, InstalledPackRecord>>,
    pack_contributions: Mutex<BTreeMap<String, ExtensionContributionsV2>>,
    /// 运行时所需的 v2 元数据（main / engines / kind / activationEvents）。
    pack_runtime: Mutex<BTreeMap<String, NormalizedExtension>>,
    /// 按需加载：本会话内已被激活事件唤醒的 pack（不落盘；下次启动重新按需）。
    activated: Mutex<BTreeSet<String>>,
}

impl ExtensionHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn status(&self) -> Result<ExtensionHostStatus, String> {
        let packs = self.packs.lock().map_err(|err| err.to_string())?;
        let installed_count = packs.len();
        let enabled_count = packs
            .values()
            .filter(|pack| pack.state == ExtensionRuntimeState::Enabled)
            .count();
        let crashed_count = packs
            .values()
            .filter(|pack| pack.state == ExtensionRuntimeState::Crashed)
            .count();
        Ok(ExtensionHostStatus {
            api_version: FEATURE_PACK_API_VERSION.to_string(),
            installed_count,
            enabled_count,
            crashed_count,
        })
    }

    /// 从 `{app_data_dir}/feature-packs` 加载已安装 Pack 与启用状态。
    pub fn load_from_disk(&self, app_data_dir: &Path) -> Result<(), String> {
        {
            let mut dir = self.app_data_dir.lock().map_err(|err| err.to_string())?;
            *dir = Some(app_data_dir.to_path_buf());
        }
        let root = pack_fs::packs_root(app_data_dir);
        let state = pack_fs::load_state(&root)?;
        let mut packs = BTreeMap::new();
        let mut contributions = BTreeMap::new();
        let mut runtime = BTreeMap::new();
        if root.is_dir() {
            for entry in fs::read_dir(&root)
                .map_err(|err| format!("Failed to read feature-packs directory: {err}"))?
            {
                let entry =
                    entry.map_err(|err| format!("Failed to read feature-packs entry: {err}"))?;
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with('.') {
                    continue;
                }
                match self.load_pack_record(&path, &state) {
                    Ok((record, normalized)) => {
                        let id = record.id.clone();
                        packs.insert(id.clone(), record);
                        contributions.insert(id.clone(), normalized.contributions.clone());
                        runtime.insert(id, normalized);
                    }
                    Err(err) => {
                        let id = name_str.to_string();
                        packs.insert(
                            id.clone(),
                            InstalledPackRecord {
                                id,
                                name: name_str.to_string(),
                                version: String::new(),
                                state: ExtensionRuntimeState::Crashed,
                                permissions: Vec::new(),
                                install_path: path.to_string_lossy().into_owned(),
                                last_error: Some(err),
                                lazy_activation: false,
                            },
                        );
                    }
                }
            }
        }
        *self.packs.lock().map_err(|err| err.to_string())? = packs;
        *self
            .pack_contributions
            .lock()
            .map_err(|err| err.to_string())? = contributions;
        *self
            .pack_runtime
            .lock()
            .map_err(|err| err.to_string())? = runtime;
        // 激活态只在本次进程会话内有效：启动时一律重新按需。
        if let Ok(mut activated) = self.activated.lock() {
            activated.clear();
        }
        // 1:1 兜底（Q21）：清掉指向已卸载 pack 的孤儿托管记录。尽力而为，不阻断加载。
        let valid_pack_ids: std::collections::BTreeSet<String> = self
            .packs
            .lock()
            .map_err(|err| err.to_string())?
            .keys()
            .cloned()
            .collect();
        if let Err(err) = crate::managed_dependency::registry::prune_orphans(app_data_dir, &valid_pack_ids) {
            eprintln!("managed_dependency prune_orphans failed: {err}");
        }
        // 加载完成后按当前启用 Pack 重算 config schema overlay（使 pack 声明的配置项可落盘）。
        self.sync_config_overlay();
        Ok(())
    }

    /// 从目录或 zip 安装 Feature Pack（默认 Installed，需显式启用）。
    ///
    /// **同一个 id 再装一次 = update**：内部停掉在跑的 sidecar、就地替换目录、保留启用状态，
    /// 由 `install_from_pack_directory` 一次性完成；调用方不需要先卸载再安装。
    pub fn install_pack(&self, source_path: &Path) -> PackInstallResult {
        match self.install_pack_inner(source_path) {
            Ok((pack, previous_version)) => PackInstallResult {
                success: true,
                updated: previous_version.is_some(),
                previous_version,
                pack: Some(pack),
                error: None,
            },
            Err(error) => PackInstallResult {
                success: false,
                updated: false,
                previous_version: None,
                pack: None,
                error: Some(error),
            },
        }
    }

    /// feed「可安装 Store」列表：读 feed manifest 的 packs 段 + 标记本机已装状态（ADR 0022）。
    /// 网络（fetch manifest）由命令层放 spawn_blocking；feed 不可达时传播 Err 供前端提示。
    pub fn list_installable_packs(&self) -> Result<Vec<InstallablePack>, String> {
        let app_data = self.require_app_data_dir()?;
        let cfg = crate::managed_dependency::feed::load_feed(&app_data);
        let manifest = crate::managed_dependency::feed::fetch_manifest(
            &cfg,
            crate::managed_dependency::store::fetch_manifest_text,
        )?;
        let installed: BTreeMap<String, (String, bool)> = self
            .packs
            .lock()
            .map_err(|err| err.to_string())?
            .iter()
            .map(|(id, rec)| {
                (
                    id.clone(),
                    (
                        rec.version.clone(),
                        rec.state == ExtensionRuntimeState::Enabled,
                    ),
                )
            })
            .collect();
        let host_os = crate::platform::current().capabilities().os;
        let packs = manifest.map(|m| m.packs).unwrap_or_default();
        Ok(packs
            .into_iter()
            // Feed metadata carries the same `platforms` declaration as pack.json;
            // filter before the row reaches the UI (defence in depth: install_pack
            // rejects unsupported manifests too).
            .filter(|p| {
                super::platform_support::supports_os(
                    (!p.platforms.is_empty()).then_some(p.platforms.as_slice()),
                    &host_os,
                )
            })
            .map(|p| {
                let known = installed.get(&p.pack_id);
                InstallablePack {
                    installed: known.is_some(),
                    installed_version: known.map(|(version, _)| version.clone()),
                    enabled: known.map(|(_, enabled)| *enabled).unwrap_or(false),
                    pack_id: p.pack_id,
                    name: p.name,
                    version: p.version,
                    install_url: p.install_url,
                    sha256: p.sha256,
                }
            })
            .collect())
    }

    /// 从 feed 安装指定 pack：按 installUrl 下载 zip → SHA-256 校验 → 落临时 → 复用 install_pack。
    /// 默认 Installed（与本地安装一致，需显式启用→切 Managed→provision 产物）。
    pub fn install_pack_from_feed(&self, pack_id: &str) -> Result<PackInstallResult, String> {
        self.install_pack_from_feed_with_progress(pack_id, &|_| {})
    }

    /// [`Self::install_pack_from_feed`] 的进度回调版：异步安装 job 用它发阶段事件。
    /// 回调只作提示，失败不重试、不中断安装。
    pub fn install_pack_from_feed_with_progress(
        &self,
        pack_id: &str,
        progress: &dyn Fn(super::types::InstallPhase),
    ) -> Result<PackInstallResult, String> {
        let app_data = self.require_app_data_dir()?;
        let cfg = crate::managed_dependency::feed::load_feed(&app_data);
        let manifest = crate::managed_dependency::feed::fetch_manifest(
            &cfg,
            crate::managed_dependency::store::fetch_manifest_text,
        )?
        .ok_or_else(|| "extension_host: no feed manifest configured".to_string())?;
        let pack = manifest
            .packs
            .iter()
            .find(|p| p.pack_id == pack_id)
            .ok_or_else(|| format!("pack '{pack_id}' not in feed manifest"))?;
        if !super::platform_support::supports_os(
            (!pack.platforms.is_empty()).then_some(pack.platforms.as_slice()),
            &crate::platform::current().capabilities().os,
        ) {
            return Err(format!(
                "{}pack '{pack_id}' does not support this host",
                super::platform_support::UNSUPPORTED_PLATFORM_MARKER,
            ));
        }
        progress(super::types::InstallPhase::Downloading);
        let bytes = crate::managed_dependency::store::download_verify_url_with_fallback(
            &pack.install_url,
            pack.install_fallback_url.as_deref(),
            &pack.sha256,
            &cfg.allow_hosts,
            crate::managed_dependency::store::http_get_bytes,
        )?;
        progress(super::types::InstallPhase::Installing);
        // 临时目录带 pack id：并行安装多个 pack 时互不删除对方的 zip。
        let tmp_dir = std::env::temp_dir().join(format!(
            "afm-pack-install-{}-{pack_id}",
            std::process::id()
        ));
        fs::create_dir_all(&tmp_dir)
            .map_err(|err| format!("extension_host: pack tmp dir: {err}"))?;
        let zip =
            crate::managed_dependency::store::materialize(&tmp_dir, &format!("{pack_id}.zip"), &bytes)?;
        let result = self.install_pack(&zip);
        let _ = fs::remove_dir_all(&tmp_dir);
        Ok(result)
    }

    pub fn list_packs(&self) -> Result<Vec<InstalledPackRecord>, String> {
        let packs = self.packs.lock().map_err(|err| err.to_string())?;
        let mut list: Vec<_> = packs.values().cloned().collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(list)
    }

    pub fn set_pack_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let app_data = self.require_app_data_dir()?;
        {
            let packs = self.packs.lock().map_err(|err| err.to_string())?;
            let pack = packs
                .get(id)
                .ok_or_else(|| format!("Unknown Feature Pack: {id}"))?;
            if enabled && pack.last_error.is_some() {
                return Err(format!(
                    "Feature Pack '{id}' has no valid manifest and cannot be enabled"
                ));
            }
        }
        if enabled {
            let contribs = self
                .pack_contributions
                .lock()
                .map_err(|err| err.to_string())?;
            if !contribs.contains_key(id) {
                return Err(format!(
                    "Feature Pack '{id}' has no valid manifest and cannot be enabled"
                ));
            }
        }
        let root = pack_fs::packs_root(&app_data);
        pack_fs::write_enabled_state(&root, id, enabled)?;
        let mut packs = self.packs.lock().map_err(|err| err.to_string())?;
        let pack = packs
            .get_mut(id)
            .ok_or_else(|| format!("Unknown Feature Pack: {id}"))?;
        pack.state = if enabled {
            ExtensionRuntimeState::Enabled
        } else {
            ExtensionRuntimeState::Disabled
        };
        if enabled {
            pack.last_error = None;
        }
        let pack_snapshot = pack.clone();
        drop(packs);
        // 停用或按需加载的 pack 不保留激活态：停用后重新启用（惰性）应从休眠开始。
        if !enabled || pack_snapshot.lazy_activation {
            if let Ok(mut activated) = self.activated.lock() {
                activated.remove(id);
            }
        }
        // 1:1 托管记录同步（Q21）：仅对「声明 sidecars 且有 spawnSidecar 权限」的 pack 建/销记录。
        // 尽力而为——注册失败不阻断启用结果（缺失记录时投影面自然回退 config-mode 展示）。
        let contrib = self
            .pack_contributions
            .lock()
            .ok()
            .and_then(|contribs| contribs.get(id).cloned());
        let declares_sidecars = contrib
            .as_ref()
            .map(|c| !c.sidecars.is_empty())
            .unwrap_or(false);
        let shared_source_pack = contrib
            .as_ref()
            .map(super::managed_binding::contrib_is_shared_source)
            .unwrap_or(false);
        if super::managed_binding::pack_eligible_for_managed_sync(
            declares_sidecars,
            super::managed_binding::has_spawn_sidecar_permission(&pack_snapshot.permissions),
        ) {
            let sync = if enabled {
                super::managed_binding::on_pack_enabled(
                    &app_data,
                    &pack_snapshot,
                    id,
                    shared_source_pack,
                )
            } else {
                super::managed_binding::on_pack_disabled(&app_data, id)
            };
            if let Err(err) = sync {
                eprintln!("managed_dependency sync for pack '{id}' failed: {err}");
            }
        }
        // 启用/禁用改变 pack 集合，重算 config schema overlay。
        self.sync_config_overlay();
        Ok(())
    }

    pub fn uninstall_pack(&self, id: &str) -> Result<(), String> {
        let app_data = self.require_app_data_dir()?;
        // 卸载前先终止该 Pack 自启的 sidecar 进程，否则 Windows 文件锁导致目录删除失败 (os error 5)。
        self.stop_pack_runtime(&app_data, id);
        pack_fs::uninstall_pack(&app_data, id)?;
        self.packs
            .lock()
            .map_err(|err| err.to_string())?
            .remove(id);
        self.pack_contributions
            .lock()
            .map_err(|err| err.to_string())?
            .remove(id);
        if let Ok(mut activated) = self.activated.lock() {
            activated.remove(id);
        }
        // 1:1 单写出口（Q21）：卸载 pack 必销其托管记录。尽力而为。
        if let Err(err) = crate::managed_dependency::registry::unregister_for_pack(&app_data, id) {
            eprintln!("managed_dependency unregister for pack '{id}' failed: {err}");
        }
        // 卸载移除 pack，重算 config schema overlay。
        self.sync_config_overlay();
        Ok(())
    }

    /// 仅聚合 Enabled Pack 的贡献。
    pub fn list_contributions(&self) -> Result<AggregatedContributions, String> {
        let packs = self.packs.lock().map_err(|err| err.to_string())?;
        let contribs = self
            .pack_contributions
            .lock()
            .map_err(|err| err.to_string())?;
        let mut aggregated = AggregatedContributions::default();
        for (id, pack) in packs.iter() {
            if pack.state != ExtensionRuntimeState::Enabled {
                continue;
            }
            let Some(contrib) = contribs.get(id) else {
                continue;
            };
            aggregated.side_nav.extend(contrib.side_nav.iter().cloned());
            aggregated.routes.extend(contrib.routes.iter().cloned());
            aggregated
                .commands
                .extend(contrib.commands.iter().cloned());
            aggregated
                .sidecars
                .extend(contrib.sidecars.iter().cloned());
            // 分区导航：聚合时写入来源 packId（= 商店 bid），前端按它稳定排序。
            for section in &contrib.extensions_sections {
                let mut item = section.clone();
                item.pack_id = id.clone();
                aggregated.extensions_sections.push(item);
            }
            // 搜索条目：聚合时写入 packId / packName（副标题显示 Pack 名）。
            for entry in &contrib.search {
                let mut item = entry.clone();
                item.pack_id = Some(id.clone());
                item.pack_name = Some(pack.name.clone());
                aggregated.search.push(item);
            }
            // 配置项：聚合时写入 packId 并把 settingKey 解析为生效 key（显式优先，否则
            // `ext.<packId>.<id>`），与 schema overlay 共用同一真相源，前端直接据此读写。
            for entry in &contrib.config {
                let mut item = entry.clone();
                item.pack_id = Some(id.clone());
                item.pack_name = Some(pack.name.clone());
                item.setting_key = Some(crate::settings::overlay::effective_setting_key(id, entry));
                aggregated.config.push(item);
            }
            // v2 Webview 页面：写入来源 packId，按 order 排序。
            for webview in &contrib.webviews {
                let mut item = webview.clone();
                item.pack_id = Some(id.clone());
                aggregated.webviews.push(item);
            }
            // v2 钩子订阅：带上 packId，前端按事件点分组。
            for hook in &contrib.hooks {
                aggregated.hooks.push(HookContributionView {
                    event: hook.event.clone(),
                    handler: hook.handler.clone(),
                    pack_id: id.clone(),
                });
            }
        }
        aggregated
            .side_nav
            .sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
        aggregated
            .webviews
            .sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
        aggregated
            .search
            .sort_by(|a, b| a.id.cmp(&b.id).then(a.route.cmp(&b.route)));
        aggregated
            .config
            .sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
        Ok(aggregated)
    }

    /// 由当前已启用 Pack 的 `config[]` 声明重算 settings schema overlay，使 pack 配置项
    /// 进入 `definition_map()`、从而通过 `sanitize_document` 落盘。尽力而为——失败仅记日志。
    pub fn sync_config_overlay(&self) {
        let entries = (|| -> Result<Vec<(String, Vec<ConfigContribution>)>, String> {
            let packs = self.packs.lock().map_err(|err| err.to_string())?;
            let contribs = self.pack_contributions.lock().map_err(|err| err.to_string())?;
            let mut entries = Vec::new();
            for (id, pack) in packs.iter() {
                if pack.state != ExtensionRuntimeState::Enabled {
                    continue;
                }
                if let Some(contrib) = contribs.get(id) {
                    if !contrib.config.is_empty() {
                        entries.push((id.clone(), contrib.config.clone()));
                    }
                }
            }
            Ok(entries)
        })();
        match entries {
            Ok(entries) => crate::settings::overlay::sync_pack_configs(entries),
            Err(err) => eprintln!("extension_host sync_config_overlay failed: {err}"),
        }
    }

    /// 取指定 Pack 清单声明的 `config[]`（无论启用与否，供托管 spawn 注入 env 时解析）。
    pub fn pack_config_contributions(&self, id: &str) -> Vec<ConfigContribution> {
        self.pack_contributions
            .lock()
            .ok()
            .and_then(|contribs| contribs.get(id).map(|contrib| contrib.config.clone()))
            .unwrap_or_default()
    }

    fn require_app_data_dir(&self) -> Result<PathBuf, String> {
        self.app_data_dir
            .lock()
            .map_err(|err| err.to_string())?
            .clone()
            .ok_or_else(|| "Feature Pack host has not loaded app data directory".to_string())
    }

    fn install_pack_inner(
        &self,
        source_path: &Path,
    ) -> Result<(InstalledPackRecord, Option<String>), String> {
        let app_data = self.require_app_data_dir()?;
        if source_path.is_dir() {
            return self.install_from_pack_directory(&app_data, source_path);
        }
        if !source_path.is_file() {
            return Err(format!(
                "Feature Pack source not found: {}",
                source_path.display()
            ));
        }
        let root = pack_fs::packs_root(&app_data);
        fs::create_dir_all(&root)
            .map_err(|err| format!("Failed to create feature-packs directory: {err}"))?;
        let staging = root.join(format!(
            ".extract-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        let result = (|| {
            pack_fs::extract_pack_zip(source_path, &staging)?;
            let pack_root = pack_fs::find_pack_root(&staging)?;
            self.install_from_pack_directory(&app_data, &pack_root)
        })();
        let _ = fs::remove_dir_all(&staging);
        result
    }

    fn install_from_pack_directory(
        &self,
        app_data: &Path,
        source_dir: &Path,
    ) -> Result<(InstalledPackRecord, Option<String>), String> {
        let any = pack_fs::read_manifest_any(source_dir)?;
        let normalized = normalize_manifest(any)?;
        // 同 id 已装 = update：先停掉在跑的 sidecar。Windows 上目录里还有被占用的文件时，
        // `commit_staging` 的 rename 会以 os error 5 失败——这一步必须由软件自己做，
        // 而不是把「先卸载再安装」拆给用户。
        let previous_version = self.existing_pack_version(app_data, &normalized.id);
        if previous_version.is_some() {
            self.stop_pack_runtime(app_data, &normalized.id);
        }
        // install_from_directory 会再做一次版本分派校验并原子落盘（旧目录先 park 再替换）。
        pack_fs::install_from_directory(app_data, source_dir)?;
        let mut record = self.remember_installed_pack(app_data, normalized)?;
        if previous_version.is_some() {
            // 目录换过了，旧 pid / 健康态一律作废：不重置的话托管层会以为旧进程还活着，
            // 升级完服务仍在跑旧代码，且再 ensure 也不会重新拉起。
            self.mark_runtime_stale_after_update(app_data, &record.id);
        } else {
            // 新装即启用：装完就能用，不必再让用户去「已安装」手动打开一次开关。
            self.enable_after_install(&mut record);
        }
        Ok((record, previous_version))
    }

    /// 安装后的默认启用。**失败不吞安装结果**——留作 Installed，界面仍有显式启用开关
    /// （典型原因是旧清单没有有效 manifest，这类包本来就不允许启用）。
    fn enable_after_install(&self, record: &mut InstalledPackRecord) {
        if record.last_error.is_some() {
            return;
        }
        if let Err(err) = self.set_pack_enabled(&record.id, true) {
            eprintln!("auto-enable after install '{}' failed: {err}", record.id);
            return;
        }
        // 状态由 `set_pack_enabled` 写在内存记录上，这里读回来让调用方拿到 `Enabled`。
        if let Ok(packs) = self.packs.lock() {
            if let Some(pack) = packs.get(&record.id) {
                *record = pack.clone();
            }
        }
    }

    /// 目标 id 是否已存在：优先用内存里的记录版本；目录还在但内存没记录（上次加载失败）
    /// 也算存在——这种情况同样需要按覆盖写处理，否则会残留旧文件。
    fn existing_pack_version(&self, app_data: &Path, id: &str) -> Option<String> {
        if let Ok(packs) = self.packs.lock() {
            if let Some(rec) = packs.get(id) {
                return Some(rec.version.clone());
            }
        }
        let dir = pack_fs::pack_dir(&pack_fs::packs_root(app_data), id);
        // 空串表示「存在但版本未知」，前端据此仍能说「已更新」。
        dir.is_dir().then(String::new)
    }

    /// 停掉 AFM 自启的 sidecar 并等文件句柄释放。装/卸载/更新前都走这里。
    fn stop_pack_runtime(&self, app_data: &Path, id: &str) {
        let Ok(Some(record)) = crate::managed_dependency::registry::load_record(app_data, id) else {
            return;
        };
        if let Some(pid) = record.spawned_pid {
            crate::platform::kill_process_tree(pid);
            // 给 OS 短暂时间释放文件句柄。
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    }

    /// 替换 pack 目录后把托管记录的进程态作废（保留 mode / 端口 / 凭据等配置）。
    fn mark_runtime_stale_after_update(&self, app_data: &Path, id: &str) {
        let Ok(Some(mut record)) = crate::managed_dependency::registry::load_record(app_data, id)
        else {
            return;
        };
        record.spawned_pid = None;
        record.health = crate::managed_dependency::registry::HealthState::Unknown;
        // 更新后的产物应重新拉起：解除之前的用户停止标记，交给 ensure/守护接管。
        record.stopped_by_user = false;
        if let Err(err) = crate::managed_dependency::registry::save_record(app_data, &record) {
            eprintln!("managed_dependency reset after update '{id}' failed: {err}");
        }
    }

    fn remember_installed_pack(
        &self,
        app_data: &Path,
        normalized: NormalizedExtension,
    ) -> Result<InstalledPackRecord, String> {
        let dest = pack_fs::pack_dir(&pack_fs::packs_root(app_data), &normalized.id);
        let state = pack_fs::load_state(&pack_fs::packs_root(app_data))?;
        let enabled = state.enabled.get(&normalized.id).copied().unwrap_or(false);
        let lazy_activation = state.lazy.get(&normalized.id).copied().unwrap_or(false);
        let legacy = normalized.generation == ManifestGeneration::LegacyFeaturePack;
        let record = InstalledPackRecord {
            id: normalized.id.clone(),
            name: normalized.name.clone(),
            version: normalized.version.clone(),
            // 旧清单不允许启用：装成 Disabled 并打 marker，前端提示重装。
            state: if legacy {
                ExtensionRuntimeState::Disabled
            } else if enabled {
                ExtensionRuntimeState::Enabled
            } else {
                ExtensionRuntimeState::Installed
            },
            permissions: normalized.permissions.clone(),
            install_path: dest.to_string_lossy().into_owned(),
            last_error: legacy.then(|| legacy_marker()),
            lazy_activation,
        };
        self.packs
            .lock()
            .map_err(|err| err.to_string())?
            .insert(record.id.clone(), record.clone());
        self.pack_contributions
            .lock()
            .map_err(|err| err.to_string())?
            .insert(normalized.id.clone(), normalized.contributions.clone());
        self.pack_runtime
            .lock()
            .map_err(|err| err.to_string())?
            .insert(normalized.id.clone(), normalized);
        Ok(record)
    }

    fn load_pack_record(
        &self,
        pack_path: &Path,
        state: &pack_fs::PackStateFile,
    ) -> Result<(InstalledPackRecord, NormalizedExtension), String> {
        let any = pack_fs::read_manifest_any(pack_path)?;
        let normalized = normalize_manifest(any)?;
        let legacy = normalized.generation == ManifestGeneration::LegacyFeaturePack;
        let runtime_state = if legacy {
            ExtensionRuntimeState::Disabled
        } else {
            match state.enabled.get(&normalized.id) {
                Some(true) => ExtensionRuntimeState::Enabled,
                Some(false) => ExtensionRuntimeState::Disabled,
                None => ExtensionRuntimeState::Installed,
            }
        };
        let record = InstalledPackRecord {
            id: normalized.id.clone(),
            name: normalized.name.clone(),
            version: normalized.version.clone(),
            state: runtime_state,
            permissions: normalized.permissions.clone(),
            install_path: pack_path.to_string_lossy().into_owned(),
            last_error: legacy.then(|| legacy_marker()),
            lazy_activation: state.lazy.get(&normalized.id).copied().unwrap_or(false),
        };
        Ok((record, normalized))
    }

    /// v2 运行时所需的元数据：main / engines / kind / activationEvents。
    /// 旧清单返回归一化后的默认值（kind 由 sidecar 推断）。
    pub fn pack_runtime_meta(&self, id: &str) -> Option<PackRuntimeMeta> {
        let runtime = self.pack_runtime.lock().ok()?;
        runtime.get(id).map(|n| PackRuntimeMeta {
            kind: n.kind,
            main: n.main.clone(),
            engines: n.engines.clone(),
            activation_events: n.activation_events.clone(),
            generation: n.generation,
        })
    }

    /// 已安装扩展的落盘根目录（插件入口相对它解析）。
    pub fn install_path(&self, id: &str) -> Option<String> {
        let packs = self.packs.lock().ok()?;
        packs.get(id).map(|record| record.install_path.clone())
    }

    /// 清单声明的钩子事件名（`contributes.hooks[].event`），供 Hook Dispatcher 白名单校验。
    pub fn pack_hook_events(&self, id: &str) -> Option<Vec<String>> {
        let contribs = self.pack_contributions.lock().ok()?;
        contribs.get(id).map(|c| {
            c.hooks
                .iter()
                .map(|h| h.event.clone())
                .collect::<Vec<_>>()
        })
    }

    /// 设置某 pack 的按需加载开关（持久化到 `state.json` 的 `lazy`，默认 false）。
    pub fn set_pack_lazy_activation(&self, id: &str, lazy: bool) -> Result<(), String> {
        let app_data = self.require_app_data_dir()?;
        {
            let packs = self.packs.lock().map_err(|err| err.to_string())?;
            if !packs.contains_key(id) {
                return Err(format!("Unknown Feature Pack: {id}"));
            }
        }
        let root = pack_fs::packs_root(&app_data);
        pack_fs::write_lazy_state(&root, id, lazy)?;
        {
            let mut packs = self.packs.lock().map_err(|err| err.to_string())?;
            if let Some(pack) = packs.get_mut(id) {
                pack.lazy_activation = lazy;
            }
        }
        // 改为按需加载：清掉本会话激活态，回到休眠（下次启动 / 首次按需事件再拉起）。
        if lazy {
            if let Ok(mut activated) = self.activated.lock() {
                activated.remove(id);
            }
        }
        Ok(())
    }

    /// 本会话内该 pack 是否已被按需事件唤醒。
    pub fn is_pack_activated(&self, id: &str) -> bool {
        self.activated
            .lock()
            .map(|set| set.contains(id))
            .unwrap_or(false)
    }

    /// 该 pack 当前是否允许自动拉起（启动恢复 / 后台守护 / 安装后 ensure）：
    /// 非按需加载恒为 true；按需加载需先被激活事件唤醒。
    pub fn pack_auto_start_allowed(&self, id: &str) -> bool {
        let lazy = self
            .packs
            .lock()
            .ok()
            .and_then(|packs| packs.get(id).map(|pack| pack.lazy_activation))
            .unwrap_or(false);
        super::activation::should_auto_start(lazy, self.is_pack_activated(id))
    }

    /// 按需加载的激活入口：命中 `activationEvents` 时把 pack 标记为本会话已唤醒。
    /// 返回 `true` 表示本次调用刚完成激活（调用方应随即 ensure 其托管服务）。
    pub fn try_activate_pack(&self, id: &str, event: &str) -> Result<bool, String> {
        let (enabled, lazy) = {
            let packs = self.packs.lock().map_err(|err| err.to_string())?;
            let pack = packs
                .get(id)
                .ok_or_else(|| format!("Unknown Feature Pack: {id}"))?;
            (
                pack.state == ExtensionRuntimeState::Enabled,
                pack.lazy_activation,
            )
        };
        if !enabled || !lazy {
            return Ok(false);
        }
        let declared = self
            .pack_runtime_meta(id)
            .map(|meta| meta.activation_events)
            .unwrap_or_default();
        if !super::activation::event_triggers_activation(&declared, event) {
            return Ok(false);
        }
        let mut activated = self.activated.lock().map_err(|err| err.to_string())?;
        if activated.contains(id) {
            return Ok(false);
        }
        activated.insert(id.to_string());
        Ok(true)
    }
}

fn legacy_marker() -> String {
    format!("{LEGACY_MANIFEST_MARKER} legacy feature-pack.1 manifest, reinstall required")
}

/// 宿主向外暴露的 v2 运行时元数据。
#[derive(Debug, Clone)]
pub struct PackRuntimeMeta {
    pub kind: ExtensionKind,
    pub main: Option<String>,
    pub engines: Engines,
    #[allow(dead_code)] // 仅测试读取
    pub activation_events: Vec<String>,
    #[allow(dead_code)] // 仅测试读取
    pub generation: ManifestGeneration,
}

/// 把两代清单归一化为宿主内部统一表示。
fn normalize_manifest(any: pack_fs::AnyManifest) -> Result<NormalizedExtension, String> {
    match any {
        pack_fs::AnyManifest::Current(m) => {
            // 宿主 OS 门控在归一化层：安装、磁盘加载、启用共用同一判定，
            // 不兼容的 pack 不能靠旧版本残留或 feed 直链绕过。
            if !super::platform_support::supports_current_os(m.platforms.as_deref()) {
                return Err(format!(
                    "{}{} requires platforms {:?}, host is '{}'",
                    super::platform_support::UNSUPPORTED_PLATFORM_MARKER,
                    m.id,
                    m.platforms.as_deref().unwrap_or(&[]),
                    crate::platform::current().capabilities().os,
                ));
            }
            // 显式权限校验：搜索条目与 Webview 页面都必须声明对应 UI 权限。
            let has_ui_perm = m.permissions.iter().any(|p| {
                matches!(
                    p.as_str(),
                    "uiCommands" | "ui_commands" | "commands" | "ui.webview"
                )
            });
            if !m.contributions.search.is_empty() && !has_ui_perm {
                return Err(
                    "search declared but permission 'uiCommands' was not requested".to_string(),
                );
            }
            if !m.contributions.webviews.is_empty() && !has_ui_perm {
                return Err(
                    "webviews declared but permission 'uiCommands' (or 'ui.webview') was not requested"
                        .to_string(),
                );
            }
            let permissions = super::permissions::resolve_v2_permissions(&m)?;
            Ok(NormalizedExtension {
                id: m.id,
                name: m.name,
                version: m.version,
                generation: ManifestGeneration::Current,
                kind: m.extension_kind,
                permissions,
                contributions: m.contributions,
                main: m.main,
                engines: m.engines,
                activation_events: m.activation_events,
            })
        }
        pack_fs::AnyManifest::Legacy(m) => {
            // 旧清单沿用原权限校验（sidecars 必须申请 spawnSidecar）。
            let permissions = validate_pack_permissions(&m)?;
            let kind = if !m.contributions.sidecars.is_empty() {
                ExtensionKind::Service
            } else {
                ExtensionKind::UiOnly
            };
            let contributions = ExtensionContributionsV2 {
                side_nav: m.contributions.side_nav,
                routes: m.contributions.routes,
                commands: m.contributions.commands,
                sidecars: m.contributions.sidecars,
                config: m.contributions.config,
                search: m.contributions.search,
                extensions_sections: m.contributions.extensions_sections,
                webviews: Vec::new(),
                hooks: Vec::new(),
            };
            Ok(NormalizedExtension {
                id: m.id,
                name: m.name,
                version: m.version,
                generation: ManifestGeneration::LegacyFeaturePack,
                kind,
                permissions,
                contributions,
                main: None,
                engines: Engines::default(),
                activation_events: Vec::new(),
            })
        }
    }
}

fn validate_pack_permissions(
    manifest: &FeaturePackManifest,
) -> Result<Vec<ExtensionPermission>, String> {
    let permissions = parse_permissions(&manifest.permissions)?;
    if !manifest.contributions.sidecars.is_empty()
        && !requires(&permissions, ExtensionPermission::SpawnSidecar)
    {
        return Err(
            "sidecars declared but permission 'spawnSidecar' was not requested".to_string(),
        );
    }
    // 搜索面板静态条目与命令/侧栏同属 UI 贡献，声明必须申请 uiCommands。
    if !manifest.contributions.search.is_empty()
        && !requires(&permissions, ExtensionPermission::UiCommands)
    {
        return Err(
            "search declared but permission 'uiCommands' was not requested".to_string(),
        );
    }
    Ok(permissions)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_lazy_pack(dir: &std::path::Path, activation_events: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("pack.json"),
            format!(
                r#"{{
                    "id":"demo.lazy","name":"Lazy Demo","version":"0.1.0",
                    "apiVersion":"afm-extension.1","extensionKind":"uiOnly",
                    "activationEvents":{activation_events},
                    "contributions":{{}}
                }}"#
            ),
        )
        .unwrap();
    }

    /// 按需加载：默认关闭（随启动预热）；开启后持久化，重启仍保持。
    #[test]
    fn lazy_activation_defaults_off_and_persists() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let src = tmp.path().join("lazy-src");
        write_lazy_pack(&src, r#"["onStartup"]"#);
        assert!(host.install_pack(&src).success);
        assert!(!host.list_packs().unwrap()[0].lazy_activation, "default must be eager");
        assert!(host.pack_auto_start_allowed("demo.lazy"));

        host.set_pack_lazy_activation("demo.lazy", true).unwrap();
        assert!(host.list_packs().unwrap()[0].lazy_activation);
        assert!(!host.pack_auto_start_allowed("demo.lazy"), "lazy pack stays dormant until activated");
        assert!(
            crate::extension_host::pack_fs::load_state(
                &crate::extension_host::pack_fs::packs_root(&app)
            )
            .unwrap()
            .lazy
            .get("demo.lazy")
            == Some(&true),
            "lazy flag must be persisted to state.json"
        );

        let reloaded = ExtensionHost::new();
        reloaded.load_from_disk(&app).unwrap();
        assert!(reloaded.list_packs().unwrap()[0].lazy_activation);
        assert!(!reloaded.pack_auto_start_allowed("demo.lazy"));
    }

    /// 惰性 pack 命中 activationEvents 后被唤醒；同一会话只报告一次「刚激活」。
    #[test]
    fn lazy_pack_activates_on_matching_event_only_once() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let src = tmp.path().join("lazy-src");
        write_lazy_pack(&src, r#"["onStartup"]"#);
        assert!(host.install_pack(&src).success);
        // 非惰性 pack：激活事件不改变任何状态（本来就是 eager）。
        assert!(!host.try_activate_pack("demo.lazy", "onView:main").unwrap());

        host.set_pack_lazy_activation("demo.lazy", true).unwrap();
        assert!(
            !host.try_activate_pack("demo.lazy", "onSomethingElse").unwrap(),
            "unknown demand event must not wake an onStartup-only pack"
        );
        assert!(!host.pack_auto_start_allowed("demo.lazy"));
        assert!(host.try_activate_pack("demo.lazy", "onView:main").unwrap());
        assert!(host.is_pack_activated("demo.lazy"));
        assert!(host.pack_auto_start_allowed("demo.lazy"));
        assert!(
            !host.try_activate_pack("demo.lazy", "onCommand:x").unwrap(),
            "already activated in this session → no second wake"
        );
    }

    /// 只声明细粒度事件的惰性 pack：不匹配的按需事件不唤醒，onDemand（显式启动）永远可唤醒。
    #[test]
    fn lazy_pack_respects_strict_activation_events() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let src = tmp.path().join("strict-src");
        write_lazy_pack(&src, r#"["onView:main"]"#);
        assert!(host.install_pack(&src).success);
        host.set_pack_lazy_activation("demo.lazy", true).unwrap();

        assert!(!host.try_activate_pack("demo.lazy", "onCommand:hello").unwrap());
        assert!(!host.pack_auto_start_allowed("demo.lazy"));
        assert!(host.try_activate_pack("demo.lazy", "onDemand").unwrap());
        assert!(host.pack_auto_start_allowed("demo.lazy"));
    }

    #[test]
    fn status_starts_empty_for_pack_host() {
        let host = ExtensionHost::new();
        let status = host.status().unwrap();
        assert_eq!(status.api_version, FEATURE_PACK_API_VERSION);
        assert_eq!(status.installed_count, 0);
        assert_eq!(status.enabled_count, 0);
        assert_eq!(status.crashed_count, 0);
    }

    fn write_side_nav_pack(dir: &std::path::Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("pack.json"),
            r#"{
                "id":"demo.pack",
                "name":"Demo",
                "version":"0.1.0",
                "apiVersion":"afm-extension.1",
                "extensionKind":"uiOnly",
                "contributions":{
                    "sideNav":[
                        {
                            "id":"nav-tools",
                            "labelKey":"nav.tools",
                            "to":"/tools",
                            "order":10
                        }
                    ]
                }
            }"#,
        )
        .unwrap();
    }

    /// 同 id、指定版本、可选附带一个额外文件（用来验证替换而不是合并）。
    fn write_versioned_pack(dir: &std::path::Path, version: &str, with_old_file: bool) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("pack.json"),
            format!(
                r#"{{
                    "id":"demo.pack",
                    "name":"Demo",
                    "version":"{version}",
                    "apiVersion":"afm-extension.1",
                    "extensionKind":"uiOnly",
                    "contributions":{{}}
                }}"#
            ),
        )
        .unwrap();
        if with_old_file {
            std::fs::write(dir.join("only-in-old.txt"), b"old").unwrap();
        }
    }

    /// 新装即启用：装完立刻能用，不需要用户再回「已安装」拨一次开关。
    /// 启用状态必须落盘（state.json），否则重启后又变回 Installed。
    #[test]
    fn fresh_install_is_enabled_without_a_second_step() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();

        let src = tmp.path().join("src-pack");
        write_side_nav_pack(&src);
        let installed = host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        let pack = installed.pack.expect("record");
        assert_eq!(
            pack.state,
            ExtensionRuntimeState::Enabled,
            "a fresh install must land enabled"
        );
        assert_eq!(
            crate::extension_host::pack_fs::load_state(
                &crate::extension_host::pack_fs::packs_root(&app)
            )
            .unwrap()
            .enabled
            .get("demo.pack"),
            Some(&true),
            "auto-enable must be persisted, not just in-memory"
        );
        assert!(
            host.list_contributions()
                .unwrap()
                .side_nav
                .iter()
                .any(|item| item.id == "nav-tools"),
            "enabled-after-install pack must contribute without an extra enable call"
        );
        assert_eq!(host.status().unwrap().enabled_count, 1);
    }

    /// 同一个 id 再装一次就是 update：保留启用状态、结果带 previousVersion、
    /// 目录是**替换**而非合并（旧版本独有的文件必须消失）。
    #[test]
    fn reinstall_same_id_updates_in_place_and_keeps_enabled() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();

        let v1 = tmp.path().join("v1");
        write_versioned_pack(&v1, "0.1.0", true);
        let first = host.install_pack(&v1);
        assert!(first.success, "{:?}", first.error);
        assert!(!first.updated, "first install must not be reported as update");
        assert_eq!(first.previous_version, None);
        host.set_pack_enabled("demo.pack", true).unwrap();

        let v2 = tmp.path().join("v2");
        write_versioned_pack(&v2, "0.2.0", false);
        let second = host.install_pack(&v2);
        assert!(second.success, "{:?}", second.error);
        assert!(second.updated, "same id must be reported as an update");
        assert_eq!(second.previous_version.as_deref(), Some("0.1.0"));
        let pack = second.pack.expect("record");
        assert_eq!(pack.version, "0.2.0");
        assert_eq!(
            pack.state,
            ExtensionRuntimeState::Enabled,
            "update must not silently disable the pack"
        );

        // 只有一个包记录（没有分裂成两个版本）。
        assert_eq!(host.list_packs().unwrap().len(), 1);
        let installed = std::path::Path::new(&pack.install_path);
        assert!(!installed.join("only-in-old.txt").exists(), "old files must not survive an update");
        assert!(installed.join("pack.json").is_file());
    }

    /// 更新后旧进程记录必须作废：否则托管层以为旧进程还活着，服务会一直跑旧代码。
    #[test]
    fn update_clears_managed_process_state() {
        use crate::managed_dependency::registry::{
            self, DependencyMode, HealthState, ManagedDependencyRecord,
        };

        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();

        let v1 = tmp.path().join("v1");
        write_versioned_pack(&v1, "0.1.0", false);
        assert!(host.install_pack(&v1).success);

        registry::save_record(
            &app,
            &ManagedDependencyRecord {
                id: "demo.pack".to_string(),
                pack_id: "demo.pack".to_string(),
                mode: DependencyMode::Managed,
                base_url: "http://127.0.0.1:18780".to_string(),
                credential: Default::default(),
                spawned_pid: Some(u32::MAX),
                health: HealthState::Healthy,
                declared_version: "0.1.0".to_string(),
                installed_version: "0.1.0".to_string(),
                available_version: String::new(),
                stopped_by_user: false,
            },
        )
        .unwrap();

        let v2 = tmp.path().join("v2");
        write_versioned_pack(&v2, "0.2.0", false);
        assert!(host.install_pack(&v2).updated);

        let record = registry::load_record(&app, "demo.pack")
            .unwrap()
            .expect("record kept across update");
        assert_eq!(record.spawned_pid, None, "stale pid must be cleared");
        assert_eq!(record.health, HealthState::Unknown);
        assert_eq!(record.mode, DependencyMode::Managed, "mode survives the update");
    }

    #[test]
    fn list_contributions_includes_side_nav_after_enable() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_side_nav_pack(&src);
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        host.set_pack_enabled("demo.pack", true).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert!(
            contribs.side_nav.iter().any(|item| item.id == "nav-tools"),
            "enabled pack sideNav should be aggregated, got {:?}",
            contribs.side_nav
        );
    }

    fn write_search_pack(dir: &std::path::Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("pack.json"),
            r#"{
                "id":"demo.pack",
                "name":"Demo",
                "version":"0.1.0",
                "apiVersion":"afm-extension.1",
                "extensionKind":"uiOnly",
                "permissions":["uiCommands"],
                "contributions":{
                    "search":[
                        {
                            "id":"open-demo",
                            "labelKey":"demo.openEntry",
                            "keywords":["demo"],
                            "route":"/navigator"
                        }
                    ]
                }
            }"#,
        )
        .unwrap();
    }

    #[test]
    fn list_contributions_aggregates_search_with_pack_info() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_search_pack(&src);
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        // 装完默认启用；显式关掉才能验证「未启用不聚合」。
        host.set_pack_enabled("demo.pack", false).unwrap();
        assert!(host.list_contributions().unwrap().search.is_empty());
        host.set_pack_enabled("demo.pack", true).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert_eq!(contribs.search.len(), 1);
        let entry = &contribs.search[0];
        assert_eq!(entry.id, "open-demo");
        assert_eq!(entry.route, "/navigator");
        assert_eq!(entry.pack_id.as_deref(), Some("demo.pack"));
        assert_eq!(entry.pack_name.as_deref(), Some("Demo"));
    }

    #[test]
    fn search_contribution_requires_ui_commands_permission() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_search_pack(&src);
        // 去掉 uiCommands 权限后安装必须失败。
        let text = std::fs::read_to_string(src.join("pack.json"))
            .unwrap()
            .replace("\"permissions\":[\"uiCommands\"]", "\"permissions\":[]");
        std::fs::write(src.join("pack.json"), text).unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&src);
        assert!(!installed.success);
        assert!(
            installed
                .error
                .unwrap()
                .contains("uiCommands' was not requested"),
            "install without uiCommands should fail"
        );
    }

    #[test]
    fn list_contributions_excludes_disabled_packs() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_side_nav_pack(&src);
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        // 新装即启用：先确认它确实在聚合，再关掉验证「禁用不聚合」。
        assert!(!host.list_contributions().unwrap().side_nav.is_empty());
        host.set_pack_enabled("demo.pack", false).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert!(contribs.side_nav.is_empty());
    }

    #[test]
    fn install_pack_from_zip_then_enable_contributes() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        use zip::CompressionMethod;

        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_side_nav_pack(&src);
        let zip_path = tmp.path().join("demo.zip");
        let file = std::fs::File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("pack.json", options).unwrap();
        zip.write_all(&std::fs::read(src.join("pack.json")).unwrap())
            .unwrap();
        zip.finish().unwrap();

        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&zip_path);
        assert!(installed.success, "{:?}", installed.error);
        host.set_pack_enabled("demo.pack", true).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert!(contribs.side_nav.iter().any(|item| item.id == "nav-tools"));
    }

    #[test]
    fn load_from_disk_restores_enabled_contributions() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_side_nav_pack(&src);
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("demo.pack", true).unwrap();

        let reloaded = ExtensionHost::new();
        reloaded.load_from_disk(&app).unwrap();
        let contribs = reloaded.list_contributions().unwrap();
        assert!(contribs.side_nav.iter().any(|item| item.id == "nav-tools"));
        assert_eq!(reloaded.list_packs().unwrap()[0].id, "demo.pack");
    }

    fn write_config_pack(dir: &std::path::Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("pack.json"),
            r#"{
                "id":"demo.pack",
                "name":"Demo",
                "version":"0.1.0",
                "apiVersion":"afm-extension.1",
                "extensionKind":"uiOnly",
                "contributions":{
                    "config":[
                        {
                            "id":"api-key",
                            "title":"API Key",
                            "kind":"secret",
                            "env":"DEMO_API_KEY",
                            "order":5
                        }
                    ]
                }
            }"#,
        )
        .unwrap();
    }

    #[test]
    fn list_contributions_aggregates_config_with_effective_key() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_config_pack(&src);
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("demo.pack", true).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert_eq!(contribs.config.len(), 1);
        let item = &contribs.config[0];
        assert_eq!(item.id, "api-key");
        assert_eq!(item.pack_id.as_deref(), Some("demo.pack"));
        assert_eq!(item.pack_name.as_deref(), Some("Demo"));
        // 缺省 settingKey → 宿主解析为 ext.<packId>.<id> 命名空间生效 key。
        assert_eq!(item.setting_key.as_deref(), Some("ext.demo.pack.api-key"));
        assert_eq!(item.env.as_deref(), Some("DEMO_API_KEY"));
    }

    #[test]
    fn legacy_manifest_is_marked_and_cannot_enable() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("legacy-pack");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{"id":"legacy.pack","name":"Legacy","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        )
        .unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        let rec = installed.pack.expect("pack record");
        assert_eq!(rec.state, ExtensionRuntimeState::Disabled);
        assert!(
            rec.last_error
                .as_deref()
                .unwrap_or("")
                .starts_with(LEGACY_MANIFEST_MARKER),
            "legacy pack should carry marker, got {:?}",
            rec.last_error
        );
        // 旧清单不能启用：必须提示重装。
        let err = host.set_pack_enabled("legacy.pack", true).unwrap_err();
        assert!(err.contains("no valid manifest"), "{err}");
    }

    #[test]
    fn v2_manifest_aggregates_webviews_and_hooks() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("v2-pack");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{
                "id":"awam.v2demo","name":"V2 Demo","version":"0.1.0",
                "apiVersion":"afm-extension.1","extensionKind":"script",
                "engines":{"afm":"afm-extension.1","python":">=3.12,<4"},
                "permissions":["ui.webview"],
                "main":"main.py",
                "contributions":{
                    "webviews":[{"id":"page","title":"Page","entry":"web/index.html","place":"extensionPage","order":10}],
                    "hooks":[{"event":"onStartup","handler":"on_startup"}]
                }
            }"#,
        )
        .unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("awam.v2demo", true).unwrap();
        let contribs = host.list_contributions().unwrap();
        assert_eq!(contribs.webviews.len(), 1);
        assert_eq!(contribs.webviews[0].pack_id.as_deref(), Some("awam.v2demo"));
        assert_eq!(contribs.hooks.len(), 1);
        assert_eq!(contribs.hooks[0].event, "onStartup");
        assert_eq!(contribs.hooks[0].pack_id, "awam.v2demo");
        // 运行时元数据可被宿主读取。
        let meta = host.pack_runtime_meta("awam.v2demo").expect("runtime meta");
        assert_eq!(meta.kind, ExtensionKind::Script);
        assert_eq!(meta.main.as_deref(), Some("main.py"));
        assert_eq!(meta.engines.python.as_deref(), Some(">=3.12,<4"));
    }

    #[test]
    fn shipped_packs_install_and_wire_the_whole_chain() {
        use crate::extension_host::types::{SharedRuntime, SidecarRuntime};
        use crate::managed_dependency::registry::DependencyMode;

        // 随包扩展是「真值样本」。夹具全绿、真包走不通时，用户看到的是
        // 「装上了但启用失败 / 服务起不来」——所以安装 → 归一化（含权限校验）→
        // 启用 → 聚合 → sidecar 解析，整条链必须在真清单上跑通一次。
        // (目录名, pack id, 期望 sidecar 数, 期望 config 数)
        let cases = [
            ("tool-runtime", "awam.tool-runtime", 1usize, 0usize),
            ("file-gateway", "awam.file-gateway", 1, 2),
            ("knowledge", "awam.knowledge", 1, 8),
            ("ditto", "awam.ditto", 1, 3),
        ];
        let host_os = crate::platform::current().capabilities().os;
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../packs");
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();

        for (dir, id, sidecar_count, config_count) in cases {
            let src = base.join(dir);
            let manifest = pack_fs::read_manifest_any(&src).unwrap();
            assert_eq!(manifest.id(), id, "{dir}: pack id drifted");
            assert!(
                !manifest.version().is_empty(),
                "{dir}: shipped pack must declare a version"
            );
            assert!(!manifest.name().is_empty(), "{dir}: manifest name is required");

            // OS-only packs (Ditto) must be refused on this host with the
            // explicit marker — they cannot contribute a broken entry.
            let declared_platforms = match &manifest {
                pack_fs::AnyManifest::Current(m) => m.platforms.as_deref(),
                pack_fs::AnyManifest::Legacy(_) => None,
            };
            if !crate::extension_host::platform_support::supports_os(declared_platforms, &host_os) {
                let rejected = host.install_pack(&src);
                assert!(!rejected.success, "{dir}: unsupported pack was installed");
                assert!(
                    rejected
                        .error
                        .unwrap_or_default()
                        .contains(crate::extension_host::platform_support::UNSUPPORTED_PLATFORM_MARKER),
                    "{dir}: rejection must explain the platform mismatch"
                );
                continue;
            }

            let installed = host.install_pack(&src);
            assert!(
                installed.success,
                "{dir}: install failed: {:?}",
                installed.error
            );

            // 归一化结果：service 档 + 源码入口 + 反向版本声明。
            let meta = host
                .pack_runtime_meta(id)
                .unwrap_or_else(|| panic!("{dir}: runtime meta missing after install"));
            assert_eq!(meta.kind, ExtensionKind::Service, "{dir}");
            assert_eq!(meta.generation, ManifestGeneration::Current, "{dir}");
            assert_eq!(
                meta.main.as_deref().map(|m| m.starts_with("src/")),
                Some(true),
                "{dir}: main must point into src/ (source distribution)"
            );
            assert_eq!(
                meta.engines.python.as_deref(),
                Some(">=3.12,<4"),
                "{dir}: engines.python is what the platform interpreter is checked against"
            );
            assert!(
                meta.activation_events.iter().any(|e| e == "onStartup"),
                "{dir}: shipped service extensions activate on startup"
            );

            // 启用必须成功：这一步会再走一次归一化，权限没申请够就被拒。
            host.set_pack_enabled(id, true)
                .unwrap_or_else(|err| panic!("{dir}: enable failed: {err}"));

            // 源码分发包没有 feed entries[]：仍必须是 Managed，否则 ensure 在
            // Config 下直接返回，服务永远不会拉起（用户看到「装了但没起来」）。
            let record = crate::managed_dependency::registry::load_record(&app, id)
                .unwrap()
                .unwrap_or_else(|| panic!("{dir}: no managed record after enable"));
            assert_eq!(record.mode, DependencyMode::Managed, "{dir}");
            assert!(!record.base_url.is_empty(), "{dir}: managed base_url missing");

            let contribs = host.list_contributions().unwrap();
            let declared = pack_fs::read_sidecars(&src).unwrap();
            assert_eq!(
                declared.len(),
                sidecar_count,
                "{dir}: unexpected sidecar count in the shipped manifest"
            );
            for decl in &declared {
                let aggregated = contribs
                    .sidecars
                    .iter()
                    .find(|s| s.id == decl.id)
                    .unwrap_or_else(|| {
                        panic!("{dir}: sidecar '{}' lost in aggregation", decl.id)
                    });
                assert_eq!(aggregated.command, decl.command, "{dir}");
                assert_eq!(
                    aggregated.runtime,
                    SidecarRuntime::Shared(SharedRuntime::Python),
                    "{dir}: source distribution must run on the shared python runtime"
                );
                assert!(
                    aggregated.port_env.is_some(),
                    "{dir}: port_env is required for the port fallback"
                );
            }

            assert!(
                contribs.config.len() >= config_count,
                "{dir}: config contributions lost in normalization (want {config_count}, got {})",
                contribs.config.len()
            );

            let compat = pack_fs::read_gateway_compat(&src).unwrap();
            assert!(
                compat.is_some(),
                "{dir}: gatewayCompat must survive the v2 manifest read"
            );
        }

        // 所有包都启用后，扩展分区必须指向各自的自带 Webview 页面（ADR 0037 §3），
        // 且入口真的声明在 webviews 里——否则界面上会出现一个打不开的分区。
        let aggregated = host.list_contributions().unwrap();
        let ditto_allowed = crate::extension_host::platform_support::supports_os(
            Some(&["windows".to_string()]),
            &host_os,
        );
        for (pack_id, webview_id) in [
            ("awam.tool-runtime", "main"),
            ("awam.knowledge", "main"),
            ("awam.file-gateway", "main"),
            ("awam.ditto", "main"),
        ] {
            if pack_id == "awam.ditto" && !ditto_allowed {
                continue; // Windows-only pack contributes nothing on macOS
            }
            let entry = format!("webview:{pack_id}/{webview_id}");
            assert!(
                aggregated
                    .extensions_sections
                    .iter()
                    .any(|s| s.entry == entry),
                "{pack_id}: section must point at its bundled webview"
            );
            assert!(
                aggregated
                    .webviews
                    .iter()
                    .any(|w| w.pack_id.as_deref() == Some(pack_id)
                        && w.id == webview_id
                        && w.entry.starts_with("ui/")),
                "{pack_id}: webview entry must be declared under ui/"
            );
        }
    }
}
