# SPDX-License-Identifier: MIT
"""Ditto 写库逻辑的离线回归（ADR 0025：真实 SQLite 执行，不联网）。"""
from __future__ import annotations

import os
import sqlite3
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

PACK_SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(PACK_SRC))

from awam_ditto import ditto_db as db  # noqa: E402

SCHEMA = """
create table Main(
  lID integer primary key autoincrement, lDate integer, mText text, lShortCut integer,
  lDontAutoDelete integer, CRC integer, bIsGroup integer, lParentID integer,
  QuickPasteText text, clipOrder real, clipGroupOrder real, globalShortCut integer,
  lastPasteDate integer, stickyClipOrder real, stickyClipGroupOrder real,
  MoveToGroupShortCut integer, GlobalMoveToGroupShortCut integer
);
create table Data(
  lID integer primary key autoincrement, lParentID integer, strClipBoardFormat text, ooData blob
);
"""


class DittoDbTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dbpath = str(Path(self.tmp.name) / "Ditto.db")
        con = sqlite3.connect(self.dbpath)
        con.executescript(SCHEMA)
        con.close()

    def _conn(self) -> sqlite3.Connection:
        return sqlite3.connect(self.dbpath)

    def test_crc_matches_real_ditto_entry(self) -> None:
        text = "你帮我把对应的提交提交到当前的分支即可，并且清理掉不需要的 worktree 和 patch"
        # The captured Ditto entry came from a Chinese-Windows host, where
        # `mbcs` is cp936. Recompute it through the injectable seam so the
        # algorithm is still verified on macOS/Linux CI (`mbcs` is absent).
        raw = zlib.crc32(
            db.ansi_bytes_with(text, "cp936") + b"\x00" + db.unicode_bytes(text)
        ) & 0xFFFFFFFF
        expected = struct.unpack("<i", struct.pack("<I", raw))[0]
        self.assertEqual(expected, -1795364698)
        if os.name != "nt":
            return
        # The golden value is cp936-specific, so the host parity check only
        # holds where the host ANSI page is cp936. An English Windows CI host
        # (cp1252) substitutes '?' like Win32 does and therefore writes a
        # different CRC — that is correct behaviour, not a regression.
        if db.ansi_bytes_with(text, "mbcs") != db.ansi_bytes_with(text, "cp936"):
            self.skipTest("host ANSI code page is not cp936; golden CRC does not apply")
        self.assertEqual(db.crc32_for(text), expected)

    def test_ansi_bytes_never_raises_on_unrepresentable_glyphs(self) -> None:
        # A CJK clip on a non-CJK host code page must degrade to the Win32
        # substitution char instead of raising UnicodeEncodeError.
        encoded = db.ansi_bytes("你")
        self.assertIsInstance(encoded, bytes)
        self.assertTrue(encoded, "substitution still yields bytes")
        self.assertEqual(encoded, db.ansi_bytes("你"), "fallback is deterministic")
        self.assertIsInstance(db.crc32_for("你"), int)

    def test_ansi_fallback_is_deterministic_without_mbcs(self) -> None:
        # Never silently changes with the host locale: non-Windows dev/CI
        # always uses cp1252, and the pure seam reproduces any captured page.
        self.assertEqual(db.ansi_bytes_with("Café", "cp1252"), b"Caf\xe9")
        self.assertEqual(db.ansi_bytes_with("Café", "cp936"), b"Caf\xa8\xa6")
        self.assertIsInstance(db.ansi_bytes("你"), bytes)

    def test_add_is_idempotent_and_protected(self) -> None:
        skills = [{"name": "Alpha", "path": r"C:\skills\alpha"}]
        first = db.sync_skills(self.dbpath, skills, is_running=lambda: False)
        self.assertEqual((first["added"], first["updated"]), (1, 0))
        self.assertIsNotNone(first["backup"])

        con = self._conn()
        row = con.execute("select mText, lDontAutoDelete, CRC, QuickPasteText from Main").fetchone()
        self.assertEqual(row[0], skills[0]["path"])
        self.assertGreater(row[1], 0, "必须从 Ditto 的禁止自动删除字段写入时间戳")
        self.assertEqual(row[2], db.crc32_for(skills[0]["path"]))
        self.assertEqual(row[3], "afm:ditto:alpha")
        formats = [r[0] for r in con.execute("select strClipBoardFormat from Data order by lID")]
        self.assertEqual(formats, ["CF_UNICODETEXT", "CF_TEXT"])
        con.close()

        second = db.sync_skills(self.dbpath, skills, is_running=lambda: False)
        self.assertEqual((second["added"], second["updated"], second["backup"]), (0, 0, None))
        con = self._conn()
        self.assertEqual(con.execute("select count(*) from Main").fetchone()[0], 1)
        con.close()

    def test_update_changes_path_without_duplicating(self) -> None:
        db.sync_skills(
            self.dbpath,
            [{"name": "Alpha", "path": r"C:\skills\old"}],
            is_running=lambda: False,
            make_backup=False,
        )
        result = db.sync_skills(
            self.dbpath,
            [{"name": "Alpha", "path": r"C:\skills\new"}],
            is_running=lambda: False,
            make_backup=False,
        )
        self.assertEqual((result["added"], result["updated"]), (0, 1))
        con = self._conn()
        self.assertEqual(con.execute("select count(*) from Main").fetchone()[0], 1)
        self.assertEqual(con.execute("select mText from Main").fetchone()[0], r"C:\skills\new")
        self.assertEqual(con.execute("select count(*) from Data").fetchone()[0], 2)
        con.close()

    def test_running_ditto_blocks_write(self) -> None:
        with self.assertRaises(db.DittoRunningError):
            db.sync_skills(
                self.dbpath,
                [{"name": "Alpha", "path": r"C:\skills\alpha"}],
                is_running=lambda: True,
            )
        con = self._conn()
        self.assertEqual(con.execute("select count(*) from Main").fetchone()[0], 0)
        con.close()

    def test_clear_only_targets_own_backups(self) -> None:
        first = db.create_backup(self.dbpath)
        second = db.create_backup(self.dbpath)
        other = Path(self.tmp.name) / "other.bak-20260101-000000"
        other.write_bytes(b"unrelated")
        names = {p.name for p in db.backup_paths(self.dbpath)}
        self.assertEqual(names, {Path(first).name, Path(second).name})

        removed: list[str] = []
        original = db._to_recycle_bin
        db._to_recycle_bin = lambda path: removed.append(path.name)  # type: ignore[assignment]
        try:
            result = db.clear_backups(self.dbpath, [Path(first).name])
        finally:
            db._to_recycle_bin = original  # type: ignore[assignment]
        self.assertEqual(result, [Path(first).name])
        self.assertTrue(other.exists())


if __name__ == "__main__":
    unittest.main()
