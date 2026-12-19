// SPDX-License-Identifier: GPL-3.0-or-later
//! 扩展开发模式（dev mode）：**一个全局开关**，默认监视源码仓库的
//! `packs/` 目录——打开即自动安装并轮询监视其中**全部**扩展包，保存
//! 源文件 → 自动重装（=update，保启用状态）→ emit [`PACK_RELOADED_EVENT`]，
//! 前端据此刷新贡献与 Webview。不需要手动挑选目录，也没有逐包控制。
//!
//! - `extension_host_dev_mode_status`：读开关状态 + 仓库 packs 发现结果；
//! - `extension_host_dev_mode_set`：一键开/关。开 = 安装 + 监视全部仓库包；
//!   关 = 停全部监视线程（已装 pack 保留不动）；
//! - [`reattach_dev_mode`]：启动时按持久化开关恢复监视。
//!
//! 开关持久化在 `{packs_root}/dev-mode.json`（`{"enabled": bool}`）——
//! packs 根下的普通文件，`load_from_disk` 只扫子目录，不会误当 pack。
//! 旧版 per-pack 记录 `dev-links.json` 在写入时顺手清除（一次性迁移）。
//!
//! 仓库 packs 目录由编译期路径定位：`CARGO_MANIFEST_DIR`（src-tauri）的
//! 父目录 + `packs`。dev 构建必然在源码树里编译，路径恒成立；目录缺失
//! （包被挪走等）时开/关返回错误、状态列出空清单，不 panic。
//!
//! 语义：**源目录是唯一真相**。每次热重载都会用源目录整体替换安装副本
//! （包括 `data/`——安装副本里的运行时数据会被源目录内容覆盖，与正常
//! 升级路径语义一致）。监视刻意跳过依赖/缓存目录（`deps/`、`.venv/`、
//! `node_modules/` 等），它们的产物变化不触发重载。`_`/`.` 前缀的目录
//! （`_template` 等脚手架）与没有 `pack.json` 的目录不参与。

use super::commands::host;
use super::pack_fs;
use super::types::ExtensionRuntimeState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// 热重载完成事件名（前端 `src/state/packDevLinks.ts` 同名常量成对）。
pub const PACK_RELOADED_EVENT: &str = "extension-host:pack-reloaded";

/// 轮询间隔：dev 场景 1s 内响应足够，避免高频扫描磁盘。
const POLL_INTERVAL: Duration = Duration::from_millis(800);
/// 静默窗口：变化停止后等一拍再重装（编辑器保存常是多个连续写操作）。
const QUIET_WINDOW: Duration = Duration::from_millis(400);
/// 静默窗口轮数上限：持续写入（如构建产物边生成）最多等 ~10s，之后按当前状态重装。
const MAX_QUIET_ROUNDS: u32 = 25;

/// 一个被监视的仓库扩展包（packId + 源目录）。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DevModePack {
    pub pack_id: String,
    pub source_dir: String,
}

/// dev 模式状态（`extension_host_dev_mode_status` / `..._set` 返回）。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DevModeStatus {
    pub enabled: bool,
    /// 仓库 packs 目录（编译期定位）；目录缺失时为 `None`。
    pub packs_dir: Option<String>,
    /// 仓库里发现的可监视扩展包（开关关闭时也返回——预览会监视哪些）。
    pub packs: Vec<DevModePack>,
}

/// `extension-host:pack-reloaded` 事件载荷。`ensureError` 仅作提示：
/// 托管服务拉不起来不算重载失败（安装已完成，与 install job 语义一致）。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackReloadedEvent {
    pub pack_id: String,
    pub version: String,
    pub ok: bool,
    pub error: Option<String>,
    pub ensure_error: Option<String>,
}

/// `dev-mode.json` 落盘结构。
#[derive(Default, Serialize, Deserialize)]
struct DevModeFile {
    #[serde(default)]
    enabled: bool,
}

fn dev_mode_path(root: &Path) -> PathBuf {
    root.join("dev-mode.json")
}

/// 读取开关标记；文件不存在/损坏视为关（损坏不阻断，下次保存覆盖修复）。
pub(crate) fn load_enabled(root: &Path) -> bool {
    let Ok(text) = fs::read_to_string(dev_mode_path(root)) else {
        return false;
    };
    serde_json::from_str::<DevModeFile>(&text)
        .map(|file| file.enabled)
        .unwrap_or(false)
}

