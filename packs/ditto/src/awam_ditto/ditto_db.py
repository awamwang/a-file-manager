# SPDX-License-Identifier: MIT
"""Ditto 剪贴板库的纯逻辑（ADR 0038 / ADR 0039）。

只处理由本扩展写入的条目：以 QuickPasteText 的 ``afm:ditto:<name>`` 标记定位，
写 Ditto 原生「禁止自动删除」字段 lDontAutoDelete（当前 Unix 秒），不碰 sticky，
不删除任何既有条目。所有写操作要求 Ditto 进程已退出。
"""
from __future__ import annotations

import os
import shutil
import sqlite3
import struct
import subprocess
import time
import zlib
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

MARKER_PREFIX = "afm:ditto:"
BACKUP_INFIX = ".bak-"


class DittoRunningError(RuntimeError):
    """Ditto 仍在运行时拒绝写库。"""


def marker_for(name: str) -> str:
    return MARKER_PREFIX + name.strip().lower()


def ansi_bytes_with(text: str, encoding: str) -> bytes:
    """Ditto CF_TEXT：按指定 ANSI 代码页编码，不含结尾 NUL。

    Pure seam: `mbcs` only exists on Windows, so offline tests on macOS/Linux
    inject the captured sample's code page (cp936) instead of depending on the
    host locale.
    """
    return text.encode(encoding, errors="replace")


def ansi_bytes(text: str) -> bytes:
    """Ditto CF_TEXT：系统 ANSI 代码页，不含结尾 NUL。

    `errors="replace"` mirrors Win32 `WideCharToMultiByte`, which substitutes the
    default char (?) for anything the host code page cannot represent. Without
    it a CJK clip on an English Windows host (mbcs == cp1252) raises
    `UnicodeEncodeError` instead of producing the bytes Ditto itself would write.
    """
    try:
        return text.encode("mbcs", errors="replace")
    except LookupError:
        # Development/CI hosts without mbcs: deterministic fallback. Real
        # writes only happen on Windows, where mbcs is the system ANSI page.
        return ansi_bytes_with(text, "cp1252")


def unicode_bytes(text: str) -> bytes:
    """Ditto CF_UNICODETEXT：UTF-16LE + 终止 NUL。"""
    return text.encode("utf-16-le") + b"\x00\x00"


def crc32_for(text: str) -> int:
    """Ditto GenerateCRC：crc32(CF_TEXT+NUL 后再拼 CF_UNICODETEXT+NUL)，有符号 32 位。"""
    raw = zlib.crc32(ansi_bytes(text) + b"\x00" + unicode_bytes(text)) & 0xFFFFFFFF
    return struct.unpack("<i", struct.pack("<I", raw))[0]


def read_db_path(override: str = "") -> str:
    """活跃库路径：显式覆盖优先，否则读注册表 HKCU\\Software\\Ditto\\DBPath3。"""
    candidate = str(override or "").strip()
    if candidate:
        return candidate
    if os.name != "nt":
        raise RuntimeError("未配置 Ditto 数据库路径，且当前平台没有 Ditto 注册表")
    import winreg  # type: ignore[import-not-found]

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Ditto") as key:
        value, _ = winreg.QueryValueEx(key, "DBPath3")
    if not value:
        raise RuntimeError("Ditto 注册表 DBPath3 为空，请在扩展设置里配置数据库路径")
    return str(value)


def ditto_running() -> bool:
    if os.name != "nt":
        return False
    try:
        proc = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq Ditto.exe", "/FO", "CSV", "/NH"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return "ditto.exe" in proc.stdout.lower()


