// SPDX-License-Identifier: GPL-3.0-or-later
//! Extension Host v2 的插件进程会话（ADR 0037）。
//!
//! 第一期为「请求-响应」模型：宿主经 stdin 发 `activate` / `invokeHook` /
//! `deactivate`，插件在 stdout 上回 JSON-RPC 响应。插件暂不能主动回调宿主
//! （`afm` API 代理留后续）。这足以支撑「按钮点击 → 调插件钩子」。
//!
//! 协议按行分隔（NDJSON），不依赖端口，天然适配共享 Python 运行时。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Stdio};

pub const RPC_VERSION: &str = "2.0";

/// 宿主 → 插件请求。
#[derive(Debug, Serialize)]
pub struct RpcRequest<'a> {
    pub jsonrpc: &'static str,
    pub id: u64,
    pub method: &'a str,
    pub params: Value,
}

/// 插件 → 宿主响应（同一通道）。
#[derive(Debug, Deserialize)]
pub struct RpcResponse {
    #[serde(default)]
    pub id: Option<u64>,
    #[serde(default)]
    pub result: Option<Value>,
    #[serde(default)]
    pub error: Option<RpcError>,
}

/// JSON-RPC 错误体。
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

/// 一个已拉起的插件进程会话。
pub struct PluginSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl PluginSession {
    /// 用指定解释器拉起插件入口（`entry` 为 `.py` 路径），工作目录设为 pack 根。
    #[allow(dead_code)] // 仅测试使用
    pub fn spawn(interpreter: &str, entry: &Path, cwd: &Path) -> Result<Self, String> {
        Self::spawn_with_env(interpreter, entry, cwd, &[])
    }

    /// 同上，额外注入子进程环境（随包依赖的 `PYTHONPATH` 走这里）。
    pub fn spawn_with_env(
        interpreter: &str,
        entry: &Path,
        cwd: &Path,
        envs: &[(String, String)],
    ) -> Result<Self, String> {
        if interpreter.trim().is_empty() {
            return Err("plugin interpreter is empty".to_string());
        }
        let mut cmd = crate::win_process::command(interpreter);
        cmd.arg(entry)
            .current_dir(cwd)
            .envs(envs.iter().map(|(key, value)| (key, value)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd
            .spawn()
            .map_err(|err| format!("spawn plugin '{}': {err}", entry.display()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "plugin stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "plugin stdout unavailable".to_string())?;
        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
        })
    }

    /// 发送一个请求并等待同 id 的响应。
    pub fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let req = RpcRequest {
            jsonrpc: RPC_VERSION,
            id,
            method,
            params,
        };
        let line = serde_json::to_string(&req)
            .map_err(|err| format!("serialize plugin request: {err}"))?;
        writeln!(self.stdin, "{line}")
            .map_err(|err| format!("write plugin stdin: {err}"))?;
        self.stdin
            .flush()
            .map_err(|err| format!("flush plugin stdin: {err}"))?;
        self.read_response(id)
    }

    fn read_response(&mut self, expect_id: u64) -> Result<Value, String> {
        let mut buf = String::new();
        loop {
            buf.clear();
            let read = self
                .stdout
                .read_line(&mut buf)
                .map_err(|err| format!("read plugin stdout: {err}"))?;
            if read == 0 {
                return Err("plugin closed stdout before responding".to_string());
            }
            let trimmed = buf.trim();
            if trimmed.is_empty() {
                continue;
            }
            let resp: RpcResponse = serde_json::from_str(trimmed)
                .map_err(|err| format!("invalid plugin response '{trimmed}': {err}"))?;
            // 跳过非当前请求的通知/迟到响应。
            if resp.id != Some(expect_id) {
                continue;
            }
            if let Some(err) = resp.error {
                return Err(format!("plugin error {}: {}", err.code, err.message));
            }
            return Ok(resp.result.unwrap_or(Value::Null));
        }
    }

    /// 激活插件；返回插件自报的钩子清单等。
    pub fn activate(&mut self, extension_id: &str, data_dir: &str) -> Result<Value, String> {
        self.request(
            "activate",
            serde_json::json!({ "extensionId": extension_id, "dataDir": data_dir }),
        )
    }

    /// 触发插件声明的钩子处理函数。
    pub fn invoke_hook(&mut self, event: &str, payload: Value) -> Result<Value, String> {
        self.request(
            "invokeHook",
            serde_json::json!({ "event": event, "payload": payload }),
        )
    }

    /// 优雅关闭：先请求 deactivate，再确保进程退出。
    pub fn deactivate(mut self) {
        let _ = self.request("deactivate", Value::Null);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for PluginSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_request_serializes_ndjson() {
        let req = RpcRequest {
            jsonrpc: RPC_VERSION,
            id: 7,
            method: "activate",
            params: serde_json::json!({ "extensionId": "x" }),
        };
        let line = serde_json::to_string(&req).unwrap();
        assert!(line.contains("\"jsonrpc\":\"2.0\""));
        assert!(line.contains("\"id\":7"));
        assert!(line.contains("\"method\":\"activate\""));
        assert!(!line.contains('\n'));
    }

    #[test]
    fn rpc_response_parses_error() {
        let raw = r#"{"jsonrpc":"2.0","id":3,"error":{"code":-32601,"message":"nope"}}"#;
        let resp: RpcResponse = serde_json::from_str(raw).unwrap();
        assert_eq!(resp.id, Some(3));
        assert!(resp.result.is_none());
        assert_eq!(resp.error.unwrap().code, -32601);
    }

    const SCRIPT: &str = r#"
import sys, json

def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        mid = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}
        if method == "activate":
            result = {"hooks": ["onStartup", "hello"]}
        elif method == "invokeHook":
            result = {"event": params.get("event"), "echo": params.get("payload")}
        elif method == "deactivate":
            result = None
        else:
            print(json.dumps({"jsonrpc": "2.0", "id": mid,
                              "error": {"code": -32601, "message": "unknown method"}}), flush=True)
            continue
        print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": result}), flush=True)
        if method == "deactivate":
            break

main()
"#;

    fn python_if_available() -> Option<String> {
        for candidate in ["python", "python3"] {
            let ok = crate::win_process::command(candidate)
                .arg("--version")
                .output()
                .map(|out| out.status.success())
                .unwrap_or(false);
            if ok {
                return Some(candidate.to_string());
            }
        }
        None
    }

    #[test]
    fn plugin_session_round_trip_with_python() {
        // 无 Python 的环境中跳过（不制造 flaky test，见 ADR 0025）。
        let Some(python) = python_if_available() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let script = tmp.path().join("plugin.py");
        std::fs::write(&script, SCRIPT).unwrap();

        let mut session = PluginSession::spawn(&python, &script, tmp.path()).unwrap();
        let activated = session
            .activate("awam.demo", tmp.path().to_str().unwrap())
            .unwrap();
        assert_eq!(activated["hooks"].as_array().unwrap().len(), 2);

        let echoed = session
            .invoke_hook("hello", serde_json::json!({ "x": 1 }))
            .unwrap();
        assert_eq!(echoed["event"], "hello");
        assert_eq!(echoed["echo"]["x"], 1);

        session.deactivate();
    }
}
