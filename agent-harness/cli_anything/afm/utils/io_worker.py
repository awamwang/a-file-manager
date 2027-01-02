"""有界 I/O 工作进程：在独立进程里做列举/探测，供父进程超时终止。"""

from __future__ import annotations

import json
import os
import stat
import sys
from typing import Any

from cli_anything.afm.core.paths import assert_os_path, to_native_fs_path


def main() -> None:
    try:
        request = json.loads(sys.stdin.read() or "{}")
        op = request.get("op")
        data = _dispatch(op, request)
        json.dump({"ok": True, "data": data}, sys.stdout, ensure_ascii=False)
    except Exception as exc:  # noqa: BLE001 — 工作进程把错误回传给父进程
        json.dump({"ok": False, "error": str(exc)}, sys.stdout, ensure_ascii=False)
        sys.exit(0)


def _dispatch(op: str, request: dict[str, Any]) -> Any:
    if op == "list":
        return list_directory(request["path"], bool(request.get("show_hidden")))
    if op == "stat":
        return stat_path(request["path"])
    if op == "probe":
        return probe_path(request["path"])
    if op == "drives":
        return list_drives()
    if op == "read_text":
        return read_text(request["path"])
    raise ValueError(f"unknown io op: {op}")


def list_directory(path: str, show_hidden: bool) -> dict[str, Any]:
    requested = assert_os_path(path)
    root = os.path.realpath(requested) if os.path.exists(requested) else requested
    if not os.path.exists(root):
        raise FileNotFoundError(f"Path does not exist: {path}")
    if not os.path.isdir(root):
        raise NotADirectoryError(f"Path is not a directory: {path}")

    entries: list[dict[str, Any]] = []
    with os.scandir(root) as iterator:
        for item in iterator:
            name = item.name
            try:
                metadata = item.stat(follow_symlinks=True)
            except OSError:
                continue
            if not show_hidden and _is_hidden(name, metadata):
                continue
            is_link = item.is_symlink()
            is_dir = item.is_dir(follow_symlinks=True)
            kind = "dir" if is_dir else "file"
            size = 0 if is_dir else int(getattr(metadata, "st_size", 0) or 0)
            modified_ms = int(metadata.st_mtime * 1000) if metadata.st_mtime else None
            link_target = None
            if is_link or name.lower().endswith(".lnk"):
                try:
                    link_target = os.path.realpath(item.path)
                except OSError:
                    link_target = None
            entry_display = to_native_fs_path(item.path)
            default_child = to_native_fs_path(os.path.join(root, name))
            payload: dict[str, Any] = {
                "name": name,
                "kind": kind,
                "size": size,
                "modifiedMs": modified_ms,
            }
            if entry_display != default_child:
                payload["path"] = entry_display
            if is_link:
                payload["isLink"] = True
            if link_target:
                payload["linkTarget"] = to_native_fs_path(link_target)
            entries.append(payload)

    entries.sort(key=lambda row: (0 if row["kind"] == "dir" else 1, row["name"].lower()))
    dir_count = sum(1 for row in entries if row["kind"] == "dir")
    return {
        "path": to_native_fs_path(root),
        "entries": entries,
        "dirCount": dir_count,
        "fileCount": len(entries) - dir_count,
    }


def stat_path(path: str) -> dict[str, Any]:
    requested = assert_os_path(path)
    if not os.path.lexists(requested):
        raise FileNotFoundError(f"Path does not exist: {path}")
    metadata = os.lstat(requested)
    is_link = stat.S_ISLNK(metadata.st_mode)
    is_dir = os.path.isdir(requested)
    return {
        "path": to_native_fs_path(os.path.abspath(requested)),
        "name": os.path.basename(requested.rstrip("\\/")) or requested,
        "kind": "dir" if is_dir else "file",
        "isLink": is_link,
        "size": 0 if is_dir else int(metadata.st_size),
        "modifiedMs": int(metadata.st_mtime * 1000),
        "exists": True,
    }


def probe_path(path: str) -> dict[str, Any]:
    requested = assert_os_path(path)
    exists = os.path.lexists(requested)
    return {
        "path": to_native_fs_path(requested),
        "exists": exists,
        "isDir": os.path.isdir(requested) if exists else False,
        "isFile": os.path.isfile(requested) if exists else False,
    }


def list_drives() -> list[dict[str, Any]]:
    drives: list[dict[str, Any]] = []
    if sys.platform == "win32":
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            root = f"{letter}:\\"
            if os.path.exists(root):
                drives.append({"letter": letter, "path": root, "label": letter, "kind": "fixed"})
        return drives
    seen: set[str] = set()
    mounts = ["/"]
    try:
        with open("/proc/mounts", encoding="utf-8") as handle:
            for line in handle:
                parts = line.split()
                if len(parts) >= 2:
                    mounts.append(parts[1].encode("utf-8").decode("unicode_escape"))
    except OSError:
        pass
    for mount in mounts:
        native = to_native_fs_path(mount)
        if native in seen or not os.path.isdir(native):
            continue
        seen.add(native)
        drives.append(
            {
                "letter": native,
                "path": native,
                "label": os.path.basename(native.rstrip("/")) or native,
                "kind": "fixed",
            }
        )
    return drives


def read_text(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def _is_hidden(name: str, metadata: os.stat_result) -> bool:
    if sys.platform == "win32":
        attrs = getattr(metadata, "st_file_attributes", 0)
        return bool(attrs & 0x2)
    return name.startswith(".") and name not in {".", ".."}


if __name__ == "__main__":
    main()
