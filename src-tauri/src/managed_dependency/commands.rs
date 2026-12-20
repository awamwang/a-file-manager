// SPDX-License-Identifier: GPL-3.0-or-later
//! 托管依赖 IPC 命令（Task 5 后端接线）。逻辑内核（`ensure_record_with` / `stop_record_with`）
//! 纯 `&Path` + 注入闭包，离线单测；Tauri 包装仅做目录解析与 spawn_blocking。

use super::feed;
use super::orchestrator::{
    attach_or_spawn, find_pack_by_id, pick_sidecar_for_pack, stop_self_spawned,
};
use super::provision;
use super::registry::{self, DependencyMode, HealthState, ManagedDependencyRecord};
use super::store;
use crate::extension_host::types::{SidecarContribution, SidecarRuntime};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// 端口被占时，从默认端口起最多顺延尝试的跨度（ADR 0022 端口回退）。
const MANAGED_PORT_SPAN: u16 = 32;
/// 自启服务的预热窗口：spawn 后在此窗口内投影为「启动中」，超时仍未就绪才回落「不可用」。
const HEALTH_STARTUP_WINDOW: Duration = Duration::from_secs(30);
/// 预热窗口内的探活轮询间隔。
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(1500);
/// 启动时产物暂不可得（feed 不可达且盘上无产物）→ 延迟一拍静默重试 ensure 的等待时长。
const RETRY_ENSURE_DELAY: Duration = Duration::from_secs(20);
/// 后台守护巡检周期：检查所有已启用托管记录的健康态并在异常时主动 ensure。
const SUPERVISOR_TICK: Duration = Duration::from_secs(5);
/// 后台守护失败重试退避：2s 起指数增长，60s 封顶（持续重试直到恢复或用户停用/停止）。
const SUPERVISOR_BACKOFF_BASE_SECS: u64 = 2;
const SUPERVISOR_BACKOFF_MAX_SECS: u64 = 60;
/// 托管服务健康收敛事件（payload 为受影响记录 id）。前端 HealthView 监听后重拉依赖报告。
pub const MANAGED_HEALTH_EVENT: &str = "managed-dependency:health-changed";
/// awam-file 网关 pack id（managed 客户端同步用）。
const FILE_GATEWAY_PACK_ID: &str = "awam.file-gateway";
/// awam-knowledge pack id（managed 客户端同步用）。
const KNOWLEDGE_PACK_ID: &str = "awam.knowledge";

/// 取当前宿主平台的 feed 产物条目。所有真正下载/落盘/探活的路径都必须走这里，
/// 避免多平台 feed 下 macOS 选中 Windows `.exe`（ADR 0022 macOS packaging）。
fn find_host_entry<'a>(
    manifest: &'a store::StoreManifest,
    pack_id: &str,
) -> Option<&'a store::StoreEntry> {
    store::find_entry_for_platform(manifest, pack_id, &crate::platform::artifact_platform_key())
}

// ---- 可测内核 ----

/// attach-or-spawn 并把结果回写记录。
///
/// - `base_url` 未配置 → `Err`（不 spawn）。
/// - 可达 → 附着：保留既有 `spawned_pid`（不清），`health=Healthy`。
/// - 不可达 → 拉起：`spawned_pid=Some(新 pid)`，`health=Unhealthy`（真实健康由下一次探活/list 刷新）。
pub(crate) fn ensure_record_with<Payload, P, S>(
    record: &mut ManagedDependencyRecord,
    pack_install_dir: &Path,
    contrib: &SidecarContribution,
    probe: P,
    spawn: S,
) -> Result<(), String>
where
    P: Fn(&str) -> Result<Payload, String>,
    S: FnOnce(&Path, &SidecarContribution) -> Result<u32, String>,
{
    let base_url = record.base_url.trim();
    if base_url.is_empty() {
        return Err("managed_dependency ensure: base_url not configured".to_string());
    }
    let outcome = attach_or_spawn(
        base_url,
        record.spawned_pid,
        pack_install_dir,
        contrib,
        probe,
        spawn,
    )?;
    if outcome.spawned {
        record.spawned_pid = Some(outcome.pid);
        // 刚拉起、进程仍在预热（解释器加载/绑端口）——置过渡态 Starting，由命令层后台轮询探活收敛。
        record.health = HealthState::Starting;
    } else {
        record.health = HealthState::Healthy;
    }
    Ok(())
}

/// 停止并回写记录：只 kill 自启 pid；成功后清 pid、置 Unhealthy。非自启 → `Err` 拒绝（Q8）。
/// 同时标记用户显式停止，后台守护不再自动拉起（直到用户再次 ensure / 重新启用 / 下次启动）。
pub(crate) fn stop_record_with<K>(
    record: &mut ManagedDependencyRecord,
    kill: K,
) -> Result<(), String>
where
    K: FnOnce(u32),
{
    stop_self_spawned(record.spawned_pid, kill)?;
    record.spawned_pid = None;
    record.health = HealthState::Unhealthy;
    record.stopped_by_user = true;
    Ok(())
}

/// 后台守护的重试退避：第 `failures` 次失败后等待的时长（2s/4s/8s/…/60s 封顶）。
pub(crate) fn supervisor_retry_backoff(failures: u32) -> Duration {
    if failures == 0 {
        return Duration::ZERO;
    }
    let exp = (failures - 1).min(6);
    let secs = SUPERVISOR_BACKOFF_BASE_SECS
        .saturating_mul(1u64 << exp)
        .min(SUPERVISOR_BACKOFF_MAX_SECS);
    Duration::from_secs(secs)
}

/// 守护判断：这条记录是否该在本轮尝试 ensure。
/// 已停用/用户显式停止/Config 模式不拉起；Healthy 由单独探活路径处理，Starting 交给收敛线程；
/// 仅 Unknown/Unhealthy 且退避到期时拉起。
pub(crate) fn supervisor_should_ensure(
    record: &ManagedDependencyRecord,
    retry_ready: bool,
) -> bool {
    record.mode == DependencyMode::Managed
        && !record.stopped_by_user
        && retry_ready
        && matches!(record.health, HealthState::Unknown | HealthState::Unhealthy)
}

