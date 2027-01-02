"""定位并按需拉起真实 AFM 桌面进程；列举与状态读写走原生配置与文件系统。"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from typing import Any

from cli_anything.afm.core.paths import home_dir

AFM_IDENTIFIER = "com.a-file-manager.app"
BINARY_NAMES = (
    "a-file-manager",
    "a-file-manager.exe",
    "A File Manager",
    "A File Manager.exe",
)


def default_config_dir() -> str:
    override = os.environ.get("AFM_CONFIG_DIR", "").strip()
    if override:
        return os.path.abspath(override)
    if sys.platform == "win32":
        root = os.environ.get("APPDATA") or os.path.join(home_dir(), "AppData", "Roaming")
        return os.path.join(root, AFM_IDENTIFIER)
    if sys.platform == "darwin":
        return os.path.join(home_dir(), "Library", "Application Support", AFM_IDENTIFIER)
    xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home_dir(), ".config")
    return os.path.join(xdg, AFM_IDENTIFIER)


def find_afm_binary() -> str | None:
    override = os.environ.get("AFM_BIN", "").strip()
    if override and os.path.isfile(override):
        return override
    for name in BINARY_NAMES:
        found = shutil.which(name)
        if found:
            return found
    repo_guess = os.environ.get("AFM_REPO", "").strip()
    candidates = []
    if repo_guess:
        candidates.extend(
            [
                os.path.join(repo_guess, "src-tauri", "target", "debug", "a-file-manager"),
                os.path.join(repo_guess, "src-tauri", "target", "release", "a-file-manager"),
            ]
        )
    here = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
    candidates.extend(
        [
            os.path.join(here, "src-tauri", "target", "debug", "a-file-manager"),
            os.path.join(here, "src-tauri", "target", "release", "a-file-manager"),
        ]
    )
    for path in candidates:
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def launch_afm(path: str | None = None) -> dict[str, Any]:
    binary = find_afm_binary()
    if not binary:
        return {
            "launched": False,
            "reason": (
                "AFM desktop binary not found. Headless CLI still reads/writes "
                "work-groups.json / favorites.json and lists native paths. "
                "Install or build A File Manager, or set AFM_BIN."
            ),
        }
    args = [binary]
    if path:
        args.append(path)
    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"launched": True, "binary": binary, "path": path}


def backend_status() -> dict[str, Any]:
    binary = find_afm_binary()
    return {
        "identifier": AFM_IDENTIFIER,
        "configDir": default_config_dir(),
        "binary": binary,
        "desktopAvailable": bool(binary),
        "headless": True,
        "boundary": (
            "Tauri GUI cannot run listing without a window. CLI uses AFM native "
            "JSON stores and bounded filesystem probes; `nav open --launch` starts "
            "the desktop app when the binary exists."
        ),
    }
