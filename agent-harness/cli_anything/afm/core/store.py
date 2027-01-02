"""读写 AFM 原生配置：work-groups.json 与 favorites.json。"""

from __future__ import annotations

import json
import os
import time
from typing import Any

from cli_anything.afm.utils.bounded_io import run_bounded

WORK_GROUPS_FILE_NAME = "work-groups.json"
FAVORITES_FILE_NAME = "favorites.json"
DEFAULT_WORK_GROUP_ID = "default-work-group"
MAX_WORK_GROUP_NAME = 40


def default_document() -> dict[str, Any]:
    return {
        "workGroups": [
            {
                "id": DEFAULT_WORK_GROUP_ID,
                "name": "Default",
                "isDefault": True,
                "memberPaths": [],
                "openState": None,
            }
        ],
        "activeWorkGroupId": DEFAULT_WORK_GROUP_ID,
        "pinnedTabs": [],
    }


def locked_save_json(path: str, data: Any) -> None:
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    try:
        handle = open(path, "r+", encoding="utf-8")
    except FileNotFoundError:
        handle = open(path, "w", encoding="utf-8")
    with handle:
        locked = False
        try:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            locked = True
        except (ImportError, OSError):
            pass
        try:
            handle.seek(0)
            handle.truncate()
            json.dump(data, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        finally:
            if locked:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def work_groups_path(config_dir: str) -> str:
    return os.path.join(config_dir, WORK_GROUPS_FILE_NAME)


def favorites_path(config_dir: str) -> str:
    return os.path.join(config_dir, FAVORITES_FILE_NAME)


def load_work_groups(config_dir: str, timeout: float | None = None) -> dict[str, Any]:
    path = work_groups_path(config_dir)
    if not os.path.exists(path):
        document = default_document()
        save_work_groups(config_dir, document)
        return document
    text = run_bounded("read_text", {"path": path}, timeout=timeout)
    document, migrated = parse_work_groups(text)
    if migrated or not document.get("workGroups"):
        if not document.get("workGroups"):
            document = default_document()
        save_work_groups(config_dir, document)
    ids = {group["id"] for group in document["workGroups"]}
    if document.get("activeWorkGroupId") not in ids:
        document["activeWorkGroupId"] = document["workGroups"][0]["id"]
        save_work_groups(config_dir, document)
    return document


def parse_work_groups(text: str) -> tuple[dict[str, Any], bool]:
    value = json.loads(text)
    migrated = False
    if isinstance(value, dict) and "pinnedTab" in value:
        legacy = value.pop("pinnedTab")
        existing = value.get("pinnedTabs") or []
        if legacy and not existing:
            value["pinnedTabs"] = [legacy]
        migrated = True
    value.setdefault("pinnedTabs", [])
    value.setdefault("workGroups", [])
    value.setdefault("activeWorkGroupId", DEFAULT_WORK_GROUP_ID)
    return value, migrated


def save_work_groups(config_dir: str, document: dict[str, Any]) -> None:
    wire = {
        "workGroups": document.get("workGroups") or [],
        "activeWorkGroupId": document.get("activeWorkGroupId") or DEFAULT_WORK_GROUP_ID,
        "pinnedTabs": document.get("pinnedTabs") or [],
    }
    locked_save_json(work_groups_path(config_dir), wire)


def load_favorites(config_dir: str, timeout: float | None = None) -> dict[str, Any]:
    path = favorites_path(config_dir)
    if not os.path.exists(path):
        document = {"favorites": []}
        save_favorites(config_dir, document)
        return document
    text = run_bounded("read_text", {"path": path}, timeout=timeout)
    value = json.loads(text)
    value.setdefault("favorites", [])
    return value


def save_favorites(config_dir: str, document: dict[str, Any]) -> None:
    locked_save_json(favorites_path(config_dir), {"favorites": document.get("favorites") or []})


def now_ms() -> int:
    return int(time.time() * 1000)


def next_id(prefix: str) -> str:
    return f"{prefix}-{now_ms()}-{os.getpid()}"


def validate_display_name(name: str, max_chars: int = MAX_WORK_GROUP_NAME) -> str:
    trimmed = name.strip()
    if not trimmed:
        raise ValueError("NAME_EMPTY")
    if any(ord(ch) < 32 for ch in trimmed):
        raise ValueError("NAME_CONTROL_CHAR")
    if len(trimmed) > max_chars:
        raise ValueError("NAME_TOO_LONG")
    return trimmed