def backup_paths(db_path: str) -> List[Path]:
    db = Path(db_path)
    if not db.parent.is_dir():
        return []
    prefix = db.name + BACKUP_INFIX
    return sorted(
        (p for p in db.parent.glob(prefix + "*") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )


def backup_info(path: Path) -> Dict[str, Any]:
    stat = path.stat()
    return {
        "name": path.name,
        "path": str(path),
        "size": stat.st_size,
        "modifiedAt": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
    }


def create_backup(db_path: str) -> str:
    db = Path(db_path)
    if not db.is_file():
        raise FileNotFoundError(f"Ditto 数据库不存在：{db}")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = db.with_name(db.name + BACKUP_INFIX + stamp)
    if target.exists():
        target = db.with_name(db.name + BACKUP_INFIX + stamp + "-" + str(time.time_ns())[-6:])
    shutil.copy2(db, target)
    return str(target)


def _to_recycle_bin(path: Path) -> None:
    exe = shutil.which("pwsh") or shutil.which("powershell")
    if not exe:
        raise RuntimeError("找不到 PowerShell，无法把备份移入回收站")
    escaped = str(path).replace("'", "''")
    command = (
        "Add-Type -AssemblyName Microsoft.VisualBasic; "
        "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('"
        + escaped
        + "','OnlyErrorDialogs','SendToRecycleBin')"
    )
    proc = subprocess.run(
        [exe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"移入回收站失败：{path}")


def clear_backups(db_path: str, names: Optional[List[str]] = None) -> List[str]:
    """只清除本扩展为本库生成的备份；names=None 表示全部。移入回收站，可恢复。"""
    allowed = {p.name: p for p in backup_paths(db_path)}
    targets = list(allowed.values()) if not names else [allowed[n] for n in names if n in allowed]
    removed: List[str] = []
    for path in targets:
        _to_recycle_bin(path)
        removed.append(path.name)
    return removed


def status(db_path: str) -> Dict[str, Any]:
    db = Path(db_path)
    exists = db.is_file()
    managed = 0
    if exists:
        con = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=5)
        try:
            managed = con.execute(
                "select count(*) from Main where QuickPasteText like ?", (MARKER_PREFIX + "%",)
            ).fetchone()[0]
        finally:
            con.close()
    return {
        "dbPath": str(db),
        "dbExists": exists,
        "dbSize": db.stat().st_size if exists else 0,
        "dittoRunning": ditto_running(),
        "managedCount": managed,
        "backups": [backup_info(p) for p in backup_paths(db_path)],
    }


def _write_data(con: sqlite3.Connection, clip_id: int, path: str) -> None:
    """一条纯文本条目 = Main 一行 + Data 两行（先 UNICODETEXT 后 CF_TEXT）。"""
    con.execute("delete from Data where lParentID = ?", (clip_id,))
    con.execute(
        "insert into Data(lParentID, strClipBoardFormat, ooData) values(?, ?, ?)",
        (clip_id, "CF_UNICODETEXT", unicode_bytes(path)),
    )
    con.execute(
        "insert into Data(lParentID, strClipBoardFormat, ooData) values(?, ?, ?)",
        (clip_id, "CF_TEXT", ansi_bytes(path) + b"\x00"),
    )


def sync_skills(
    db_path: str,
    skills: List[Dict[str, str]],
    is_running: Optional[Callable[[], bool]] = None,
    make_backup: bool = True,
) -> Dict[str, Any]:
    """添加或更新 Skill 路径条目；不删除任何条目。"""
    running = is_running or ditto_running
    if running():
        raise DittoRunningError("Ditto 仍在运行，请先退出 Ditto 再执行添加/更新")
    if not Path(db_path).is_file():
        raise FileNotFoundError(f"Ditto 数据库不存在：{db_path}")

    wanted: Dict[str, str] = {}
    for skill in skills:
        name = str(skill.get("name") or "").strip()
        path = str(skill.get("path") or "").strip()
        if name and path:
            wanted[marker_for(name)] = path

    con = sqlite3.connect(db_path, timeout=5)
    try:
        rows = con.execute(
            "select lID, mText, QuickPasteText from Main where QuickPasteText like ?",
            (MARKER_PREFIX + "%",),
        ).fetchall()
        by_marker = {row[2]: row for row in rows}
        by_path = {row[1]: row for row in rows}
        adds: List[Tuple[str, str]] = []
        updates: List[Tuple[int, str, str]] = []
        for marker, path in wanted.items():
            row = by_marker.get(marker) or by_path.get(path)
            if row is None:
                adds.append((marker, path))
                continue
            flag = con.execute(
                "select lDontAutoDelete from Main where lID = ?", (row[0],)
            ).fetchone()
            if row[1] != path or not flag or not flag[0]:
                updates.append((int(row[0]), marker, path))
    finally:
        con.close()

    if not adds and not updates:
        return {"added": 0, "updated": 0, "backup": None, "total": len(wanted)}

    backup = create_backup(db_path) if make_backup else None
    now = int(time.time())
    con = sqlite3.connect(db_path, timeout=5)
    try:
        con.execute("begin immediate")
        max_order = float(con.execute("select coalesce(max(clipOrder), 0) from Main").fetchone()[0])
        for clip_id, marker, path in updates:
            _write_data(con, clip_id, path)
            con.execute(
                "update Main set mText = ?, CRC = ?, lDontAutoDelete = ?, QuickPasteText = ?, "
                "lastPasteDate = ? where lID = ?",
                (path, crc32_for(path), now, marker, now, clip_id),
            )
        for offset, (marker, path) in enumerate(adds, start=1):
            cur = con.execute(
                "insert into Main(lDate, mText, lShortCut, lDontAutoDelete, CRC, bIsGroup, "
                "lParentID, QuickPasteText, clipOrder, clipGroupOrder, globalShortCut, "
                "lastPasteDate, stickyClipOrder, stickyClipGroupOrder, MoveToGroupShortCut, "
                "GlobalMoveToGroupShortCut) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    now,
                    path,
                    0,
                    now,
                    crc32_for(path),
                    0,
                    -1,
                    marker,
                    max_order + offset,
                    0.0,
                    0,
                    now,
                    -2147483647.0,
                    -2147483647.0,
                    0,
                    0,
                ),
            )
            _write_data(con, int(cur.lastrowid), path)
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()

    return {
        "added": len(adds),
        "updated": len(updates),
        "backup": backup,
        "total": len(wanted),
    }