/// 按 id 串行化 ensure，避免后台守护 / 页面挂载 / 启用后 ensure 并发时对同一服务重复 spawn。
fn ensure_lock_for(id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|err| err.into_inner());
    guard
        .entry(id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// 解析 sidecar env 值里的 `${afm:settings:<key>}` 占位（从 AFM 设置读，密钥不写进 pack.json、
/// 不进 record/磁盘、不进日志）。非占位值原样返回。`lookup` 注入便于离线单测。
pub(crate) fn resolve_env_value<F>(raw: &str, mut lookup: F) -> String
where
    F: FnMut(&str) -> String,
{
    const PREFIX: &str = "${afm:settings:";
    if let Some(rest) = raw.strip_prefix(PREFIX) {
        if let Some(key) = rest.strip_suffix('}') {
            return lookup(key.trim());
        }
    }
    raw.to_string()
}

/// 就地把 contrib.env 中的占位用 AFM 设置解析。仅在有 env 时访问设置。
fn expand_contrib_env(contrib: &mut SidecarContribution, app: &AppHandle) {
    if contrib.env.is_empty() {
        return;
    }
    let env: &mut BTreeMap<String, String> = &mut contrib.env;
    for value in env.values_mut() {
        *value = resolve_env_value(value, |key| crate::settings::read_string_setting(app, key));
    }
}

/// managed spawn 前把 Pack 声明的 `config[].env` 注入子进程环境：值取自 settings（生效 key，
/// 与 schema overlay / 服务配置页同源）。仅当 `sidecars.env` 未显式声明同名变量时注入，
/// 故 provider 既可在 `config[]` 一处声明即生效，也可在 `sidecars.env` 写占位精确控制（后者优先）。
fn apply_pack_config_env(
    record: &ManagedDependencyRecord,
    contrib: &mut SidecarContribution,
    app: &AppHandle,
) {
    for cfg in crate::extension_host::pack_config_contributions(&record.pack_id) {
        let Some(env_name) = cfg.env.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if contrib.env.contains_key(env_name) {
            continue;
        }
        let key = crate::settings::overlay::effective_setting_key(&record.pack_id, &cfg);
        let value = crate::settings::read_string_setting(app, &key);
        if !value.is_empty() {
            contrib.env.insert(env_name.to_string(), value);
        }
    }
}

/// ensure 的公共前置：按 `record.pack_id` 解析启用 pack + 其 sidecar 贡献（1:1 校验）。
fn resolve_pack_sidecar(
    record: &ManagedDependencyRecord,
) -> Result<(PathBuf, SidecarContribution), String> {
    let pack = find_pack_by_id(&record.pack_id).ok_or_else(|| {
        format!(
            "managed_dependency ensure: pack '{}' not installed",
            record.pack_id
        )
    })?;
    if pack.state != crate::extension_host::types::ExtensionRuntimeState::Enabled {
        return Err(format!(
            "managed_dependency ensure: pack '{}' not enabled",
            record.pack_id
        ));
    }
    let contrib = pick_sidecar_for_pack(&pack).ok_or_else(|| {
        format!(
            "managed_dependency ensure: pack '{}' declares no sidecar",
            record.pack_id
        )
    })?;
    Ok((PathBuf::from(&pack.install_path), contrib))
}

/// managed 拉起前准备 sidecar 贡献（ADR 0022 接线）。返回 `Ok(None)` 表示「managed 但产物暂不可得 →
/// 跳过 spawn」（feed 不可达 / 无 entry 且盘上无产物），避免 spawn 一个缺失的相对 exe 反复报错。
/// - 非 `Managed` → `Ok(Some(contrib))` 原样返回。
/// - `Managed` → 读 feed entry：命中则 [`provision::ensure_artifact`]（缺则下载校验；已在则纯读 sha 比对，
///   **非静默**——sha 不符只置 `available_version`，不替换）；command 改写为盘上绝对路径。
///   feed 不可达 / 无 entry → 回退盘上期望路径：存在则用，否则 `Ok(None)` 跳过。
fn prepare_contrib_for_spawn(
    app_data: &Path,
    record: &mut ManagedDependencyRecord,
    pack_install_dir: &Path,
    mut contrib: SidecarContribution,
) -> Result<Option<SidecarContribution>, String> {
    if record.mode != DependencyMode::Managed {
        return Ok(Some(contrib));
    }
    // 源码分发（ADR 0037）：`runtime.shared=python|node` 的包把源码放在 pack zip 里，
    // 根本不存在「可下载的产物 exe」。若 feed 还残留旧 exe entry，这里会把
    // command 改写成那个 exe 的绝对路径，再由 shared 档前置解释器 → `python xxx.exe`，
    // 必然起不来。这类包一律按包内路径解析。
    if matches!(contrib.runtime, SidecarRuntime::Shared(_)) {
        return Ok(resolve_offline_or_skip(pack_install_dir, contrib));
    }
    let feed_cfg = feed::load_feed(app_data);
    let manifest = match feed::fetch_manifest(&feed_cfg, store::fetch_manifest_text) {
        Ok(m) => m,
        Err(_) => return Ok(resolve_offline_or_skip(pack_install_dir, contrib)),
    };
    let entry = manifest
        .as_ref()
        .and_then(|m| find_host_entry(m, &record.pack_id));
    match provision::ensure_artifact(
        entry,
        &feed_cfg.allow_hosts,
        pack_install_dir,
        contrib.working_dir_rel.as_deref(),
        store::http_get_bytes,
    )? {
        Some(state) => {
            contrib.command = state.path.to_string_lossy().into_owned();
            // 升级标记（仅当 feed 声明了本 pack 的产物 entry）。
            if let Some(entry) = entry {
                if state.up_to_date {
                    record.installed_version = entry.artifact_version.clone();
                    record.available_version = String::new();
                } else {
                    // 磁盘产物落后于 feed：不替换，仅标记可用升级版本供前端提示。
                    record.available_version = entry.artifact_version.clone();
                }
            }
            Ok(Some(contrib))
        }
        // 无 entry（feed 未列该 pack）：产物应随 pack 内置；盘上没有则跳过 spawn。
        None => Ok(resolve_offline_or_skip(pack_install_dir, contrib)),
    }
}

/// feed 不可达 / 无 entry 时的兜底：把 `contrib.command` 解析到 sidecar 期望绝对路径，存在则用，
/// 不存在则 `None`（调用方跳过 spawn）。
fn resolve_offline_or_skip(
    pack_install_dir: &Path,
    mut contrib: SidecarContribution,
) -> Option<SidecarContribution> {
    let declared = Path::new(&contrib.command);
    // 绝对路径：产物已被别处落到固定位置，存在即用。
    if declared.is_absolute() {
        if !declared.exists() {
            return None;
        }
        return Some(contrib);
    }
    // 源码分发（ADR 0037）：`command` 本身就是包内相对路径（如
    // `src/awam_resource_gateway/__main__.py`）。必须按**包根**整体解析；
    // 旧逻辑只取 file_name 再拼 `working_dir_rel`，会把 `__main__.py`
    // 压成 `pack/__main__.py`——找不到就静默跳过 spawn（服务「装了但没起来」）。
    if declared.components().count() > 1 {
        let direct = pack_install_dir.join(declared);
        if !direct.exists() {
            return None;
        }
        contrib.command = direct.to_string_lossy().into_owned();
        return Some(contrib);
    }
    // 旧产物（onefile exe）：`command` 是裸文件名，落在 `workingDirRel`（缺省 sidecar）。
    let rel = contrib
        .working_dir_rel
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(provision::DEFAULT_SIDECAR_DIR);
    let name = declared
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| contrib.command.clone());
    let expected = pack_install_dir.join(rel).join(&name);
    if expected.exists() {
        contrib.command = expected.to_string_lossy().into_owned();
        Some(contrib)
    } else {
        None
    }
}

