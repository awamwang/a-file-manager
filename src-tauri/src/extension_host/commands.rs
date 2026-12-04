// SPDX-License-Identifier: GPL-3.0-or-later

use super::host::ExtensionHost;
use super::types::{
    AggregatedContributions, ExtensionHostStatus, InstallablePack, InstalledPackRecord,
    PackInstallResult,
};
use std::path::Path;
use std::sync::OnceLock;

fn host() -> &'static ExtensionHost {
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

#[tauri::command]
pub fn extension_host_list_packs() -> Result<Vec<InstalledPackRecord>, String> {
    host().list_packs()
}

/// 启用/停用 pack：host 内部会拉 feed 元清单决定 managed 切换（网络 I/O）→ 不得占用 Tauri 同步命令线程。
#[tauri::command]
pub async fn extension_host_set_pack_enabled(id: String, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || host().set_pack_enabled(&id, enabled))
        .await
        .map_err(|err| format!("extension_host_set_pack_enabled worker failed: {err}"))?
}

/// 删除 Pack 目录不得占用 Tauri 同步命令线程。
#[tauri::command]
pub async fn extension_host_uninstall_pack(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || host().uninstall_pack(&id))
        .await
        .map_err(|err| format!("extension_host_uninstall_pack worker failed: {err}"))?
}

#[tauri::command]
pub fn extension_host_list_contributions() -> Result<AggregatedContributions, String> {
    host().list_contributions()
}

/// 供托管命令层取某 Pack 清单声明的 `config[]`（managed spawn 前据此注入子进程 env）。
/// 非 Tauri 命令，仅 crate 内调用。
pub fn pack_config_contributions(id: &str) -> Vec<super::types::ConfigContribution> {
    host().pack_config_contributions(id)
}

/// 触发某扩展声明的钩子：临时拉起插件进程 → activate → invokeHook → deactivate。
/// 第一期每次调用一个短生命周期会话（不做常驻会话缓存）。
#[tauri::command]
pub async fn extension_host_invoke_hook(
    pack_id: String,
    event: String,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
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

/// 命令与测试共用的钩子调用实现。
pub(crate) fn invoke_hook_inner(
    host: &ExtensionHost,
    pack_id: &str,
    event: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let install_path = host
        .install_path(pack_id)
        .ok_or_else(|| format!("unknown extension: {pack_id}"))?;
    let meta = host
        .pack_runtime_meta(pack_id)
        .ok_or_else(|| format!("no runtime metadata for extension: {pack_id}"))?;
    if meta.kind == super::types_v2::ExtensionKind::UiOnly {
        return Err(format!(
            "extension '{pack_id}' is ui-only and has no executable code"
        ));
    }
    // service 扩展的 main 是常驻 HTTP 服务：按 stdio RPC 拉起会读不到任何一行而卡死，
    // 因此第一期只支持 script 扩展的钩子（service 钩子待接入其自身 HTTP 接口）。
    if meta.kind == super::types_v2::ExtensionKind::Service {
        return Err(format!(
            "extension '{pack_id}' is a service extension: hooks are only wired for script \
             extensions in this release"
        ));
    }
    let main = meta
        .main
        .ok_or_else(|| format!("extension '{pack_id}' declares no main entry"))?;
    let root = Path::new(&install_path);
    let entry = root.join(&main);
    if !entry.is_file() {
        return Err(format!("extension entry not found: {}", entry.display()));
    }
    // 依赖落在扩展自己的 venv 里（与 sidecar 共用同一份，见 `deps`）：建过就用它，
    // 没建过才退回按 `engines` 校验过的平台解释器。
    let venv_python = super::deps::pack_venv_python(root);
    let python = if venv_python.is_file() {
        venv_python.to_string_lossy().into_owned()
    } else {
        super::engines::resolve_python(&meta.engines)?
    };
    // 随包依赖（`<pack>/deps`）靠 PYTHONPATH 可见；venv 档不需要（site-packages 已在 venv 里）。
    let envs: Vec<(String, String)> = if venv_python.is_file() {
        Vec::new()
    } else {
        super::deps::pack_pythonpath(root)
            .map(|deps| {
                vec![(
                    "PYTHONPATH".to_string(),
                    deps.to_string_lossy().into_owned(),
                )]
            })
            .unwrap_or_default()
    };
    let mut session = super::runtime::PluginSession::spawn_with_env(&python, &entry, root, &envs)?;
    session.activate(pack_id, &install_path)?;
    let result = session.invoke_hook(event, payload);
    session.deactivate();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = r#"
import sys, json

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    mid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}
    if method == "activate":
        result = {"hooks": ["hello"]}
    elif method == "invokeHook":
        result = {"event": params.get("event"), "echo": params.get("payload")}
    elif method == "deactivate":
        result = None
    else:
        print(json.dumps({"jsonrpc": "2.0", "id": mid,
                          "error": {"code": -32601, "message": "unknown"}}), flush=True)
        continue
    print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": result}), flush=True)
    if method == "deactivate":
        break
"#;

    #[test]
    fn invoke_hook_runs_plugin_and_returns_result() {
        // 无 Python 的环境跳过（不制造 flaky test）。
        if super::super::engines::probe_python_version(crate::platform::python_command()).is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("pack-src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("main.py"), SCRIPT).unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{
                "id":"awam.hookdemo","name":"Hook Demo","version":"0.1.0",
                "apiVersion":"afm-extension.1","extensionKind":"script",
                "engines":{"afm":"afm-extension.1"},
                "main":"main.py",
                "contributions":{"hooks":[{"event":"hello","handler":"hello"}]}
            }"#,
        )
        .unwrap();

        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        let installed = host.install_pack(&src);
        assert!(installed.success, "{:?}", installed.error);
        host.set_pack_enabled("awam.hookdemo", true).unwrap();

        let out = invoke_hook_inner(
            &host,
            "awam.hookdemo",
            "hello",
            serde_json::json!({ "n": 2 }),
        )
        .unwrap();
        assert_eq!(out["event"], "hello");
        assert_eq!(out["echo"]["n"], 2);
    }

    #[test]
    fn invoke_hook_rejects_service_extension() {
        // service 扩展的 main 是常驻服务；按 stdio RPC 拉起会阻塞在读取上，必须先拒绝。
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("pack-src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("server.py"), "print('service')\n").unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{
                "id":"awam.svc","name":"Svc","version":"0.1.0",
                "apiVersion":"afm-extension.1","extensionKind":"service",
                "engines":{"afm":"afm-extension.1"},
                "main":"server.py",
                "contributions":{"hooks":[{"event":"hello","handler":"hello"}]}
            }"#,
        )
        .unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("awam.svc", true).unwrap();

        let err = invoke_hook_inner(&host, "awam.svc", "hello", serde_json::Value::Null)
            .unwrap_err();
        assert!(err.contains("service extension"), "{err}");
    }

    #[test]
    fn invoke_hook_rejects_ui_only_extension() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("pack-src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{
                "id":"awam.ui","name":"UI Only","version":"0.1.0",
                "apiVersion":"afm-extension.1","extensionKind":"uiOnly",
                "contributions":{}
            }"#,
        )
        .unwrap();
        let app = tmp.path().join("appdata");
        let host = ExtensionHost::new();
        host.load_from_disk(&app).unwrap();
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("awam.ui", true).unwrap();

        let err = invoke_hook_inner(&host, "awam.ui", "x", serde_json::Value::Null).unwrap_err();
        assert!(err.contains("ui-only"), "{err}");
    }
}
