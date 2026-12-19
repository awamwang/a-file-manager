// SPDX-License-Identifier: GPL-3.0-or-later

use super::host::ExtensionHost;
use super::types::{
    AggregatedContributions, ExtensionHostStatus, InstallJobSnapshot, InstallablePack,
    InstalledPackRecord, PackInstallResult,
};
use super::usage_handbook::{read_pack_usage_handbook, PackUsageHandbookDoc, pack_usage_handbook_exists};
use std::path::Path;
use std::sync::OnceLock;
use tauri::Manager;

pub(super) fn host() -> &'static ExtensionHost {
    static HOST: OnceLock<ExtensionHost> = OnceLock::new();
    HOST.get_or_init(ExtensionHost::new)
}

#[tauri::command]
pub fn extension_host_status() -> Result<ExtensionHostStatus, String> {
    host().status()
}

/// 启动时从 APPDATA 加载本机 Feature Pack。
pub fn load_from_disk(app_data_dir: &Path) -> Result<(), String> {
    host().load_from_disk(app_data_dir)
}

/// zip 解压与目录拷贝不得占用 Tauri 同步命令线程。
#[tauri::command]
pub async fn extension_host_install_pack(
    source_path: String,
) -> Result<PackInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || host().install_pack(Path::new(&source_path)))
        .await
        .map_err(|err| format!("extension_host_install_pack worker failed: {err}"))
}

/// feed「可安装 Store」列表（含本机已装标记）。fetch 走 spawn_blocking（网络）。
#[tauri::command]
pub async fn extension_host_list_installable() -> Result<Vec<InstallablePack>, String> {
    tauri::async_runtime::spawn_blocking(|| host().list_installable_packs())
        .await
        .map_err(|err| format!("extension_host_list_installable worker failed: {err}"))?
}

/// 从 feed 下载并安装指定 pack（zip → SHA-256 校验 → 复用本地安装路径）。spawn_blocking。
#[tauri::command]
pub async fn extension_host_install_pack_from_feed(
    pack_id: String,
) -> Result<PackInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || host().install_pack_from_feed(&pack_id))
        .await
        .map_err(|err| format!("extension_host_install_pack_from_feed worker failed: {err}"))?
}

/// 全链路异步安装：登记 job 立即返回，进度/终态走 `extension-host:install-job` 事件。
/// 同 pack 重复调用幂等（返回现有 Running job）。
#[tauri::command]
pub async fn extension_host_install_pack_from_feed_async(
    app: tauri::AppHandle,
    pack_id: String,
) -> Result<InstallJobSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::install_job::enqueue_install_job(&app, &pack_id)
    })
    .await
    .map_err(|err| format!("extension_host_install_pack_from_feed_async worker failed: {err}"))?
}

/// 当前安装 job 快照（Running + 各 pack 最近一次终态），页面刷新后恢复进度用。
#[tauri::command]
pub fn extension_host_install_jobs() -> Result<Vec<InstallJobSnapshot>, String> {
    Ok(super::install_job::list_install_jobs())
}

#[tauri::command]
pub fn extension_host_list_packs() -> Result<Vec<InstalledPackRecord>, String> {
    host().list_packs()
}

/// 已安装扩展的落盘目录（建库作业等批处理共用）。
pub fn extension_host_pack_install_dir(pack_id: &str) -> Result<String, String> {
    host()
        .install_path(pack_id)
        .ok_or_else(|| format!("未安装扩展: {pack_id}"))
}

/// 探测已安装扩展目录下是否存在约定操作手册 `docs/usage.md`。
#[tauri::command]
pub fn extension_host_pack_usage_handbook_available(pack_id: String) -> Result<bool, String> {
    let install_path = host()
        .install_path(&pack_id)
        .ok_or_else(|| format!("未安装扩展: {pack_id}"))?;
    Ok(pack_usage_handbook_exists(Path::new(&install_path)))
}

/// 读取已安装扩展包内的操作手册全文（纯本机文件，不走知识服务索引）。
#[tauri::command]
pub fn extension_host_read_pack_usage_handbook(
    pack_id: String,
) -> Result<PackUsageHandbookDoc, String> {
    let install_path = host()
        .install_path(&pack_id)
        .ok_or_else(|| format!("未安装扩展: {pack_id}"))?;
    read_pack_usage_handbook(&pack_id, Path::new(&install_path))
}

/// 启用/停用 pack：host 内部会拉 feed 元清单决定 managed 切换（网络 I/O）→ 不得占用 Tauri 同步命令线程。
#[tauri::command]
pub async fn extension_host_set_pack_enabled(id: String, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || host().set_pack_enabled(&id, enabled))
        .await
        .map_err(|err| format!("extension_host_set_pack_enabled worker failed: {err}"))?
}

