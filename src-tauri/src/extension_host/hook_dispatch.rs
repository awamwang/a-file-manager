// SPDX-License-Identifier: GPL-3.0-or-later
//! 钩子分发：清单事件白名单 + 档位校验 + 脚本会话执行。
//! 调用方只经 `dispatch`；进程策略与允许事件留在本 module 的 implementation 内。

use super::host::ExtensionHost;
use super::types_v2::ExtensionKind;
use serde_json::Value;
use std::path::Path;

/// 事件是否在清单 `contributes.hooks[].event` 中声明。
pub fn event_is_declared(declared_events: &[String], event: &str) -> bool {
    declared_events.iter().any(|e| e == event)
}

/// 触发已启用扩展声明的钩子。
///
/// interface：`(host, pack_id, event, payload) → JSON`。
/// implementation：白名单、档位拒绝、venv/解释器选择、短生命周期 PluginSession。
pub fn dispatch(
    host: &ExtensionHost,
    pack_id: &str,
    event: &str,
    payload: Value,
) -> Result<Value, String> {
    let install_path = host
        .install_path(pack_id)
        .ok_or_else(|| format!("unknown extension: {pack_id}"))?;
    let meta = host
        .pack_runtime_meta(pack_id)
        .ok_or_else(|| format!("no runtime metadata for extension: {pack_id}"))?;
    if meta.kind == ExtensionKind::UiOnly {
        return Err(format!(
            "extension '{pack_id}' is ui-only and has no executable code"
        ));
    }
    // service 扩展的 main 是常驻 HTTP 服务：按 stdio RPC 拉起会读不到任何一行而卡死，
    // 因此第一期只支持 script 扩展的钩子（service 钩子待接入其自身 HTTP 接口）。
    if meta.kind == ExtensionKind::Service {
        return Err(format!(
            "extension '{pack_id}' is a service extension: hooks are only wired for script \
             extensions in this release"
        ));
    }

    let declared = host.pack_hook_events(pack_id).unwrap_or_default();
    if !event_is_declared(&declared, event) {
        return Err(format!(
            "extension '{pack_id}' does not declare hook event '{event}'"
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
    // 依赖落在扩展自己的 venv 里（与 sidecar 共用同一份，见 `deps`）：先按包准备
    // 依赖与解释器（ADR 0044），建过 venv 就用它，否则用 ABI/engines 匹配后的平台解释器。
    super::deps::ensure_pack_venv(root).map_err(|err| {
        format!("extension '{pack_id}' dependencies unavailable: {err}")
    })?;
    let venv_python = super::deps::pack_venv_python(root);
    let python = if venv_python.is_file() {
        venv_python.to_string_lossy().into_owned()
    } else {
        super::deps::resolve_pack_python(root).map_err(|err| {
            format!(
                "extension '{pack_id}' Python unavailable (engines.python={}): {err}",
                meta.engines.python.as_deref().unwrap_or("*")
            )
        })?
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
    use crate::extension_host::host::ExtensionHost;

    #[test]
    fn event_is_declared_matches_exact_event_name() {
        let declared = vec!["hello".to_string(), "onStartup".to_string()];
        assert!(event_is_declared(&declared, "hello"));
        assert!(event_is_declared(&declared, "onStartup"));
        assert!(!event_is_declared(&declared, "goodbye"));
        assert!(!event_is_declared(&[], "hello"));
    }

    #[test]
    fn dispatch_rejects_undeclared_hook_event() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("pack-src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("main.py"), "print('noop')\n").unwrap();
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
        assert!(host.install_pack(&src).success);
        host.set_pack_enabled("awam.hookdemo", true).unwrap();

        let err = dispatch(
            &host,
            "awam.hookdemo",
            "not-declared",
            serde_json::Value::Null,
        )
        .unwrap_err();
        assert!(
            err.contains("does not declare hook event"),
            "expected allowlist rejection, got: {err}"
        );
    }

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
    fn dispatch_runs_script_hook_when_declared() {
        if super::super::engines::probe_python_version(crate::platform::python_command()).is_none()
        {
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

        let out = dispatch(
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
    fn dispatch_rejects_service_extension() {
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

        let err = dispatch(&host, "awam.svc", "hello", serde_json::Value::Null).unwrap_err();
        assert!(err.contains("service extension"), "{err}");
    }

    #[test]
    fn dispatch_rejects_ui_only_extension() {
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

        let err = dispatch(&host, "awam.ui", "x", serde_json::Value::Null).unwrap_err();
        assert!(err.contains("ui-only"), "{err}");
    }
}
