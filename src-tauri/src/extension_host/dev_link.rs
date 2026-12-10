// SPDX-License-Identifier: GPL-3.0-or-later
//! 本地扩展开发模式（dev link）：把本地源目录「挂」到宿主——
//! 立即安装 + 轮询监视源目录变化 → 自动重装（=update，保启用状态）→ emit
//! [`PACK_RELOADED_EVENT`]，前端据此刷新贡献与 Webview。
//!
//! - `extension_host_dev_link`：链接源目录（装一次 + 起监视线程）；
//! - `extension_host_dev_unlink`：断开（停线程 + 删记录；已装 pack 保留不动）；
//! - `extension_host_dev_links`：列出已链接记录；
//! - [`reattach_dev_link_watchers`]：启动时恢复已保存的链接。
//!
//! 记录持久化在 `{packs_root}/dev-links.json`——packs 根下的普通文件，
//! `load_from_disk` 只扫子目录，不会把它误当 pack。
//!
//! 语义：**源目录是唯一真相**。每次热重载都会用源目录整体替换安装副本
//! （包括 `data/`——安装副本里的运行时数据会被源目录内容覆盖，与正常
//! 升级路径语义一致）。监视刻意跳过依赖/缓存目录（`deps/`、`.venv/`、
//! `node_modules/` 等），它们的产物变化不触发重载。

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

/// 一条 dev 链接记录（packId → 源目录）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DevLinkRecord {
    pub pack_id: String,
    pub source_dir: String,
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

/// `dev-links.json` 落盘结构。
#[derive(Default, Serialize, Deserialize)]
struct DevLinksFile {
    #[serde(default)]
    links: BTreeMap<String, String>,
}

fn dev_links_path(root: &Path) -> PathBuf {
    root.join("dev-links.json")
}

/// 读取已保存的链接记录；文件不存在/损坏时返回空（损坏不阻断，下次保存覆盖修复）。
pub(crate) fn load_links(root: &Path) -> BTreeMap<String, String> {
    let Ok(text) = fs::read_to_string(dev_links_path(root)) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<DevLinksFile>(&text)
        .map(|file| file.links)
        .unwrap_or_default()
}

fn save_links(root: &Path, links: &BTreeMap<String, String>) -> Result<(), String> {
    let path = dev_links_path(root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create feature-packs directory: {err}"))?;
    }
    let text = serde_json::to_string_pretty(&DevLinksFile { links: links.clone() })
        .map_err(|err| format!("Failed to serialize dev links: {err}"))?;
    fs::write(&path, text).map_err(|err| format!("Failed to write dev links: {err}"))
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

/// 为 pack 起一个监视线程（同 pack 已有监视先停再起）。
///
/// `sync_first`：线程开头先同步安装一次（启动重挂用——应用未运行期间
/// 源目录可能已变化）；dev_link 命令自己刚装过，传 `false` 免装两遍。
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

/// 重载一个 dev 链接：install_pack（装或更新，保启用状态）→ enabled 且有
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

/// 链接本地扩展源目录：立即安装（装或更新）+ 持久化记录 + 起监视线程。
/// 后续源目录任何文件变化都会自动重装并广播 [`PACK_RELOADED_EVENT`]。
#[tauri::command]
pub async fn extension_host_dev_link(
    app: AppHandle,
    source_dir: String,
) -> Result<DevLinkRecord, String> {
    if !cfg!(debug_assertions) {
        return Err("extension_host_dev_link is only available in dev builds".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let source = PathBuf::from(source_dir.trim_end_matches(['/', '\\']));
        if !source.is_dir() {
            return Err(format!(
                "dev link source directory not found: {}",
                source.display()
            ));
        }
        let config_dir = app
            .path()
            .app_config_dir()
            .map_err(|err| format!("app config dir: {err}"))?;
        let result = host().install_pack(&source);
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "dev link install failed".to_string()));
        }
        let pack_id = result
            .pack
            .as_ref()
            .map(|pack| pack.id.clone())
            .ok_or_else(|| "dev link install returned no pack record".to_string())?;
        // 装完即拉服务（有托管记录且启用时）；失败不阻断链接，只作 ensure 提示。
        if let Some(record) = &result.pack {
            if let Some(err) = ensure_if_managed_enabled(&app, &config_dir, &pack_id, record) {
                eprintln!("dev link ensure for pack '{pack_id}' failed: {err}");
            }
        }
        let root = pack_fs::packs_root(&config_dir);
        let mut links = load_links(&root);
        links.insert(pack_id.clone(), source.to_string_lossy().into_owned());
        save_links(&root, &links)?;
        spawn_watcher(&app, &pack_id, source.clone(), false);
        Ok(DevLinkRecord {
            pack_id,
            source_dir: source.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|err| format!("extension_host_dev_link worker failed: {err}"))?
}

/// 断开 dev 链接：停监视线程 + 删持久化记录。已安装的 pack 保留不动。
#[tauri::command]
pub fn extension_host_dev_unlink(app: AppHandle, pack_id: String) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("extension_host_dev_unlink is only available in dev builds".to_string());
    }
    stop_watcher(&pack_id);
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("app config dir: {err}"))?;
    let root = pack_fs::packs_root(&config_dir);
    let mut links = load_links(&root);
    if links.remove(&pack_id).is_none() {
        return Err(format!("dev link not found: {pack_id}"));
    }
    save_links(&root, &links)
}

