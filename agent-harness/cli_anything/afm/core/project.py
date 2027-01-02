"""绑定 AFM 配置目录，相当于 CLI-Anything 的 project。"""

from __future__ import annotations

import os
from typing import Any

from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import load_favorites, load_work_groups
from cli_anything.afm.utils.afm_backend import default_config_dir


def create_project(config_dir: str | None = None) -> dict[str, Any]:
    target = os.path.abspath(config_dir or default_config_dir())
    os.makedirs(target, exist_ok=True)
    load_work_groups(target)
    load_favorites(target)
    return info_project(target)


def open_project(config_dir: str | None = None) -> dict[str, Any]:
    return create_project(config_dir)


def info_project(config_dir: str) -> dict[str, Any]:
    document = load_work_groups(config_dir)
    favorites = load_favorites(config_dir)
    return {
        "configDir": os.path.abspath(config_dir),
        "workGroups": document.get("workGroups") or [],
        "activeWorkGroupId": document.get("activeWorkGroupId"),
        "pinnedTabs": document.get("pinnedTabs") or [],
        "favorites": favorites.get("favorites") or [],
    }


def save_project(session: Session, path: str) -> str:
    return session.save_session(path)


def list_profiles() -> list[str]:
    return ["default"]