// ---- Tauri 命令 ----

/// 通用探活（`GET {base}/health`，免鉴权约定与三个依赖一致）。
fn probe(url: &str) -> Result<crate::tool_runtime::HealthOk, String> {
    crate::tool_runtime::health_check(url)
}

/// 生产 spawn：复用 tool_runtime 的进程拉起实现（CREATE_NO_WINDOW、workingDirRel 解析）。
fn native_spawn(pack_install_dir: &Path, contrib: &SidecarContribution) -> Result<u32, String> {
    crate::tool_runtime::spawn_sidecar_process(pack_install_dir, contrib)
}

/// 托管 spawn 前的端口回退（ADR 0022）。仅对 `Managed` 且 pack 声明了 `port_env` 的 contrib 生效：
/// - 目标端口若探活健康 → 视为附着，**绝不改端口**（避免误伤用户自跑的同一服务）。
/// - 否则若被**非本服务**占用 → 顺延到一个可绑端口并写回 `record.base_url`。
/// - 无论是否顺延，都把最终端口注入 `contrib.env[port_env]`，使 managed 记录的端口成为子进程的实际监听端口。
pub(crate) fn apply_managed_port(
    record: &mut ManagedDependencyRecord,
    contrib: &mut SidecarContribution,
) {
    if record.mode != DependencyMode::Managed {
        return;
    }
    let Some(var) = contrib.port_env.clone() else {
        return;
    };
    if probe(&record.base_url).is_err() {
        record.base_url =
            super::net_port::relocate_if_occupied(&record.base_url, MANAGED_PORT_SPAN);
    }
    if let Some(port) = super::net_port::port_of(&record.base_url) {
        contrib.env.insert(var, port.to_string());
    }
}

/// managed 权威同步：把实际生效 URL（含端口顺延）推入对应后端的客户端解析全局。
///
/// 这是一条**独立权威**，不是「写回设置」：静态配置/环境变量在托管模式下不得反向
/// 覆盖顺延后的端口，否则就会出现「扩展页显示已连接、Providers 列表为空」。
/// config-mode 传 `None` 清除托管权威，恢复设置/默认解析；tool-runtime 客户端本就
/// 读 record，无需推。
pub(crate) fn sync_managed_client_url(record: &ManagedDependencyRecord) {
    let managed_url = if record.mode == DependencyMode::Managed && !record.base_url.trim().is_empty()
    {
        Some(record.base_url.trim())
    } else {
        None
    };
    match record.pack_id.as_str() {
        FILE_GATEWAY_PACK_ID => {
            crate::providers::gateway::set_managed_gateway_url(managed_url)
        }
        KNOWLEDGE_PACK_ID => crate::knowledge_service::set_managed_base_url(managed_url),
        _ => {}
    }
}

/// 把收敛结果落库（仅当记录仍为 Starting，避免与手动 stop/再次 ensure 竞态）并广播事件。
fn finalize_health(app: &AppHandle, app_data: &Path, id: &str, next: HealthState) {
    if let Ok(Some(mut record)) = registry::load_record(app_data, id) {
        if record.health != HealthState::Starting {
            return;
        }
        record.health = next;
        let _ = registry::save_record(app_data, &record);
        // 网关就绪：失效 Providers 会话缓存，让 Providers 页下次进入重新探测（启动早期
        // 缓存的「网关不可用」由此自动恢复，无需手动刷新）。
        if next == HealthState::Healthy && record.pack_id == FILE_GATEWAY_PACK_ID {
            crate::providers::invalidate_provider_session();
        }
    }
    let _ = app.emit(MANAGED_HEALTH_EVENT, id.to_string());
}

/// 启动时产物暂不可得（feed 不可达且盘上无产物）→ 延迟一拍静默重试 ensure 一次：
/// 启动早期 feed 往往尚未就绪，延后重试让「可恢复错误自动恢复、静默完成启动」成立。
/// 仅重试一次（仍失败则保持现状，等待用户手动 ensure / 检查更新），避免无限循环刷网络。
fn schedule_retry_ensure(app: AppHandle, app_data: PathBuf, id: String) {
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(RETRY_ENSURE_DELAY);
        let Ok(Some(record)) = registry::load_record(&app_data, &id) else {
            return;
        };
        // 仅当仍未拉起且未健康时才重试；期间用户已手动 ensure/stop 的不做二次干预。
        if record.spawned_pid.is_none() && record.health != HealthState::Healthy {
            // 按需加载的 pack 未激活前不重试拉起。
            if !crate::extension_host::pack_auto_start_allowed(&id) {
                return;
            }
            let _ = ensure_record_full(&app, &app_data, &id);
        }
    });
}

/// 自启服务后起一个有限时长的后台轮询：探活成功即写回 Healthy、超时写回 Unhealthy，两种收敛都
/// emit [`MANAGED_HEALTH_EVENT`] 通知前端刷新。`health_check` 同步阻塞，故在 spawn_blocking 线程
/// 内循环 + sleep。仅覆写仍处 Starting 的记录（[`finalize_health`] 内守卫）。
fn spawn_health_convergence(app: AppHandle, app_data: PathBuf, id: String, base_url: String) {
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + HEALTH_STARTUP_WINDOW;
        loop {
            if crate::tool_runtime::health_check(&base_url).is_ok() {
                finalize_health(&app, &app_data, &id, HealthState::Healthy);
                return;
            }
            if Instant::now() >= deadline {
                finalize_health(&app, &app_data, &id, HealthState::Unhealthy);
                return;
            }
            std::thread::sleep(HEALTH_POLL_INTERVAL);
        }
    });
}

fn app_config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|err| format!("managed_dependency: app config dir: {err}"))
}

/// 列出全部托管依赖记录（权威态；投影给 Health/deps_probe）。
#[tauri::command]
pub async fn managed_dependency_list(
    app: AppHandle,
) -> Result<Vec<ManagedDependencyRecord>, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || registry::list_records(&dir))
        .await
        .map_err(|err| format!("managed_dependency_list worker failed: {err}"))?
}

