# SPDX-License-Identifier: MIT
"""Ditto 扩展的本地回环 HTTP 服务（stdlib http.server，零第三方依赖）。

页面在沙箱 iframe 里以 opaque origin 运行，故响应带 CORS ``*``；可选口令由
AWAM_DITTO_TOKEN 注入，校验失败一律 403。服务只监听 127.0.0.1，端口由宿主经
AWAM_DITTO_PORT 注入（冲突时顺延）。
"""
from __future__ import annotations

import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional

from .ditto_db import (
    DittoRunningError,
    clear_backups,
    read_db_path,
    status,
    sync_skills,
)

BODY_LIMIT = 1024 * 1024


def load_config(env: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    env = env if env is not None else os.environ
    g = lambda key, default="": str(env.get(key, default) or "").strip()
    return {
        "host": g("AWAM_DITTO_HOST", "127.0.0.1") or "127.0.0.1",
        "port": int(env.get("AWAM_DITTO_PORT") or "18793"),
        "token": g("AWAM_DITTO_TOKEN"),
        # 覆盖路径原样保存；真正的 Ditto 库路径延迟到需要读写库的请求里再解析。
        # 否则启动阶段注册表缺少 HKCU\Software\Ditto\DBPath3 时 read_db_path 会抛错，
        # 整个服务进程崩溃、/health 探活失败，宿主既无法自启也无法保持在线。
        "dbPathOverride": g("AWAM_DITTO_DB_PATH"),
        "log": g("AWAM_DITTO_LOG", "1") != "0",
    }


class DittoHandler(BaseHTTPRequestHandler):
    server_version = "awam-ditto/0.2"

    def _config(self) -> Dict[str, Any]:
        return self.server.config  # type: ignore[attr-defined]

    def _db_path(self) -> str:
        """按需解析 Ditto 库路径：覆盖项优先，否则读注册表；解析失败交由调用方返回 500。"""
        return read_db_path(self._config().get("dbPathOverride", ""))

    def _send(self, code: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-AFM-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        token = self._config()["token"]
        if not token:
            return True
        provided = self.headers.get("X-AFM-Token", "")
        return hmac.compare_digest(str(provided), str(token))

    def _body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        if length > BODY_LIMIT:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return data

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(204, {})

    def do_GET(self) -> None:  # noqa: N802
        if not self._authorized():
            self._send(403, {"error": "无效的 Ditto 服务口令"})
            return
        path = self.path.split("?", 1)[0]
        try:
            if path == "/health":
                self._send(200, {"ok": True})
            elif path == "/status":
                self._send(200, status(self._db_path()))
            else:
                self._send(404, {"error": "not found"})
        except Exception as exc:  # noqa: BLE001
            self._send(500, {"error": str(exc)})

    def do_POST(self) -> None:  # noqa: N802
        if not self._authorized():
            self._send(403, {"error": "无效的 Ditto 服务口令"})
            return
        path = self.path.split("?", 1)[0]
        try:
            body = self._body()
            if path == "/sync":
                skills = body.get("skills")
                if not isinstance(skills, list):
                    raise ValueError("skills 必须是数组")
                self._send(
                    200,
                    sync_skills(self._db_path(), skills),
                )
            elif path == "/backups/clear":
                names = body.get("names")
                if names is not None and not isinstance(names, list):
                    raise ValueError("names 必须是数组或省略")
                self._send(
                    200,
                    {"removed": clear_backups(self._db_path(), names)},
                )
            else:
                self._send(404, {"error": "not found"})
        except DittoRunningError as exc:
            self._send(409, {"error": str(exc), "code": "ditto-running"})
        except (ValueError, json.JSONDecodeError) as exc:
            self._send(400, {"error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            self._send(500, {"error": str(exc)})

    def log_message(self, fmt: str, *args: Any) -> None:
        if self._config().get("log"):
            super().log_message(fmt, *args)


class DittoHTTPServer(ThreadingHTTPServer):
    daemon_threads = True


def main() -> int:
    cfg = load_config()
    server = DittoHTTPServer((cfg["host"], cfg["port"]), DittoHandler)
    server.config = cfg  # type: ignore[attr-defined]
    if cfg["log"]:
        print(f"awam-ditto listening on http://{cfg['host']}:{cfg['port']}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0
