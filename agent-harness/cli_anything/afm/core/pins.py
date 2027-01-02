"""固定标签：存于 work-groups.json 顶层 pinnedTabs，数组顺序即固定块顺序。"""

from __future__ import annotations

from typing import Any

from cli_anything.afm.core.paths import display_name, normalize_for_comparison, to_native_fs_path
from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import load_work_groups, save_work_groups


def list_pins(session: Session) -> list[dict[str, Any]]:
    document = load_work_groups(session.config_dir or "")
    return list(document.get("pinnedTabs") or [])


def add_pin(
    session: Session,
    path: str,
    tab_type: str = "directory",
    dry_run: bool = False,
) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    native = to_native_fs_path(path)
    pins = list(document.get("pinnedTabs") or [])
    needle = normalize_for_comparison(native)
    pins = [pin for pin in pins if normalize_for_comparison(pin.get("path", "")) != needle]
    pins.append(
        {
            "path": native,
            "name": display_name(native),
            "type": tab_type,
            "stripIndex": 0,
        }
    )
    document["pinnedTabs"] = _reindex(pins)
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"pinnedTabs": document["pinnedTabs"], "dryRun": dry_run}


def remove_pin(session: Session, path: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    needle = normalize_for_comparison(path)
    pins = [
        pin
        for pin in (document.get("pinnedTabs") or [])
        if normalize_for_comparison(pin.get("path", "")) != needle
    ]
    document["pinnedTabs"] = _reindex(pins)
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"pinnedTabs": document["pinnedTabs"], "dryRun": dry_run}


def _reindex(pins: list[dict[str, Any]]) -> list[dict[str, Any]]:
    next_pins = []
    for index, pin in enumerate(pins):
        item = dict(pin)
        item["stripIndex"] = index
        next_pins.append(item)
    return next_pins