/// 设置 managed 产物 feed（AFM 自有发布通道）的元清单 URL、可选对象存储回落 URL 与 allow-list（ADR 0022）。
/// 写入后，下一次 pack 启用即据此把有 entry 的 pack 切 Managed、ensure 据此 provision 产物。
#[tauri::command]
pub async fn managed_dependency_set_feed(
    app: AppHandle,
    manifest_url: String,
    fallback_manifest_url: Option<String>,
    allow_hosts: Vec<String>,
) -> Result<feed::FeedConfig, String> {
    let dir = app_config_dir(&app)?;
    let cfg = feed::FeedConfig {
        manifest_url,
        fallback_manifest_url: fallback_manifest_url.unwrap_or_default(),
        allow_hosts,
    };
    feed::save_feed(&dir, &cfg)?;
    Ok(cfg)
}

/// 读取当前 managed 产物 feed 配置。
#[tauri::command]
pub async fn managed_dependency_get_feed(app: AppHandle) -> Result<feed::FeedConfig, String> {
    let dir = app_config_dir(&app)?;
    Ok(feed::load_feed(&dir))
}

/// 停止指定托管依赖（仅 AFM 自启 pid；附着/远程实例一律拒绝）。
#[tauri::command]
pub async fn managed_dependency_stop(
    app: AppHandle,
    id: String,
) -> Result<ManagedDependencyRecord, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut record = registry::load_record(&dir, &id)?
            .ok_or_else(|| format!("managed_dependency stop: unknown id '{id}'"))?;
        stop_record_with(&mut record, |pid| {
            crate::win_process::kill_process_tree(pid)
        })?;
        registry::save_record(&dir, &record)?;
        Ok(record)
    })
    .await
    .map_err(|err| format!("managed_dependency_stop worker failed: {err}"))?
}

/// ensure 的完整实现（命令与启动静默重试共用）：先探 config-mode，健康附着；否则按 pack
/// sidecar 贡献 provision + 拉起。config-mode 不自动拉起（由工具页手动附着/连接）。
/// 异步安装 job（extension_host::install_job）串联「装完即拉服务」时也复用它。
pub(crate) fn ensure_record_full(
    app: &AppHandle,
    dir: &Path,
    id: &str,
) -> Result<ManagedDependencyRecord, String> {
    // 同一 id 的 ensure 串行化：守护线程、页面打开自动连接、启用后 ensure 可能同时到达。
    let lock = ensure_lock_for(id);
    let _guard = lock.lock().unwrap_or_else(|err| err.into_inner());
    let mut record = registry::load_record(dir, id)?
        .ok_or_else(|| format!("managed_dependency ensure: unknown id '{id}'"))?;
    // 按需加载（ADR 0037）：显式 ensure 本身就是需求信号——先把惰性 pack 唤醒
    // （非惰性 pack 为无操作）。启动恢复 / 守护 / 安装 job 的自动 ensure 已在调用方门控。
    let _ = crate::extension_host::activate_pack_on_demand(&record.pack_id);
    // 用户显式 ensure（或启动恢复）→ 解除「用户停止」标记并落库，使后续守护可继续接管。
    if record.stopped_by_user {
        record.stopped_by_user = false;
        registry::save_record(dir, &record)?;
    }
    // config-mode 不自动拉起（由工具页手动附着/连接）；仅托管记录走 provision+spawn。
    if record.mode != DependencyMode::Managed {
        return Ok(record);
    }
    let (pack_install_dir, contrib) = resolve_pack_sidecar(&record)?;
    let Some(mut contrib) =
        prepare_contrib_for_spawn(dir, &mut record, &pack_install_dir, contrib)?
    else {
        // 产物暂不可得（feed 不可达且盘上无产物）：不 spawn，落库后返回（下次启动/检查/手动再试）。
        registry::save_record(dir, &record)?;
        return Ok(record);
    };
    expand_contrib_env(&mut contrib, app);
    apply_pack_config_env(&record, &mut contrib, app);
    apply_managed_port(&mut record, &mut contrib);
    ensure_record_with(
        &mut record,
        &pack_install_dir,
        &contrib,
        probe,
        native_spawn,
    )?;
    registry::save_record(dir, &record)?;
    sync_managed_client_url(&record);
    if record.health == HealthState::Starting {
        spawn_health_convergence(
            app.clone(),
            dir.to_path_buf(),
            record.id.clone(),
            record.base_url.clone(),
        );
    }
    Ok(record)
}

/// 确保指定托管依赖可用：先探 config-mode，健康附着；否则按 pack sidecar 贡献拉起。
#[tauri::command]
pub async fn managed_dependency_ensure(
    app: AppHandle,
    id: String,
) -> Result<ManagedDependencyRecord, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || ensure_record_full(&app, &dir, &id))
        .await
        .map_err(|err| format!("managed_dependency_ensure worker failed: {err}"))?
}

/// 手动升级托管产物（ADR 0022「非静默升级」）。仅当 `record.available_version` 非空（ensure 检出磁盘
/// 产物落后于 feed）时由用户点击触发。流程：**停旧进程 → 从 feed 强制重下校验替换产物 → 重新拉起**。
/// 停旧是必需：Windows 上运行中的 exe 无法被原子 rename 覆盖，先 `stop_self_spawned` 释放文件锁。
#[tauri::command]
pub async fn managed_dependency_upgrade(
    app: AppHandle,
    id: String,
) -> Result<ManagedDependencyRecord, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut record = registry::load_record(&dir, &id)?
            .ok_or_else(|| format!("managed_dependency upgrade: unknown id '{id}'"))?;
        // 用户主动升级即需求信号：唤醒按需加载的惰性 pack。
        let _ = crate::extension_host::activate_pack_on_demand(&record.pack_id);
        if record.mode != DependencyMode::Managed {
            return Err(format!("managed_dependency upgrade: '{id}' is not managed"));
        }
        let (pack_install_dir, contrib) = resolve_pack_sidecar(&record)?;
        let feed_cfg = feed::load_feed(&dir);
        let manifest = feed::fetch_manifest(&feed_cfg, store::fetch_manifest_text)?
            .ok_or_else(|| "managed_dependency upgrade: feed not configured".to_string())?;
        let entry = find_host_entry(&manifest, &record.pack_id)
            .ok_or_else(|| {
                format!(
                    "managed_dependency upgrade: no feed entry for '{}' on {}",
                    record.pack_id,
                    crate::platform::artifact_platform_key()
                )
            })?
            .clone();
        // 1. 停旧（仅自启 pid）；附着/未拉起时 pid 为 None，跳过。
        if record.spawned_pid.is_some() {
            stop_record_with(&mut record, |pid| {
                crate::win_process::kill_process_tree(pid)
            })?;
        }
        // 升级是「保持运行」的主动动作：停旧只为释放文件锁，不允许守护把这次停止当成用户意图。
        record.stopped_by_user = false;
        // 2. 强制重下 + 校验 + 原子替换落盘。
        let path = provision::force_provision(
            &entry,
            &feed_cfg.allow_hosts,
            &pack_install_dir,
            contrib.working_dir_rel.as_deref(),
            store::http_get_bytes,
        )?;
        // 3. 更新版本标记（升级完成 → 无可用升级），再用新产物重新拉起。
        record.installed_version = entry.artifact_version.clone();
        record.available_version = String::new();
        let mut contrib = contrib;
        contrib.command = path.to_string_lossy().into_owned();
        expand_contrib_env(&mut contrib, &app);
        apply_pack_config_env(&record, &mut contrib, &app);
        apply_managed_port(&mut record, &mut contrib);
        ensure_record_with(
            &mut record,
            &pack_install_dir,
            &contrib,
            probe,
            native_spawn,
        )?;
        registry::save_record(&dir, &record)?;
        sync_managed_client_url(&record);
        if record.health == HealthState::Starting {
            spawn_health_convergence(
                app.clone(),
                dir.clone(),
                record.id.clone(),
                record.base_url.clone(),
            );
        }
        Ok(record)
    })
    .await
    .map_err(|err| format!("managed_dependency_upgrade worker failed: {err}"))?
}

