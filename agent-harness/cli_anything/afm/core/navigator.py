"""浏览：有界列举、探测与打开路径。"""

from __future__ import annotations

from typing import Any

from cli_anything.afm.core.paths import home_dir, to_native_fs_path
from cli_anything.afm.core.session import Session
from cli_anything.afm.utils.afm_backend import launch_afm
from cli_anything.afm.utils.bounded_io import run_bounded


def list_path(path: str, show_hidden: bool = False, timeout: float | None = None) -> dict[str, Any]:
    return run_bounded("list", {"path": path, "show_hidden": show_hidden}, timeout=timeout)


def stat_path(path: str, timeout: float | None = None) -> dict[str, Any]:
    return run_bounded("stat", {"path": path}, timeout=timeout)


def probe_path(path: str, timeout: float | None = None) -> dict[str, Any]:
    return run_bounded("probe", {"path": path}, timeout=timeout)


def list_drives(timeout: float | None = None) -> list[dict[str, Any]]:
    return run_bounded("drives", {}, timeout=timeout)


def default_browse_path() -> str:
    return to_native_fs_path(home_dir())


def open_path(session: Session, path: str, launch: bool = False, timeout: float | None = None) -> dict[str, Any]:
    probed = probe_path(path, timeout=timeout)
    if not probed.get("exists"):
        raise FileNotFoundError(f"Path does not exist: {path}")
    session.cwd = probed["path"]
    listing = None
    if probed.get("isDir"):
        listing = list_path(path, timeout=timeout)
    launched = launch_afm(path) if launch else {"launched": False, "reason": "launch not requested"}
    return {"opened": probed, "listing": listing, "launch": launched}
