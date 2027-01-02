"""应用内收藏：读写 AFM favorites.json。"""

from __future__ import annotations

import os
from typing import Any

from cli_anything.afm.core.paths import favorite_store_path
from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import load_favorites, now_ms, save_favorites


def list_favorites(session: Session) -> list[dict[str, Any]]:
    return list(load_favorites(session.config_dir or "").get("favorites") or [])


def add_favorite(session: Session, path: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_favorites(session.config_dir or "")
    stored = favorite_store_path(path)
    if not stored:
        raise ValueError("Path is empty")
    if not _is_favorite(document, stored):
        document["favorites"].append(
            {
                "path": stored,
                "addedAt": now_ms(),
                "isDir": os.path.isdir(path),
            }
        )
    if not dry_run:
        session.push_undo()
        save_favorites(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def remove_favorite(session: Session, path: str, dry_run: bool = False) -> dict[str, Any]:
    document = load_favorites(session.config_dir or "")
    stored = favorite_store_path(path)
    document["favorites"] = [
        item
        for item in document.get("favorites") or []
        if favorite_store_path(item.get("path", "")).lower() != stored.lower()
    ]
    if not dry_run:
        session.push_undo()
        save_favorites(session.config_dir or "", document)
    return {"document": document, "dryRun": dry_run}


def _is_favorite(document: dict[str, Any], path: str) -> bool:
    needle = favorite_store_path(path).lower()
    return any(favorite_store_path(item.get("path", "")).lower() == needle for item in document.get("favorites") or [])
