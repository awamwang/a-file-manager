# SPDX-License-Identifier: MIT
"""Ditto 扩展回环服务的离线端到端（真 HTTP、临时库，不联网）。"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from awam_ditto import ditto_db, service  # noqa: E402
from test_ditto_db import SCHEMA  # noqa: E402


class DittoServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dbpath = str(Path(self.tmp.name) / "Ditto.db")
        con = sqlite3.connect(self.dbpath)
        con.executescript(SCHEMA)
        con.close()

        self.original_running = ditto_db.ditto_running
        ditto_db.ditto_running = lambda: False  # type: ignore[assignment]
        self.addCleanup(self._restore_running)

        os.environ["AWAM_DITTO_DB_PATH"] = self.dbpath
        os.environ["AWAM_DITTO_PORT"] = "0"
        os.environ["AWAM_DITTO_LOG"] = "0"
        cfg = service.load_config()
        self.server = service.DittoHTTPServer((cfg["host"], cfg["port"]), service.DittoHandler)
        self.server.config = cfg  # type: ignore[attr-defined]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)
        self.base = f"http://{cfg['host']}:{self.server.server_address[1]}"

    def _restore_running(self) -> None:
        ditto_db.ditto_running = self.original_running  # type: ignore[assignment]

    def _stop_server(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def _call(self, path: str, payload: dict | None = None, token: str | None = None) -> tuple[int, dict]:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["X-AFM-Token"] = token
        request = urllib.request.Request(
            self.base + path,
            data=data,
            headers=headers,
            method="POST" if data is not None else "GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_status_sync_and_idempotent_update(self) -> None:
        self.assertEqual(self._call("/health")[0], 200)
        self.assertEqual(self._call("/status")[1]["managedCount"], 0)

        skills = [
            {"name": "Alpha", "path": r"C:\skills\alpha"},
            {"name": "Beta", "path": r"C:\skills\beta"},
        ]
        code, result = self._call("/sync", {"skills": skills})
        self.assertEqual(code, 200)
        self.assertEqual((result["added"], result["updated"]), (2, 0))
        self.assertEqual(self._call("/status")[1]["managedCount"], 2)

        code, result = self._call("/sync", {"skills": skills})
        self.assertEqual(code, 200)
        self.assertEqual((result["added"], result["updated"], result["backup"]), (0, 0, None))

    def test_token_is_enforced_when_configured(self) -> None:
        self.server.config["token"] = "secret"  # type: ignore[attr-defined]
        self.assertEqual(self._call("/status")[0], 403)
        self.assertEqual(self._call("/status", token="secret")[0], 200)


if __name__ == "__main__":
    unittest.main()