/// 据 feed entry + 离线产物状态刷新记录的升级标记（纯读结果落地，不下载）。
/// up_to_date → 记 `installed_version`、清 `available_version`；否则（落后或缺产物）置
/// `available_version` 为 feed 声明版本作为升级目标（[`managed_dependency_upgrade`] 覆盖式安装对两种情况都成立）。
fn apply_feed_check(
    record: &mut ManagedDependencyRecord,
    entry: &store::StoreEntry,
    status: provision::OfflineArtifactStatus,
) {
    if status.up_to_date {
        record.installed_version = entry.artifact_version.clone();
        record.available_version = String::new();
    } else {
        record.available_version = entry.artifact_version.clone();
    }
}

/// 纯读「检查所有托管记录是否有可用更新」：清单**只拉一次**，逐条 `inspect_artifact_offline` 比对
/// 盘上产物 sha，更新并落库 `available_version`/`installed_version`。**不下载、不 spawn、不改进程**。
/// 缺产物也记为可用升级（升级动作即覆盖式安装）。feed 不可达 → `Err`（调用方决定提示或忽略）；
/// 单条 pack 未启用 / 无 sidecar / 无 entry → 跳过该条。启动恢复与手动「检查更新」共用。
pub fn check_updates(app_data: &Path) -> Result<(), String> {
    let managed: Vec<ManagedDependencyRecord> = registry::list_records(app_data)?
        .into_iter()
        .filter(|r| r.mode == DependencyMode::Managed)
        .collect();
    if managed.is_empty() {
        return Ok(());
    }
    let feed_cfg = feed::load_feed(app_data);
    let manifest = match feed::fetch_manifest(&feed_cfg, store::fetch_manifest_text)? {
        Some(m) => m,
        None => return Ok(()), // 未配置 feed：无从检查。
    };
    for mut record in managed {
        let Ok((pack_install_dir, contrib)) = resolve_pack_sidecar(&record) else {
            continue;
        };
        let Some(entry) = find_host_entry(&manifest, &record.pack_id) else {
            continue;
        };
        let status = provision::inspect_artifact_offline(
            entry,
            &pack_install_dir,
            contrib.working_dir_rel.as_deref(),
        );
        apply_feed_check(&mut record, entry, status);
        // 单条落库失败不影响其它记录（尽力而为）。
        let _ = registry::save_record(app_data, &record);
    }
    Ok(())
}

/// 检查单个托管依赖是否有可用更新（纯读：拉 feed + 哈希盘上产物，不下载、不 spawn）。返回更新后的记录。
#[tauri::command]
pub async fn managed_dependency_check_update(
    app: AppHandle,
    id: String,
) -> Result<ManagedDependencyRecord, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut record = registry::load_record(&dir, &id)?
            .ok_or_else(|| format!("managed_dependency check: unknown id '{id}'"))?;
        if record.mode != DependencyMode::Managed {
            return Ok(record);
        }
        let (pack_install_dir, contrib) = resolve_pack_sidecar(&record)?;
        let feed_cfg = feed::load_feed(&dir);
        let manifest = feed::fetch_manifest(&feed_cfg, store::fetch_manifest_text)?;
        if let Some(entry) = manifest
            .as_ref()
            .and_then(|m| find_host_entry(m, &record.pack_id))
        {
            let status = provision::inspect_artifact_offline(
                entry,
                &pack_install_dir,
                contrib.working_dir_rel.as_deref(),
            );
            apply_feed_check(&mut record, entry, status);
            registry::save_record(&dir, &record)?;
        }
        Ok(record)
    })
    .await
    .map_err(|err| format!("managed_dependency_check_update worker failed: {err}"))?
}

/// 检查全部托管记录的可用更新（[`check_updates`]），返回检查后的最新记录列表（供前端刷新标记）。
#[tauri::command]
pub async fn managed_dependency_check_all_updates(
    app: AppHandle,
) -> Result<Vec<ManagedDependencyRecord>, String> {
    let dir = app_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        check_updates(&dir)?;
        registry::list_records(&dir)
    })
    .await
    .map_err(|err| format!("managed_dependency_check_all_updates worker failed: {err}"))?
}

/// 旧记录补正：源码分发包（ADR 0037）在旧判定下会落成 Config + 空 base_url，
/// 而 Config 不 spawn → 服务永远起不来。用户没设自定义地址时按约定端口转 Managed。
/// 有自定义地址的 Config 是「附着外部服务」的合法选择，绝不覆盖。
pub(crate) fn promote_source_pack_if_needed(
    mut record: ManagedDependencyRecord,
    pack: &crate::extension_host::types::InstalledPackRecord,
) -> ManagedDependencyRecord {
    if record.mode != DependencyMode::Config || !record.base_url.trim().is_empty() {
        return record;
    }
    if pack.state != crate::extension_host::types::ExtensionRuntimeState::Enabled {
        return record;
    }
    let shared_source = pick_sidecar_for_pack(pack)
        .map(|c| matches!(c.runtime, SidecarRuntime::Shared(_)))
        .unwrap_or(false);
    if !shared_source {
        return record;
    }
    let default = super::net_port::default_base_url_for_pack(&record.pack_id);
    if default.is_empty() {
        return record;
    }
    record.mode = DependencyMode::Managed;
    record.base_url = default.to_string();
    if record.declared_version.is_empty() {
        record.declared_version = pack.version.clone();
    }
    record
}