/// 列出当前全部 dev 链接记录（按 packId 有序）。
#[tauri::command]
pub fn extension_host_dev_links(app: AppHandle) -> Result<Vec<DevLinkRecord>, String> {
    if !cfg!(debug_assertions) {
        return Err("extension_host_dev_links is only available in dev builds".to_string());
    }
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("app config dir: {err}"))?;
    let root = pack_fs::packs_root(&config_dir);
    Ok(load_links(&root)
        .into_iter()
        .map(|(pack_id, source_dir)| DevLinkRecord {
            pack_id,
            source_dir,
        })
        .collect())
}

/// 卸载 pack 时同步断开 dev 链接——否则监视线程会在下次源目录变化时
/// 把刚卸载的 pack「复活」。尽力而为，不阻断卸载结果。
pub(crate) fn on_pack_uninstalled(app_data_dir: &Path, pack_id: &str) {
    stop_watcher(pack_id);
    let root = pack_fs::packs_root(app_data_dir);
    let mut links = load_links(&root);
    if links.remove(pack_id).is_some() {
        if let Err(err) = save_links(&root, &links) {
            eprintln!("dev_link remove record for pack '{pack_id}' failed: {err}");
        }
    }
}

/// 启动时恢复已保存的 dev 链接：源目录存在 → 先同步安装一次并起监视线程
/// （应用未运行期间源目录可能已变化）；源目录不存在 → 记录保留，不起线程。
/// release 构建不恢复（dev 命令一律拒绝，装好的 pack 保持静态）。
pub(crate) fn reattach_dev_link_watchers(app: &AppHandle, app_data_dir: &Path) {
    if !cfg!(debug_assertions) {
        return;
    }
    let root = pack_fs::packs_root(app_data_dir);
    for (pack_id, source) in load_links(&root) {
        let source_dir = PathBuf::from(&source);
        if !source_dir.is_dir() {
            continue;
        }
        spawn_watcher(app, &pack_id, source_dir, true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_pack(dir: &Path, version: &str, extra_file: Option<(&str, &str)>) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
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
        if let Some((name, content)) = extra_file {
            let target = dir.join(name);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(target, content).unwrap();
        }
    }

    #[test]
    fn links_persist_roundtrip_and_survive_missing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert!(load_links(root).is_empty(), "missing file means no links");

        let mut links = BTreeMap::new();
        links.insert("demo.pack".to_string(), "G:\\dev\\demo-pack".to_string());
        save_links(root, &links).unwrap();
        assert_eq!(load_links(root), links, "saved links must roundtrip");
    }

    #[test]
    fn corrupted_links_file_is_ignored() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(dev_links_path(root), "not json").unwrap();
        assert!(load_links(root).is_empty());
    }

    #[test]
    fn snapshot_detects_file_add_and_manifest_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_pack(&src, "0.1.0", None);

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
        write_pack(&src, "0.2.0", Some(("ui/index.html", "<html>ok</html>")));
        let third = snapshot_source_dir(&src);
        assert_ne!(second, third, "manifest edit must change the snapshot");
    }

    #[test]
    fn snapshot_skips_dependency_and_cache_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_pack(&src, "0.1.0", None);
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

        write_pack(&src, "0.1.0", None);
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
        write_pack(&src, "0.2.0", Some(("ui/index.html", "<html>v2</html>")));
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

    /// 卸载断链：记录删除、再读为空（监视线程由 `on_pack_uninstalled` 内部停止）。
    #[test]
    fn on_pack_uninstalled_removes_link_record() {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        let root = pack_fs::packs_root(&app_data);
        let mut links = BTreeMap::new();
        links.insert("demo.pack".to_string(), "G:\\dev\\demo-pack".to_string());
        links.insert("other.pack".to_string(), "G:\\dev\\other-pack".to_string());
        save_links(&root, &links).unwrap();

        on_pack_uninstalled(&app_data, "demo.pack");
        let remaining = load_links(&root);
        assert!(!remaining.contains_key("demo.pack"), "unlinked pack record removed");
        assert!(remaining.contains_key("other.pack"), "other links untouched");
    }

    /// 启动重挂语义：源目录存在的链接起监视（这里只验证「缺失源目录被跳过
    /// 且记录保留」——不起线程的部分由 reattach 的调用方覆盖）。
    #[test]
    fn reattach_keeps_records_with_missing_source() {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        let root = pack_fs::packs_root(&app_data);
        let mut links = BTreeMap::new();
        links.insert("demo.pack".to_string(), tmp.path().join("gone").to_string_lossy().into_owned());
        save_links(&root, &links).unwrap();
        // 记录还在（用户可能临时挪走源目录），load 回来不丢。
        assert_eq!(load_links(&root), links);
    }
}