fn save_enabled(root: &Path, enabled: bool) -> Result<(), String> {
    let path = dev_mode_path(root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create feature-packs directory: {err}"))?;
    }
    let text = serde_json::to_string_pretty(&DevModeFile { enabled })
        .map_err(|err| format!("Failed to serialize dev mode flag: {err}"))?;
    fs::write(&path, text).map_err(|err| format!("Failed to write dev mode flag: {err}"))?;
    // 旧版 per-pack 链接记录已无意义，顺手清掉（一次性迁移，尽力而为）。
    let _ = fs::remove_file(root.join("dev-links.json"));
    Ok(())
}

// ---------------------------------------------------------------------------
// 仓库 packs 目录发现
// ---------------------------------------------------------------------------

/// 源码仓库的 `packs/` 目录：`CARGO_MANIFEST_DIR`（src-tauri）父目录下。
/// dev 构建必然在源码树里编译，路径恒成立；目录不存在返回 `None`。
pub fn repo_packs_dir() -> Option<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()?
        .join("packs");
    dir.is_dir().then_some(dir)
}

/// 扫描仓库 packs 目录的直接子目录：含 `pack.json` 的都是可监视扩展包。
/// `_`/`.` 前缀目录（`_template` 等脚手架）与清单读不出来的目录跳过。
pub(crate) fn discover_dev_packs(packs_root: &Path) -> Vec<DevModePack> {
    let mut packs: Vec<DevModePack> = Vec::new();
    let Ok(entries) = fs::read_dir(packs_root) else {
        return packs;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('_') || name.starts_with('.') {
            continue;
        }
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("pack.json").is_file() {
            continue;
        }
        let pack_id = match pack_fs::read_manifest_any(&dir) {
            Ok(manifest) => manifest.id().to_string(),
            Err(err) => {
                eprintln!("dev mode skips '{}': {err}", dir.display());
                continue;
            }
        };
        packs.push(DevModePack {
            pack_id,
            source_dir: dir.to_string_lossy().into_owned(),
        });
    }
    packs.sort_by(|a, b| a.pack_id.cmp(&b.pack_id));
    packs
}

// ---------------------------------------------------------------------------
// 源目录快照（变化检测）
// ---------------------------------------------------------------------------

/// 单文件时间戳（相对源根的路径 + mtime + size）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileStamp {
    path: String,
    mtime_ms: u128,
    size: u64,
}

/// 监视时跳过的目录名：依赖产物 / 缓存 / VCS 元数据。改它们不触发重载。
const SNAPSHOT_SKIP_DIRS: &[&str] = &[
    "deps",
    ".venv",
    "venv",
    "__pycache__",
    "node_modules",
    ".git",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".afm-staging",
];

pub(crate) fn should_skip_dir(name: &str) -> bool {
    SNAPSHOT_SKIP_DIRS.iter().any(|skip| *skip == name)
}

/// 源目录文件时间戳快照（已排序，可直接比较）。目录 mtime 不参与——
/// 只有文件内容的增删改才值得重装。
pub(crate) fn snapshot_source_dir(root: &Path) -> Vec<FileStamp> {
    let mut stamps: Vec<FileStamp> = walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.file_type().is_file() || !should_skip_dir(&entry.file_name().to_string_lossy())
        })
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_file())
        .map(|entry| {
            let metadata = entry.metadata().ok();
            FileStamp {
                path: entry.path().to_string_lossy().into_owned(),
                mtime_ms: metadata
                    .as_ref()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis())
                    .unwrap_or(0),
                size: metadata.as_ref().map(|meta| meta.len()).unwrap_or(0),
            }
        })
        .collect();
    stamps.sort_by(|a, b| a.path.cmp(&b.path));
    stamps
}

/// 变化停止前反复重拍：编辑器/构建器还在写就继续等，静默一拍即返回。
fn wait_until_quiet(source_dir: &Path, stop: &AtomicBool) -> Vec<FileStamp> {
    let mut snapshot = snapshot_source_dir(source_dir);
    for _ in 0..MAX_QUIET_ROUNDS {
        if stop.load(Ordering::Relaxed) {
            return snapshot;
        }
        std::thread::sleep(QUIET_WINDOW);
        let next = snapshot_source_dir(source_dir);
        if next == snapshot {
            break;
        }
        snapshot = next;
    }
    snapshot
}

// ---------------------------------------------------------------------------
// 监视线程注册表
// ---------------------------------------------------------------------------