/// 启动时恢复托管服务（ADR 0022 / 选项 A）：对所有 `Managed` 记录逐个 ensure
/// （probe→附着，或 provision 产物+spawn）。已运行的服务会被附着而非重复拉起。
/// 尽力而为——单条失败只记录、不影响其它、不阻断启动。应在 spawn_blocking 后台线程调用。
pub fn reconcile_managed_on_startup(app_data: &Path, app: &AppHandle) {
    let records = match registry::list_records(app_data) {
        Ok(records) => records,
        Err(err) => {
            eprintln!("managed startup reconcile: list failed: {err}");
            return;
        }
    };
    for mut record in records {
        // 启动先把托管权威灌进客户端解析（config-mode 则清除），确保随后加载的
        // 静态配置不能覆盖顺延后的实际端口。
        sync_managed_client_url(&record);
        if record.mode != DependencyMode::Managed {
            if let Some(pack) = find_pack_by_id(&record.pack_id) {
                record = promote_source_pack_if_needed(record, &pack);
                if record.mode == DependencyMode::Managed
                    && registry::save_record(app_data, &record).is_err()
                {
                    continue;
                }
            }
        }
        if record.mode != DependencyMode::Managed {
            continue;
        }
        // 已安装但被用户禁用的 pack：静默跳过，不作为错误刷启动日志（与下文「产物暂不可得」
        // 同属良性跳过）。绝不自动拉起被禁用 pack 的 sidecar；若记录存在但 pack 未安装，则不在此列，
        // 仍进入 ensure 报「not installed」——那是需要暴露的真不一致。
        if let Some(pack) = find_pack_by_id(&record.pack_id) {
            if pack.state != crate::extension_host::types::ExtensionRuntimeState::Enabled {
                continue;
            }
            // 按需加载（ADR 0037）：未收到激活事件前不随应用启动预热。
            if !crate::extension_host::pack_auto_start_allowed(&record.pack_id) {
                continue;
            }
        }
        let outcome = (|| -> Result<(), String> {
            let (pack_install_dir, contrib) = resolve_pack_sidecar(&record)?;
            let Some(mut contrib) =
                prepare_contrib_for_spawn(app_data, &mut record, &pack_install_dir, contrib)?
            else {
                // 产物暂不可得（feed 不可达且盘上无产物）：跳过 spawn，不算错误、不刷日志；
                // 延迟一拍静默重试一次，feed 就绪后自动补装并启动。
                schedule_retry_ensure(app.clone(), app_data.to_path_buf(), record.id.clone());
                return registry::save_record(app_data, &record);
            };
            expand_contrib_env(&mut contrib, app);
            apply_pack_config_env(&record, &mut contrib, app);
            apply_managed_port(&mut record, &mut contrib);
            ensure_record_with(
                &mut record,
                &pack_install_dir,
                &contrib,
                probe,
                native_spawn,
            )?;
            registry::save_record(app_data, &record)?;
            sync_managed_client_url(&record);
            if record.health == HealthState::Starting {
                spawn_health_convergence(
                    app.clone(),
                    app_data.to_path_buf(),
                    record.id.clone(),
                    record.base_url.clone(),
                );
            }
            Ok(())
        })();
        if let Err(err) = outcome {
            eprintln!("managed startup reconcile '{}': {err}", record.id);
        }
    }
}

#[derive(Debug, Clone)]
struct SupervisorRetry {
    failures: u32,
    next_at: Instant,
}

/// 启动后台守护：周期巡检所有「已启用 + Managed」记录——
/// - Healthy：主动探活；进程崩溃/退出 → 置 Unhealthy、广播事件并立即重新拉起；
/// - Unknown / Unhealthy：按退避重试 ensure（2s→60s 封顶，持续到恢复）；ensure 成功但产物仍不可得也计失败退避；
/// - Starting：交给健康收敛线程，超时未就绪由它写回 Unhealthy 后本守护接管重试；
/// - Config 模式 / 未启用 pack / 用户显式停止（`stopped_by_user`）不干预。
/// 守护线程随进程退出，不阻塞关闭。
pub fn spawn_managed_supervisor(app: AppHandle, app_data: PathBuf) {
    let spawned = std::thread::Builder::new()
        .name("afm-managed-supervisor".to_string())
        .spawn(move || {
            let mut retries: HashMap<String, SupervisorRetry> = HashMap::new();
            loop {
                std::thread::sleep(SUPERVISOR_TICK);
                supervisor_tick(&app, &app_data, &mut retries);
            }
        });
    if let Err(err) = spawned {
        eprintln!("managed supervisor spawn failed: {err}");
    }
}

/// 单轮巡检（独立函数便于测试与排障）。
fn supervisor_tick(app: &AppHandle, app_data: &Path, retries: &mut HashMap<String, SupervisorRetry>) {
    let records = match registry::list_records(app_data) {
        Ok(records) => records,
        Err(err) => {
            eprintln!("managed supervisor: list failed: {err}");
            return;
        }
    };
    let mut live_ids: HashSet<String> = HashSet::new();
    for mut record in records {
        if record.mode != DependencyMode::Managed || record.stopped_by_user {
            retries.remove(&record.id);
            continue;
        }
        let Some(pack) = find_pack_by_id(&record.pack_id) else {
            retries.remove(&record.id);
            continue;
        };
        if pack.state != crate::extension_host::types::ExtensionRuntimeState::Enabled {
            retries.remove(&record.id);
            continue;
        }
        // 按需加载（ADR 0037）：未激活的惰性 pack 不巡检、不自动拉起。
        if !crate::extension_host::pack_auto_start_allowed(&record.pack_id) {
            retries.remove(&record.id);
            continue;
        }
        live_ids.insert(record.id.clone());
        // Healthy 也要探活：服务被 kill / 崩溃后注册表不会自己知道。
        if record.health == HealthState::Healthy {
            if crate::tool_runtime::health_check(&record.base_url).is_ok() {
                retries.remove(&record.id);
                continue;
            }
            record.health = HealthState::Unhealthy;
            let _ = registry::save_record(app_data, &record);
            let _ = app.emit(MANAGED_HEALTH_EVENT, record.id.clone());
            retries.remove(&record.id);
        }
        let ready = retries
            .get(&record.id)
            .map(|state| Instant::now() >= state.next_at)
            .unwrap_or(true);
        if !supervisor_should_ensure(&record, ready) {
            continue;
        }
        let outcome = ensure_record_full(app, app_data, &record.id);
        match outcome {
            Ok(updated)
                if matches!(updated.health, HealthState::Healthy | HealthState::Starting) =>
            {
                retries.remove(&record.id);
                if updated.health == HealthState::Healthy {
                    let _ = app.emit(MANAGED_HEALTH_EVENT, record.id.clone());
                }
            }
            Ok(updated) => {
                // ensure 返回 Ok 但服务仍不可用（如产物暂不可得，feed 不可达且盘上无产物）：
                // 同样计入退避，避免每个 tick 反复拉清单/探测。
                record_failure(&record.id, &format!("health={:?}", updated.health), retries);
            }
            Err(err) => record_failure(&record.id, &err, retries),
        }
    }
    retries.retain(|id, _| live_ids.contains(id));
}

