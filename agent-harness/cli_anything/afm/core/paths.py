"""路径规范化：对齐 AFM `platform` 与 favorites 的现有语义。"""

from __future__ import annotations

import os
import sys


def to_native_fs_path(path: str) -> str:
    trimmed = path.strip()
    if not trimmed:
        return ""
    if "://" in trimmed and not _is_windows_drive(trimmed):
        return trimmed
    if sys.platform == "win32":
        native = trimmed.replace("/", "\\")
        if len(native) == 2 and native[1] == ":":
            return native + "\\"
        while len(native) > 3 and native.endswith("\\"):
            native = native[:-1]
        return native
    native = trimmed
    while len(native) > 1 and native.endswith("/"):
        native = native[:-1]
    return native


def normalize_for_comparison(path: str) -> str:
    native = to_native_fs_path(path)
    if sys.platform == "win32":
        return native.lower()
    return native


def favorite_store_path(path: str) -> str:
    """AFM favorites::normalize_path：去空白后把 `/` 换成 `\\`。"""
    return path.strip().replace("/", "\\")


def display_name(path: str) -> str:
    native = to_native_fs_path(path)
    name = native.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
    return name or native


def assert_os_path(path: str) -> str:
    trimmed = path.strip()
    if not trimmed:
        raise ValueError("Path must not be empty")
    lower = trimmed.lower()
    if lower.startswith("awam://"):
        raise ValueError(
            "navigator_list rejects awam:// paths; Kernel browse uses native OS paths only"
        )
    if "://" in lower:
        before = lower.split("://", 1)[0]
        if not (len(before) == 1 and before.isalpha()):
            raise ValueError(
                f"navigator_list rejects URI scheme paths for Kernel browse: {trimmed}"
            )
    return trimmed


def _is_windows_drive(path: str) -> bool:
    return len(path) >= 2 and path[0].isalpha() and path[1] == ":"


def home_dir() -> str:
    if sys.platform == "win32":
        return os.environ.get("USERPROFILE") or os.path.expanduser("~")
    return os.environ.get("HOME") or os.path.expanduser("~")