struct WatcherHandle {
    stop: Arc<AtomicBool>,
}

fn watchers() -> &'static Mutex<BTreeMap<String, WatcherHandle>> {
    static WATCHERS: OnceLock<Mutex<BTreeMap<String, WatcherHandle>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn stop_watcher(pack_id: &str) {
    if let Ok(mut map) = watchers().lock() {
        if let Some(handle) = map.remove(pack_id) {
            handle.stop.store(true, Ordering::Relaxed);
        }
    }
}

/// 停掉全部监视线程（开关关闭时用）。已装 pack 保留不动。
fn stop_all_watchers() {
    if let Ok(mut map) = watchers().lock() {
        for (_, handle) in map.iter() {
            handle.stop.store(true, Ordering::Relaxed);
        }
        map.clear();
    }
}

/// 为 pack 起一个监视线程（同 pack 已有监视先停再起）。
///
/// `sync_first`：线程开头先同步安装一次（启动重挂用——应用未运行期间
/// 源目录可能已变化）；`dev_mode_set` 自己刚装过，传 `false` 免装两遍。
fn spawn_watcher(app: &AppHandle, pack_id: &str, source_dir: PathBuf, sync_first: bool) {
    stop_watcher(pack_id);
    let stop = Arc::new(AtomicBool::new(false));
    let handle = WatcherHandle {
        stop: stop.clone(),
    };
    if let Ok(mut map) = watchers().lock() {
        map.insert(pack_id.to_string(), handle);
    }
    let app = app.clone();
    let pack_id = pack_id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        watcher_loop(&app, &pack_id, &source_dir, &stop, sync_first)
    });
}

fn watcher_loop(
    app: &AppHandle,
    pack_id: &str,
    source_dir: &Path,
    stop: &AtomicBool,
    sync_first: bool,
) {
    if sync_first {
        reload_dev_pack(app, pack_id, source_dir);
    }
    let mut last = snapshot_source_dir(source_dir);
    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        std::thread::sleep(POLL_INTERVAL);
        if stop.load(Ordering::Relaxed) {
            return;
        }
        let current = snapshot_source_dir(source_dir);
        if current == last {
            continue;
        }
        // 有变化：等静默再重装，避免对着半写的文件装一半。
        last = wait_until_quiet(source_dir, stop);
        reload_dev_pack(app, pack_id, source_dir);
    }
}

/// 已启用且有托管记录时 ensure 一次；失败不致命（install job 同语义）。
/// script / uiOnly pack 没有 managed 记录，`ensure_record_full` 会报
/// unknown id——所以这里先探记录，没有就跳过。
fn ensure_if_managed_enabled(
    app: &AppHandle,
    config_dir: &Path,
    pack_id: &str,
    record: &super::types::InstalledPackRecord,
) -> Option<String> {
    if record.state != ExtensionRuntimeState::Enabled {
        return None;
    }
    // 按需加载（ADR 0037）：热重载不替惰性 pack 自动拉起服务，等首次按需事件。
    if !super::pack_auto_start_allowed(pack_id) {
        return None;
    }
    let has_record = crate::managed_dependency::registry::load_record(config_dir, pack_id)
        .ok()
        .flatten()
        .is_some();
    if !has_record {
        return None;
    }
    crate::managed_dependency::commands::ensure_record_full(app, config_dir, pack_id)
        .err()
        .map(|err| err.to_string())
}

/// 重载一个 dev 监视包：install_pack（装或更新，保启用状态）→ enabled 且有
/// managed 记录时 ensure（失败不致命）→ emit [`PACK_RELOADED_EVENT`]。
fn reload_dev_pack(app: &AppHandle, pack_id: &str, source_dir: &Path) {
    let result = host().install_pack(source_dir);
    let config_dir = app.path().app_config_dir().ok();
    let ensure_error = match (result.success, &result.pack, config_dir.as_deref()) {
        (true, Some(record), Some(config_dir)) => {
            ensure_if_managed_enabled(app, config_dir, pack_id, record)
        }
        _ => None,
    };
    let event = PackReloadedEvent {
        pack_id: pack_id.to_string(),
        version: result
            .pack
            .as_ref()
            .map(|pack| pack.version.clone())
            .unwrap_or_default(),
        ok: result.success,
        error: result.error.clone(),
        ensure_error,
    };
    let _ = app.emit(PACK_RELOADED_EVENT, &event);
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

/// 读 dev 模式状态：开关标记 + 仓库 packs 目录 + 发现的扩展包清单。
#[tauri::command]
pub fn extension_host_dev_mode_status(app: AppHandle) -> Result<DevModeStatus, String> {
    if !cfg!(debug_assertions) {
        return Err("extension_host_dev_mode_status is only available in dev builds".to_string());
    }
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("app config dir: {err}"))?;
    let root = pack_fs::packs_root(&config_dir);
    let packs_dir = repo_packs_dir();
    Ok(DevModeStatus {
        enabled: load_enabled(&root),
        packs_dir: packs_dir
            .as_ref()
            .map(|dir| dir.to_string_lossy().into_owned()),
        packs: packs_dir
            .as_deref()
            .map(discover_dev_packs)
            .unwrap_or_default(),
    })
}

