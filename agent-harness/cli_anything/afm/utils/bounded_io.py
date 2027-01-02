"""把可能卡住的探测/列举放到子进程，超时后杀掉，调用方不被阻塞。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from typing import Any

DEFAULT_TIMEOUT_SEC = 8.0
WORKER_MODULE = "cli_anything.afm.utils.io_worker"


class BoundedIoTimeout(TimeoutError):
    """探测或列举超过时限。"""


def run_bounded(op: str, payload: dict[str, Any] | None = None, timeout: float | None = None) -> Any:
    limit = DEFAULT_TIMEOUT_SEC if timeout is None else float(timeout)
    if limit <= 0:
        raise ValueError("timeout must be positive")
    request = {"op": op, **(payload or {})}
    env = os.environ.copy()
    try:
        completed = subprocess.run(
            [sys.executable, "-m", WORKER_MODULE],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            timeout=limit,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise BoundedIoTimeout(
            f"{op} timed out after {limit:.1f}s; path may be slow or unreachable"
        ) from exc
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip() or f"worker exit {completed.returncode}"
        raise RuntimeError(detail)
    try:
        envelope = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{op} worker returned invalid JSON") from exc
    if not envelope.get("ok"):
        raise RuntimeError(envelope.get("error") or f"{op} failed")
    return envelope.get("data")
