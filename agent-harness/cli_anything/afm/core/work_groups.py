"""工作组：对齐 AFM work-groups.json 的创建、改名、删除、切换与成员。"""

from __future__ import annotations

from typing import Any

from cli_anything.afm.core.paths import normalize_for_comparison, to_native_fs_path
from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import (
    load_work_groups,
    next_id,
    save_work_groups,
    validate_display_name,
)


def list_groups(session: Session) -> dict[str, Any]:
    return load_work_groups(session.config_dir or "")


def create_group(session: Session, name: str | None = None, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    label = name.strip() if name and name.strip() else f"Work Group {len(document['workGroups']) + 1}"
    if name:
        label = validate_display_name(name)
    created = {
        "id": next_id("work-group"),
        "name": label,
        "isDefault": False,
        "memberPaths": [],
        "openState": None,
    }
    document["workGroups"].append(created)
    document["activeWorkGroupId"] = created["id"]
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"created": created, "document": document, "dryRun": dry_run}


def rename_group(session: Session, work_group_id: str, name: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    label = validate_display_name(name)
    found = False
    for group in document["workGroups"]:
        if group["id"] == work_group_id:
            group["name"] = label
            found = True
            break
    if not found:
        raise KeyError(f"Unknown Work Group: {work_group_id}")
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def delete_group(session: Session, work_group_id: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    target = next((group for group in document["workGroups"] if group["id"] == work_group_id), None)
    if target is None:
        raise KeyError(f"Unknown Work Group: {work_group_id}")
    if target.get("isDefault"):
        raise RuntimeError("DEFAULT_WORK_GROUP_FORBIDDEN")
    document["workGroups"] = [group for group in document["workGroups"] if group["id"] != work_group_id]
    if document["activeWorkGroupId"] == work_group_id:
        default = next((group for group in document["workGroups"] if group.get("isDefault")), None)
        document["activeWorkGroupId"] = (default or document["workGroups"][0])["id"]
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def switch_group(session: Session, work_group_id: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    if not any(group["id"] == work_group_id for group in document["workGroups"]):
        raise KeyError(f"Unknown Work Group: {work_group_id}")
    document["activeWorkGroupId"] = work_group_id
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def add_member(session: Session, work_group_id: str, path: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    native = to_native_fs_path(path)
    group = _require_group(document, work_group_id)
    if not _has_member(group["memberPaths"], native):
        group["memberPaths"].append(native)
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def remove_member(session: Session, work_group_id: str, path: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_work_groups(session.config_dir or "")
    group = _require_group(document, work_group_id)
    if not _has_member(group["memberPaths"], path):
        raise KeyError(f"Member not found: {path}")
    needle = normalize_for_comparison(path)
    group["memberPaths"] = [
        member for member in group["memberPaths"] if normalize_for_comparison(member) != needle
    ]
    if not dry_run:
        session.push_undo()
        save_work_groups(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def _require_group(document: dict[str, Any], work_group_id: str) -> dict[str, Any]:
    for group in document["workGroups"]:
        if group["id"] == work_group_id:
            return group
    raise KeyError(f"Unknown Work Group: {work_group_id}")


def _has_member(members: list[str], path: str) -> bool:
    needle = normalize_for_comparison(path)
    return any(normalize_for_comparison(member) == needle for member in members)