/// 一键开/关扩展开发模式（全部仓库包一起，无逐包控制）。
///
/// 开：发现仓库 packs 目录下的全部扩展包 → 逐个 install_pack（保启用
/// 语义）+ 有托管记录则 ensure + 起监视线程；单个包失败不阻断其他包
/// （错误打印 + 后续源目录变化仍会触发重载事件）。
/// 关：停全部监视线程，已装 pack 保留不动。
#[tauri::command]
pub async fn extension_host_dev_mode_set(
    app: AppHandle,
    enabled: bool,
) -> Result<DevModeStatus, String> {
    if !cfg!(debug_assertions) {
        return Err("extension_host_dev_mode_set is only available in dev builds".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let config_dir = app
            .path()
            .app_config_dir()
            .map_err(|err| format!("app config dir: {err}"))?;
        let packs_dir = repo_packs_dir().ok_or_else(|| {
            "repo packs directory not found (dev builds expect the source checkout)".to_string()
        })?;
        let packs = discover_dev_packs(&packs_dir);
        if enabled {
            let root = pack_fs::packs_root(&config_dir);
            for pack in &packs {
                let source = PathBuf::from(&pack.source_dir);
                let result = host().install_pack(&source);
                if !result.success {
                    eprintln!(
                        "dev mode initial install for '{}' failed: {}",
                        pack.pack_id,
                        result.error.unwrap_or_default()
                    );
                } else if let Some(record) = &result.pack {
                    if let Some(err) =
                        ensure_if_managed_enabled(&app, &config_dir, &pack.pack_id, record)
                    {
                        eprintln!("dev mode ensure for '{}' failed: {err}", pack.pack_id);
                    }
                }
                spawn_watcher(&app, &pack.pack_id, source, false);
            }
            save_enabled(&root, true)?;
        } else {
            stop_all_watchers();
            let root = pack_fs::packs_root(&config_dir);
            save_enabled(&root, false)?;
        }
        Ok(DevModeStatus {
            enabled,
            packs_dir: Some(packs_dir.to_string_lossy().into_owned()),
            packs,
        })
    })
    .await
    .map_err(|err| format!("extension_host_dev_mode_set worker failed: {err}"))?
}

/// 卸载 pack 时停掉它的监视线程——否则下次源目录变化会把刚卸载的包
/// 「复活」。开关标记不动：下次开/关或重启仍按全局开关恢复全部监视。
pub(crate) fn on_pack_uninstalled(pack_id: &str) {
    stop_watcher(pack_id);
}