/// 删除 Pack 目录不得占用 Tauri 同步命令线程。
/// 卸载同时停掉该 pack 的 dev mode 监视线程——否则下次源目录变化会把刚卸载的 pack 复活。
#[tauri::command]
pub async fn extension_host_uninstall_pack(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        host().uninstall_pack(&id)?;
        super::dev_link::on_pack_uninstalled(&id);
        Ok(())
    })
    .await
    .map_err(|err| format!("extension_host_uninstall_pack worker failed: {err}"))?
}

#[tauri::command]
pub fn extension_host_list_contributions() -> Result<AggregatedContributions, String> {
    host().list_contributions()
}

/// 设置某扩展的「按需加载」开关（默认 false = 随应用启动预热；true = 不自动拉起，按需事件唤醒）。
#[tauri::command]
pub fn extension_host_set_pack_lazy(id: String, lazy: bool) -> Result<(), String> {
    host().set_pack_lazy_activation(&id, lazy)
}

/// 该 pack 当前是否允许自动拉起服务（按需加载且本会话未激活 → false）。
/// 非 Tauri 命令：启动恢复 / 后台守护 / 安装 job / dev 重载共用同一判据。
pub fn pack_auto_start_allowed(pack_id: &str) -> bool {
    host().pack_auto_start_allowed(pack_id)
}

/// 显式需求（ensure / 升级）唤醒按需加载 pack：不关心事件匹配，一律命中。
pub fn activate_pack_on_demand(pack_id: &str) -> bool {
    host()
        .try_activate_pack(pack_id, "onDemand")
        .unwrap_or(false)
}

/// 惰性 pack 首次被事件唤醒后拉起其托管服务（失败不撤销激活；服务状态由托管层/页面展示）。
fn ensure_after_activation(app: &tauri::AppHandle, pack_id: &str) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    if let Err(err) = crate::managed_dependency::commands::ensure_record_full(app, &dir, pack_id) {
        eprintln!("activate pack '{pack_id}' ensure failed: {err}");
    }
}

/// 按需加载激活入口：`event` 形如 `onView:<webviewId>` / `onCommand:<hookEvent>` / `onDemand`。
/// 命中清单 `activationEvents` 时把惰性 pack 标记为本会话已激活并拉起托管服务；
/// 非惰性或未命中返回 `Ok(false)`（不做事，也不报错）。
#[tauri::command]
pub async fn extension_host_activate_pack(
    app: tauri::AppHandle,
    pack_id: String,
    event: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let newly = host().try_activate_pack(&pack_id, &event)?;
        if newly {
            ensure_after_activation(&app, &pack_id);
        }
        Ok(newly)
    })
    .await
    .map_err(|err| format!("extension_host_activate_pack worker failed: {err}"))?
}

/// 读取 pack 内的 Webview HTML 原文（宿主注入 CSP + `<base>` 后经 `srcdoc` 装载）。
/// 只接受 pack 根内的相对入口路径；绝对路径 / `..` 一律拒绝。
#[tauri::command]
pub fn extension_host_read_webview_html(pack_id: String, entry: String) -> Result<String, String> {
    let install_path = host()
        .install_path(&pack_id)
        .ok_or_else(|| format!("未安装扩展: {pack_id}"))?;
    super::webview_doc::read_webview_html(Path::new(&install_path), &entry)
}

/// 供托管命令层取某 Pack 清单声明的 `config[]`（managed spawn 前据此注入子进程 env）。
/// 非 Tauri 命令，仅 crate 内调用。
pub fn pack_config_contributions(id: &str) -> Vec<super::types::ConfigContribution> {
    host().pack_config_contributions(id)
}

/// 触发某扩展声明的钩子：临时拉起插件进程 → activate → invokeHook → deactivate。
/// 第一期每次调用一个短生命周期会话（不做常驻会话缓存）。
/// 按需加载：钩子事件同时作为 `onCommand:<event>` 激活需求（惰性 pack 首次触发时先唤醒）。
#[tauri::command]
pub async fn extension_host_invoke_hook(
    app: tauri::AppHandle,
    pack_id: String,
    event: String,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let activation_event = format!("onCommand:{event}");
        if let Ok(newly) = host().try_activate_pack(&pack_id, &activation_event) {
            if newly {
                ensure_after_activation(&app, &pack_id);
            }
        }
        invoke_hook_inner(
            host(),
            &pack_id,
            &event,
            payload.unwrap_or(serde_json::Value::Null),
        )
    })
    .await
    .map_err(|err| format!("extension_host_invoke_hook worker failed: {err}"))?
}

/// 命令层薄适配：真实分发在 `hook_dispatch`。
pub(crate) fn invoke_hook_inner(
    host: &ExtensionHost,
    pack_id: &str,
    event: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    super::hook_dispatch::dispatch(host, pack_id, event, payload)
}