fn record_failure(id: &str, reason: &str, retries: &mut HashMap<String, SupervisorRetry>) {
    let state = retries
        .entry(id.to_string())
        .or_insert_with(|| SupervisorRetry {
            failures: 0,
            next_at: Instant::now(),
        });
    state.failures = state.failures.saturating_add(1);
    let backoff = supervisor_retry_backoff(state.failures);
    state.next_at = Instant::now() + backoff;
    eprintln!(
        "managed supervisor '{id}' ensure failed (attempt {}, retry in {}s): {reason}",
        state.failures,
        backoff.as_secs()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn record(base_url: &str) -> ManagedDependencyRecord {
        ManagedDependencyRecord {
            id: "awam.file-gateway".to_string(),
            pack_id: "awam.file-gateway".to_string(),
            base_url: base_url.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn config_mode_source_pack_is_promoted_without_custom_url() {
        use crate::extension_host::types::{
            ExtensionPermission, ExtensionRuntimeState, InstalledPackRecord,
        };

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("pack.json"),
            r#"{"id":"awam.knowledge","name":"KM","version":"0.2.0","apiVersion":"afm-extension.1","extensionKind":"service","main":"src/main.py","permissions":["spawnSidecar"],"contributions":{"sidecars":[{"id":"km","command":"src/main.py","args":[],"runtime":{"shared":"python"}}]}}"#,
        )
        .unwrap();
        let pack = InstalledPackRecord {
            id: "awam.knowledge".to_string(),
            name: "KM".to_string(),
            version: "0.2.0".to_string(),
            state: ExtensionRuntimeState::Enabled,
            permissions: vec![ExtensionPermission::SpawnSidecar],
            install_path: dir.path().to_string_lossy().into_owned(),
            last_error: None,
            lazy_activation: false,
        };

        let mut rec = record("");
        rec.id = "awam.knowledge".to_string();
        rec.pack_id = "awam.knowledge".to_string();
        rec.mode = DependencyMode::Config;
        let promoted = promote_source_pack_if_needed(rec, &pack);
        assert_eq!(promoted.mode, DependencyMode::Managed);
        assert_eq!(promoted.base_url, "http://127.0.0.1:18790");

        // 用户显式配了地址的 Config 是「附着外部服务」，不能覆盖。
        let mut custom = record("http://127.0.0.1:9999");
        custom.id = "awam.knowledge".to_string();
        custom.pack_id = "awam.knowledge".to_string();
        custom.mode = DependencyMode::Config;
        let unchanged = promote_source_pack_if_needed(custom, &pack);
        assert_eq!(unchanged.mode, DependencyMode::Config);
        assert_eq!(unchanged.base_url, "http://127.0.0.1:9999");
    }

    fn contrib() -> SidecarContribution {
        SidecarContribution {
            id: "awam-file".to_string(),
            command: "tool.exe".to_string(),
            args: vec!["http".to_string()],
            working_dir_rel: None,
            runtime: Default::default(),
            env: Default::default(),
            port_env: None,
        }
    }

    #[test]
    fn ensure_requires_configured_base_url() {
        let mut rec = record("");
        let called = Cell::new(false);
        let err = ensure_record_with(
            &mut rec,
            Path::new("/tmp"),
            &contrib(),
            |_| Ok(()),
            |_d, _c| {
                called.set(true);
                Ok(1)
            },
        )
        .unwrap_err();
        assert!(err.contains("base_url not configured"), "{err}");
        assert!(!called.get());
    }

    #[test]
    fn ensure_attach_keeps_existing_pid_and_sets_healthy() {
        let mut rec = record("http://127.0.0.1:18787");
        rec.spawned_pid = Some(7);
        let spawned = Cell::new(false);
        ensure_record_with(
            &mut rec,
            Path::new("/tmp"),
            &contrib(),
            |_| Ok(()),
            |_d, _c| {
                spawned.set(true);
                Ok(99)
            },
        )
        .unwrap();
        assert!(!spawned.get());
        assert_eq!(rec.spawned_pid, Some(7), "attach must not clobber pid");
        assert_eq!(rec.health, HealthState::Healthy);
    }

    #[test]
    fn ensure_spawn_records_new_pid() {
        let mut rec = record("http://127.0.0.1:18787");
        ensure_record_with(
            &mut rec,
            Path::new("/tmp"),
            &contrib(),
            |_| Err::<(), _>("down".to_string()),
            |_d, _c| Ok(42),
        )
        .unwrap();
        assert_eq!(rec.spawned_pid, Some(42));
        assert_eq!(rec.health, HealthState::Starting);
    }

    #[test]
    fn stop_clears_pid_and_refuses_non_self_spawned() {
        let mut rec = record("http://x");
        rec.spawned_pid = Some(5);
        let killed = Cell::new(0u32);
        stop_record_with(&mut rec, |p| killed.set(p)).unwrap();
        assert_eq!(killed.get(), 5);
        assert_eq!(rec.spawned_pid, None);
        assert_eq!(rec.health, HealthState::Unhealthy);
        assert!(rec.stopped_by_user, "explicit stop must pause the supervisor");

        let mut not_spawned = record("http://x");
        assert!(stop_record_with(&mut not_spawned, |_| panic!("must not kill")).is_err());
    }

    #[test]
    fn supervisor_should_ensure_only_for_enabled_managed_unhealthy_records() {
        let mut rec = record("http://x");
        rec.mode = DependencyMode::Managed;
        rec.health = HealthState::Unhealthy;
        assert!(supervisor_should_ensure(&rec, true));
        assert!(!supervisor_should_ensure(&rec, false), "backoff not elapsed");

        rec.stopped_by_user = true;
        assert!(!supervisor_should_ensure(&rec, true), "user stop respected");
        rec.stopped_by_user = false;

        rec.health = HealthState::Healthy;
        assert!(!supervisor_should_ensure(&rec, true), "healthy probed elsewhere");
        rec.health = HealthState::Starting;
        assert!(!supervisor_should_ensure(&rec, true), "convergence owns starting");

        rec.health = HealthState::Unknown;
        assert!(supervisor_should_ensure(&rec, true));
        rec.mode = DependencyMode::Config;
        assert!(!supervisor_should_ensure(&rec, true), "config mode never auto-spawns");
    }

    #[test]
    fn supervisor_retry_backoff_grows_and_caps() {
        assert_eq!(supervisor_retry_backoff(0), Duration::ZERO);
        assert_eq!(supervisor_retry_backoff(1), Duration::from_secs(2));
        assert_eq!(supervisor_retry_backoff(2), Duration::from_secs(4));
        assert_eq!(supervisor_retry_backoff(3), Duration::from_secs(8));
        assert_eq!(supervisor_retry_backoff(4), Duration::from_secs(16));
        assert_eq!(supervisor_retry_backoff(5), Duration::from_secs(32));
        assert_eq!(supervisor_retry_backoff(6), Duration::from_secs(60));
        assert_eq!(supervisor_retry_backoff(50), Duration::from_secs(60));
    }

    fn entry(version: &str) -> store::StoreEntry {
        store::StoreEntry {
            pack_id: "awam.tool-runtime".to_string(),
            artifact_version: version.to_string(),
            asset_url: "http://127.0.0.1:8078/artifacts/awam-tool-manager.exe".to_string(),
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".to_string(),
            file_name: Some("awam-tool-manager.exe".to_string()),
            base_url: "http://127.0.0.1:18778".to_string(),
            asset_fallback_url: None,
            platform: None,
        }
    }

    #[test]
    fn apply_feed_check_current_clears_available_and_records_installed() {
        let mut rec = record("http://x");
        rec.mode = DependencyMode::Managed;
        rec.available_version = "0.0.9".to_string();
        apply_feed_check(
            &mut rec,
            &entry("0.1.0"),
            provision::OfflineArtifactStatus {
                present: true,
                up_to_date: true,
            },
        );
        assert_eq!(rec.installed_version, "0.1.0");
        assert_eq!(rec.available_version, "");
    }

    #[test]
    fn apply_feed_check_stale_or_absent_marks_available_without_touching_installed() {
        let mut stale = record("http://x");
        stale.installed_version = "0.1.0".to_string();
        apply_feed_check(
            &mut stale,
            &entry("0.2.0"),
            provision::OfflineArtifactStatus {
                present: true,
                up_to_date: false,
            },
        );
        assert_eq!(stale.available_version, "0.2.0");
        assert_eq!(
            stale.installed_version, "0.1.0",
            "stale keeps known installed version"
        );

        let mut absent = record("http://x");
        apply_feed_check(
            &mut absent,
            &entry("0.2.0"),
            provision::OfflineArtifactStatus {
                present: false,
                up_to_date: false,
            },
        );
        assert_eq!(
            absent.available_version, "0.2.0",
            "absent artifact is an installable update target"
        );
    }

    #[test]
    fn resolve_env_value_expands_setting_placeholder() {
        let got = resolve_env_value("${afm:settings:power.awamKnowledgeServiceToken}", |k| {
            assert_eq!(k, "power.awamKnowledgeServiceToken");
            "secret-123".to_string()
        });
        assert_eq!(got, "secret-123");
    }

    #[test]
    fn resolve_env_value_passthrough_without_lookup() {
        assert_eq!(
            resolve_env_value("plain-value", |_| panic!("must not look up")),
            "plain-value"
        );
        // 前缀不匹配 / 缺尾 `}` 都原样返回。
        assert_eq!(
            resolve_env_value("${afm:settings:x", |_| panic!("no lookup")),
            "${afm:settings:x"
        );
    }

    #[test]
    fn offline_fallback_resolves_pack_relative_script_entry() {
        // 真包（file-gateway / knowledge）的 command 是两层以上的包内路径，
        // 其中段目录名与文件名都带信息；只取 file_name 会丢路径 → 静默不 spawn。
        let tmp = tempfile::tempdir().unwrap();
        let pack = tmp.path();
        let entry = pack.join("src/awam_resource_gateway/__main__.py");
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, "# entry\n").unwrap();

        let mut c = contrib();
        c.command = "src/awam_resource_gateway/__main__.py".to_string();
        c.working_dir_rel = Some(".".to_string());
        c.runtime = crate::extension_host::types::SidecarRuntime::Shared(
            crate::extension_host::types::SharedRuntime::Python,
        );

        let resolved = resolve_offline_or_skip(pack, c).expect("pack-relative entry must resolve");
        assert_eq!(Path::new(&resolved.command), entry);
        assert_eq!(resolved.args, vec!["http".to_string()]);
    }

    #[test]
    fn offline_fallback_keeps_legacy_bare_exe_lookup() {
        // 旧 onefile 产物：command 是裸文件名，落在 sidecar（缺省 workingDirRel）。
        let tmp = tempfile::tempdir().unwrap();
        let pack = tmp.path();
        let exe = pack.join("sidecar/tool.exe");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "MZ").unwrap();

        let resolved = resolve_offline_or_skip(pack, contrib()).expect("legacy exe must resolve");
        assert_eq!(Path::new(&resolved.command), exe);

        // 盘上没有 → 跳过 spawn（不是「用不存在的路径硬起」）。
        std::fs::remove_file(&exe).unwrap();
        assert!(resolve_offline_or_skip(pack, contrib()).is_none());
    }

    #[test]
    fn prepare_contrib_skips_artifact_download_for_shared_runtime() {
        // shared 档包没有可下载的 exe；即使 feed 里有旧 entry 也不能走下载分支，
        // 否则 command 被改成 exe 路径，shared 再前置解释器 = `python xxx.exe`。
        let tmp = tempfile::tempdir().unwrap();
        let pack = tmp.path().join("pack");
        std::fs::create_dir_all(&pack).unwrap();
        std::fs::write(pack.join("server.py"), "# server\n").unwrap();
        let app = tmp.path().join("appdata");
        std::fs::create_dir_all(&app).unwrap();

        let mut rec = record("http://127.0.0.1:18778");
        rec.mode = DependencyMode::Managed;
        let mut c = contrib();
        c.command = "server.py".to_string();
        c.working_dir_rel = Some(".".to_string());
        c.runtime = crate::extension_host::types::SidecarRuntime::Shared(
            crate::extension_host::types::SharedRuntime::Python,
        );

        let got = prepare_contrib_for_spawn(&app, &mut rec, &pack, c)
            .unwrap()
            .expect("shared-runtime pack must resolve inside the pack");
        assert_eq!(Path::new(&got.command), pack.join("server.py"));
    }
}
