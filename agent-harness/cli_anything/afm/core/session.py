"""CLI 会话：当前配置目录、浏览路径，以及工作组/固定标签/收藏的撤销栈。"""

from __future__ import annotations

import copy
import json
import os
from typing import Any

from cli_anything.afm.core.store import load_favorites, load_work_groups, locked_save_json


class Session:
    def __init__(self) -> None:
        self.config_dir: str | None = None
        self.cwd: str | None = None
        self.project_path: str | None = None
        self._undo: list[dict[str, Any]] = []
        self._redo: list[dict[str, Any]] = []
        self._modified = False

    def has_project(self) -> bool:
        return bool(self.config_dir)

    def bind(self, config_dir: str, cwd: str | None = None) -> dict[str, Any]:
        self.config_dir = os.path.abspath(config_dir)
        os.makedirs(self.config_dir, exist_ok=True)
        if cwd:
            self.cwd = cwd
        self._undo.clear()
        self._redo.clear()
        self._modified = False
        return self.info()

    def info(self) -> dict[str, Any]:
        document = load_work_groups(self._require_dir())
        favorites = load_favorites(self._require_dir())
        return {
            "configDir": self.config_dir,
            "cwd": self.cwd,
            "activeWorkGroupId": document.get("activeWorkGroupId"),
            "workGroupCount": len(document.get("workGroups") or []),
            "pinnedCount": len(document.get("pinnedTabs") or []),
            "favoriteCount": len(favorites.get("favorites") or []),
            "undoDepth": len(self._undo),
            "redoDepth": len(self._redo),
        }

    def snapshot(self) -> dict[str, Any]:
        config_dir = self._require_dir()
        return {
            "workGroups": load_work_groups(config_dir),
            "favorites": load_favorites(config_dir),
            "cwd": self.cwd,
        }

    def push_undo(self) -> None:
        self._undo.append(self.snapshot())
        self._redo.clear()
        self._modified = True

    def undo(self) -> dict[str, Any]:
        if not self._undo:
            raise RuntimeError("Nothing to undo")
        self._redo.append(self.snapshot())
        previous = self._undo.pop()
        self._restore(previous)
        return self.info()

    def redo(self) -> dict[str, Any]:
        if not self._redo:
            raise RuntimeError("Nothing to redo")
        self._undo.append(self.snapshot())
        nxt = self._redo.pop()
        self._restore(nxt)
        return self.info()

    def save_session(self, path: str | None = None) -> str:
        target = path or self.project_path
        if not target:
            raise RuntimeError("No session path to save")
        payload = {
            "configDir": self.config_dir,
            "cwd": self.cwd,
        }
        locked_save_json(target, payload)
        self.project_path = target
        self._modified = False
        return target

    def load_session(self, path: str) -> dict[str, Any]:
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
        self.project_path = path
        return self.bind(payload["configDir"], payload.get("cwd"))

    def _restore(self, snapshot: dict[str, Any]) -> None:
        from cli_anything.afm.core.store import save_favorites, save_work_groups

        config_dir = self._require_dir()
        save_work_groups(config_dir, copy.deepcopy(snapshot["workGroups"]))
        save_favorites(config_dir, copy.deepcopy(snapshot["favorites"]))
        self.cwd = snapshot.get("cwd")

    def _require_dir(self) -> str:
        if not self.config_dir:
            raise RuntimeError("No AFM config dir bound; pass --config-dir or run project open")
        return self.config_dir