/// 启动时恢复 dev 模式：开关开着 → 重新发现仓库 packs 并逐个起监视线程
/// （先同步装一次，应用未运行期间源目录可能已变化）；开关关着或仓库
/// 目录缺失 → 什么都不做。release 构建不恢复（dev 命令一律拒绝）。
pub(crate) fn reattach_dev_mode(app: &AppHandle, config_dir: &Path) {
    if !cfg!(debug_assertions) {
        return;
    }
    let root = pack_fs::packs_root(config_dir);
    if !load_enabled(&root) {
        return;
    }
    let Some(packs_dir) = repo_packs_dir() else {
        return;
    };
    for pack in discover_dev_packs(&packs_dir) {
        spawn_watcher(app, &pack.pack_id, PathBuf::from(pack.source_dir), true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_pack(dir: &Path, id: &str, version: &str, extra_file: Option<(&str, &str)>) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("pack.json"),
            format!(
                r#"{{
                    "id":"{id}",
                    "name":"Demo",
                    "version":"{version}",
                    "apiVersion":"afm-extension.1",
                    "extensionKind":"uiOnly",
                    "contributions":{{}}
                }}"#
            ),
        )
        .unwrap();
        if let Some((name, content)) = extra_file {
            let target = dir.join(name);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(target, content).unwrap();
        }
    }

    #[test]
    fn enabled_flag_roundtrip_and_corruption_tolerated() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert!(!load_enabled(root), "missing file means disabled");

        save_enabled(root, true).unwrap();
        assert!(load_enabled(root), "saved flag must roundtrip");
        save_enabled(root, false).unwrap();
        assert!(!load_enabled(root), "flag must roundtrip back to false");

        fs::write(dev_mode_path(root), "not json").unwrap();
        assert!(!load_enabled(root), "corrupted file falls back to disabled");
    }

    #[test]
    fn save_enabled_clears_legacy_dev_links_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("dev-links.json"), "{}").unwrap();
        save_enabled(root, true).unwrap();
        assert!(
            !root.join("dev-links.json").exists(),
            "legacy per-pack records must be removed on save"
        );
    }

    #[test]
    fn discover_dev_packs_finds_packs_and_skips_scaffolds() {
        let tmp = tempfile::tempdir().unwrap();
        let packs_root = tmp.path().join("packs");
        write_pack(&packs_root.join("zeta"), "zeta.pack", "0.1.0", None);
        write_pack(&packs_root.join("alpha"), "alpha.pack", "0.2.0", None);
        // `_` 前缀 = 脚手架（_template 同理），不参与监视。
        write_pack(&packs_root.join("_scaffold"), "scaffold.pack", "0.1.0", None);
        // 没有 pack.json 的目录跳过。
        fs::create_dir_all(packs_root.join("not-a-pack")).unwrap();
        fs::write(packs_root.join("stray.txt"), "x").unwrap();

        let packs = discover_dev_packs(&packs_root);
        let ids: Vec<&str> = packs.iter().map(|p| p.pack_id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["alpha.pack", "zeta.pack"],
            "ids sorted by pack id, scaffolds and non-packs skipped"
        );
        for pack in &packs {
            assert!(Path::new(&pack.source_dir).is_dir());
        }
    }

    /// dev 构建必然在源码树里编译：仓库 packs 目录定位得到，且能发现
    /// 四个自带扩展（真实样本钉住「默认就是源码同目录的扩展包」）。
    #[test]
    fn repo_packs_dir_discovers_the_four_shipped_packs() {
        let packs_dir = repo_packs_dir().expect("dev builds compile inside the source checkout");
        let packs = discover_dev_packs(&packs_dir);
        let ids: Vec<&str> = packs.iter().map(|p| p.pack_id.as_str()).collect();
        for expected in ["awam.ditto", "awam.file-gateway", "awam.knowledge", "awam.tool-runtime"] {
            assert!(ids.contains(&expected), "missing {expected} in {ids:?}");
        }
        assert!(
            !ids.iter().any(|id| id.starts_with('_')),
            "scaffold dirs must never be watched: {ids:?}"
        );
        for pack in &packs {
            assert!(
                Path::new(&pack.source_dir).starts_with(&packs_dir),
                "{} must live under the repo packs dir",
                pack.source_dir
            );
        }
    }

    #[test]
    fn snapshot_detects_file_add_and_manifest_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_pack(&src, "demo.pack", "0.1.0", None);

        let first = snapshot_source_dir(&src);
        assert!(
            first.len() == 1,
            "only pack.json expected, got {first:?}"
        );

        // 新增 ui 文件 → 快照变化。
        fs::create_dir_all(src.join("ui")).unwrap();
        fs::write(src.join("ui").join("index.html"), "<html></html>").unwrap();
        let second = snapshot_source_dir(&src);
        assert_ne!(first, second, "added file must change the snapshot");

        // 改清单版本 → 快照变化（mtime/size 任一变动即可）。
        write_pack(&src, "demo.pack", "0.2.0", Some(("ui/index.html", "<html>ok</html>")));
        let third = snapshot_source_dir(&src);
        assert_ne!(second, third, "manifest edit must change the snapshot");
    }

    #[test]
    fn snapshot_skips_dependency_and_cache_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_pack(&src, "demo.pack", "0.1.0", None);
        for noisy in ["deps", ".venv", "venv", "__pycache__", "node_modules", ".git"] {
            fs::create_dir_all(src.join(noisy)).unwrap();
            fs::write(src.join(noisy).join("touched.bin"), b"noise").unwrap();
        }
        fs::create_dir_all(src.join("ui")).unwrap();
        fs::write(src.join("ui").join("index.html"), "<html></html>").unwrap();

        let snapshot = snapshot_source_dir(&src);
        let paths: Vec<&str> = snapshot
            .iter()
            .map(|stamp| stamp.path.as_str())
            .collect();
        assert!(
            paths.iter().any(|p| p.ends_with("ui") || p.contains("index.html")),
            "real ui file must be watched, got {paths:?}"
        );
        assert!(
            !paths
                .iter()
                .any(|p| p.contains("touched.bin") || p.contains("deps") || p.contains(".venv")),
            "dependency/cache noise must be skipped, got {paths:?}"
        );
    }

    /// dev 模式核心语义基线：源目录改版本号 → 重装（install_pack）后
    /// 已装记录版本更新且**保持启用**。这是监视线程每次变化后做的事。
    #[test]
    fn reinstall_from_source_updates_version_and_keeps_enabled() {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        let src = tmp.path().join("src");
        let pack_host = super::super::host::ExtensionHost::new();
        pack_host.load_from_disk(&app_data).unwrap();

        write_pack(&src, "demo.pack", "0.1.0", None);
        let installed = pack_host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        assert_eq!(
            installed.pack.as_ref().unwrap().version,
            "0.1.0",
            "initial install records the source version"
        );
        assert_eq!(
            installed.pack.as_ref().unwrap().state,
            ExtensionRuntimeState::Enabled,
            "new install lands enabled"
        );

        // 模拟开发者保存：清单版本 + ui 文件一起改。
        write_pack(&src, "demo.pack", "0.2.0", Some(("ui/index.html", "<html>v2</html>")));
        let reloaded = pack_host.install_pack(&src);
        assert!(reloaded.success, "{:?}", reloaded.error);
        assert!(reloaded.updated, "same id install is an update");
        assert_eq!(reloaded.previous_version.as_deref(), Some("0.1.0"));
        let pack = reloaded.pack.as_ref().unwrap();
        assert_eq!(pack.version, "0.2.0");
        assert_eq!(
            pack.state,
            ExtensionRuntimeState::Enabled,
            "hot reload keeps the pack enabled"
        );

        // 安装副本真的换成了新目录（ui 文件在安装树里）。
        let installed_ui = Path::new(&pack.install_path).join("ui").join("index.html");
        assert!(
            installed_ui.is_file(),
            "reloaded tree must contain the new file at {}",
            installed_ui.display()
        );
        assert_eq!(fs::read_to_string(installed_ui).unwrap(), "<html>v2</html>");
    }

    #[test]
    fn should_skip_dir_matches_known_noise_only() {
        assert!(should_skip_dir("deps"));
        assert!(should_skip_dir(".venv"));
        assert!(!should_skip_dir("ui"));
        assert!(!should_skip_dir("data"));
        assert!(!should_skip_dir("sidecar"));
    }

    /// 监视注册表生命周期（单测试串行验证，避免并发操作全局注册表）：
    /// 卸载 pack 只停它自己的监视线程；关开关停全部监视线程。
    #[test]
    fn watcher_registry_uninstall_and_disable_lifecycle() {
        let demo_stop = Arc::new(AtomicBool::new(false));
        let other_stop = Arc::new(AtomicBool::new(false));
        {
            let mut map = watchers().lock().unwrap();
            map.insert(
                "demo.pack".to_string(),
                WatcherHandle {
                    stop: demo_stop.clone(),
                },
            );
            map.insert(
                "other.pack".to_string(),
                WatcherHandle {
                    stop: other_stop.clone(),
                },
            );
        }

        // 卸载 demo.pack：只停它，other.pack 的监视不受影响。
        on_pack_uninstalled("demo.pack");
        {
            let map = watchers().lock().unwrap();
            assert!(!map.contains_key("demo.pack"), "uninstalled pack watcher removed");
            assert!(map.contains_key("other.pack"), "other watchers untouched");
        }
        assert!(demo_stop.load(Ordering::Relaxed), "stopped watcher flag set");
        assert!(!other_stop.load(Ordering::Relaxed), "other watcher still running");

        // 关开关：停全部监视，注册表清空。
        stop_all_watchers();
        assert!(watchers().lock().unwrap().is_empty(), "registry cleared");
        assert!(other_stop.load(Ordering::Relaxed), "disable stops remaining watchers");
    }
}
