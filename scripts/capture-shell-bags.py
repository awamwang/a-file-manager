#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Capture Windows Shell "Bags" (per-folder view state) as ADR 0033 feature-2 fixtures.

READ-ONLY: this script only reads the registry. It never writes Bags/BagMRU.

Windows stores the per-folder view (mode / sort / columns / grouping) of every folder
Explorer has visited in two undocumented registry trees under HKCU:

  * ``Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\Bags``
        -> the bags themselves. ``Bags\\{id}\\Shell\\{vid}`` holds ``Mode``,
        ``LogicalViewMode``, ``IconSize``, ``Sort`` (REG_BINARY), ``ColInfo``
        (REG_BINARY), ``GroupView`` / ``GroupByKey:*``.
  * ``Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\BagMRU``
        -> the path tree. Every node value is a serialized shell item that carries the
        folder path segment, and its LAST 4 bytes are the bag id (little endian).

Usage:
    python scripts/capture-shell-bags.py [--out DIR] [--limit N] [--path SUBSTR]

Writes one JSON fixture per captured bag into ``--out`` (default:
``src-tauri/src/folder_view/fixtures/shell_bags``) and prints a human readable
``path -> view`` table so a human can confirm the decode expectations.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import winreg

BAGS_KEY = r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\Bags"
BAGMRU_KEY = r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\BagMRU"

SKIP_VALUES = {"MRUListEx", "NodeSlot", "NodeSlots"}
INTERESTING = (
    "Mode",
    "LogicalViewMode",
    "IconSize",
    "Sort",
    "ColInfo",
    "Vid",
    "GroupView",
    "GroupByKey:FMTID",
    "GroupByKey:PID",
    "GroupByDirection",
)

# Explorer view modes (FOLDERVIEWMODE, shobjidl_core.h).
FVM = {
    1: "Icon",
    2: "SmallIcon",
    3: "List",
    4: "Details",
    5: "Thumbnail",
    6: "Tile",
    7: "Content",
    8: "LargeIcon",
    9: "MediumIcon",
}

# Sort blob property keys. The format ids and PIDs are the ones the `windows`
# crate (Windows SDK) defines — verified locally, not guessed:
#   SYSTEM_FMTID / 10 = PKEY_ItemNameDisplay  (Name)
#   SYSTEM_FMTID /  4 = PKEY_ItemTypeText     (Type)
#   SYSTEM_FMTID / 12 = PKEY_Size              (Size)
#   SYSTEM_FMTID / 14 = PKEY_DateModified      (Modified)
#   ITEM_TYPE_FMTID / 11 = PKEY_ItemType       (Type, legacy family)
SYSTEM_FMTID = "b725f130-47ef-101a-a5f1-02608c9eebac"
ITEM_TYPE_FMTID = "28636aa6-953d-11d2-b5d6-00c04fd918d0"
SORT_KEYS = {
    (SYSTEM_FMTID, 4): "type",
    (SYSTEM_FMTID, 10): "name",
    (SYSTEM_FMTID, 12): "size",
    (SYSTEM_FMTID, 14): "modified",
    (SYSTEM_FMTID, 15): "created",
    (SYSTEM_FMTID, 16): "accessed",
    (ITEM_TYPE_FMTID, 11): "type",
}


def subkeys(key):
    out, i = [], 0
    while True:
        try:
            out.append(winreg.EnumKey(key, i))
        except OSError:
            break
        i += 1
    return out


def values(key):
    """Return [(name, data, type)] — note winreg's order is (name, VALUE, TYPE)."""
    out = []
    count = winreg.QueryInfoKey(key)[1]
    for i in range(count):
        try:
            out.append(winreg.EnumValue(key, i))
        except OSError:
            pass
    return out


def printable_runs(blob: bytes, shift: int, min_len: int = 2):
    runs, cur = [], []
    for i in range(shift, len(blob) - 1, 2):
        ch = blob[i] | (blob[i + 1] << 8)
        if 0x20 <= ch < 0xD800 and not (0xD800 <= ch <= 0xDFFF):
            cur.append(chr(ch))
        else:
            if len(cur) >= min_len:
                runs.append("".join(cur))
            cur = []
    if len(cur) >= min_len:
        runs.append("".join(cur))
    return runs


PATH_CHARS = re.compile(r"^[A-Za-z0-9 ._()\[\]+-]+$")
DRIVE_ROOT = re.compile(r"^/?[A-Za-z]:\\?$")


def path_like(runs):
    """Pick the run that looks most like a single path segment."""
    best = None
    for run in runs:
        if DRIVE_ROOT.match(run):
            return run.lstrip("/")
        if not PATH_CHARS.match(run):
            continue
        if ":" in run and len(run) > 3:
            continue
        if best is None or len(run) > len(best):
            best = run
    return best


def segment_of(blob: bytes):
    """The folder name segment inside a serialized shell item."""
    cands = []
    for shift in (0, 1):
        for run in printable_runs(blob, shift):
            seg = path_like([run])
            if seg:
                cands.append(seg)
    if not cands:
        return None
    # The segment is the longest plausible one (paths in the blob may repeat).
    return max(cands, key=len)


def collect_mru():
    """-> [(path, bag_id)] from the BagMRU tree.

    The path is best effort: some shell items (drive roots, virtual folders)
    carry no folder name, so a bag may end up with an empty path. The bag id
    (the last four bytes of the node value) is always reliable.
    """
    pairs = []
    root = winreg.OpenKey(winreg.HKEY_CURRENT_USER, BAGMRU_KEY)

    def walk(key, ancestors):
        for (name, data, vtype) in values(key):
            if vtype != winreg.REG_BINARY or name in SKIP_VALUES:
                continue
            if len(data) < 4:
                continue
            bag_id = struct.unpack("<I", data[-4:])[0]
            seg = segment_of(data)
            path = "".join(ancestors) + (seg or "")
            pairs.append((path, bag_id))
        for sub in subkeys(key):
            try:
                child = winreg.OpenKey(key, sub)
            except OSError:
                continue
            seg = None
            for (name, data, vtype) in values(child):
                if vtype == winreg.REG_BINARY and name not in SKIP_VALUES and len(data) >= 4:
                    seg = segment_of(data)
                    break
            walk(child, ancestors + ([seg] if seg else []))

    walk(root, [])
    return pairs


def read_bag(bag_id: str):
    """Read one bag's interesting values.

    Only the `Shell` family holds the EXPLORER view for the folder; `ComDlg`
    holds the view of the Open/Save dialog, which is a different surface. A bag
    whose Shell family carries no `Mode` therefore has no stored Explorer view
    and is skipped (the folder simply uses the shell default).
    """
    try:
        bag = winreg.OpenKey(winreg.HKEY_CURRENT_USER, BAGS_KEY + "\\" + str(bag_id))
    except OSError:
        return None
    try:
        fam = winreg.OpenKey(bag, "Shell")
    except OSError:
        return None
    out = {}
    for vid in subkeys(fam):
        try:
            vk = winreg.OpenKey(fam, vid)
        except OSError:
            continue
        vals = {}
        for (name, data, vtype) in values(vk):
            if name not in INTERESTING:
                continue
            if vtype == winreg.REG_BINARY:
                vals[name] = data.hex()
            elif vtype == winreg.REG_DWORD:
                vals[name] = int(data)
            else:
                vals[name] = data
        if vals:
            out[f"Shell\\{vid}"] = vals
    # A bag without a Shell view has nothing for us to mirror.
    if not any("Mode" in vals for vals in out.values()):
        return None
    return out


def decode_col_info(col_info_hex):
    """Windows `ColInfo` = the Details column layout.

    Layout (measured on a real Windows 11 machine):
      [16B zero][4B flags][4B 0x10][8B zero][u32 count][u32 entry size (= 24)]
      [(16B FMTID | u32 PID | u32 width) * count]
    """
    if not col_info_hex:
        return [], {}
    raw = bytes.fromhex(col_info_hex)
    if len(raw) < 40:
        return [], {}
    count = struct.unpack("<I", raw[32:36])[0]
    entry_size = struct.unpack("<I", raw[36:40])[0]
    if count == 0 or count > 32 or entry_size != 24:
        return [], {}
    columns, widths = [], {}
    for i in range(count):
        off = 40 + i * entry_size
        if off + entry_size > len(raw):
            break
        fmtid = raw[off:off + 16]
        pid = struct.unpack("<I", raw[off + 16:off + 20])[0]
        width = struct.unpack("<I", raw[off + 20:off + 24])[0]
        guid = "{%s-%s-%s-%s-%s}" % (
            fmtid[3::-1].hex(),
            fmtid[5:3:-1].hex(),
            fmtid[7:5:-1].hex(),
            fmtid[8:10].hex(),
            fmtid[10:16].hex(),
        )
        name = SORT_KEYS.get((guid.strip("{}").lower(), pid))
        if not name:
            continue
        columns.append(name)
        if width:
            widths[name] = width
    return columns, widths


def decode_sort(sort_hex):
    """[16B zero header][u32 count][(16B fmtid | u32 pid | u32 direction)]*"""
    if not sort_hex:
        return []
    raw = bytes.fromhex(sort_hex)
    if len(raw) < 20:
        return []
    count = struct.unpack("<I", raw[16:20])[0]
    entries = []
    off = 20
    for _ in range(count):
        if off + 24 > len(raw):
            break
        fmtid = raw[off:off + 16]
        pid = struct.unpack("<I", raw[off + 16:off + 20])[0]
        direction = struct.unpack("<I", raw[off + 20:off + 24])[0]
        guid = "{%s-%s-%s-%s-%s}" % (
            fmtid[3::-1].hex(),
            fmtid[5:3:-1].hex(),
            fmtid[7:5:-1].hex(),
            fmtid[8:10].hex(),
            fmtid[10:16].hex(),
        )
        key = (guid.strip("{}").lower(), pid)
        name = SORT_KEYS.get(key)
        entries.append(
            {
                "fmtid": guid,
                "pid": pid,
                "direction": "asc" if direction == 1 else ("desc" if direction == 0xFFFFFFFF else "unknown"),
                "column": name,
            }
        )
        off += 24
    return entries


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="src-tauri/src/folder_view/fixtures/shell_bags")
    ap.add_argument("--limit", type=int, default=24)
    ap.add_argument("--path", default="", help="only capture bags whose path contains this")
    args = ap.parse_args()

    pairs = collect_mru()
    seen, rows = set(), []
    for path, bag_id in pairs:
        if path in seen:
            continue
        seen.add(path)
        if args.path and args.path.lower() not in path.lower():
            continue
        bag = read_bag(bag_id)
        if not bag:
            continue
        rows.append((path, bag_id, bag))

    # Also sweep every bag in the store: some bags are not reachable through
    # the MRU (their folder was never visited again), yet they still pin a
    # decode branch we want covered.
    try:
        store = winreg.OpenKey(winreg.HKEY_CURRENT_USER, BAGS_KEY)
        index = 0
        known = {bag_id for _, bag_id, _ in rows}
        while True:
            try:
                bid = winreg.EnumKey(store, index)
            except OSError:
                break
            index += 1
            if not bid.isdigit() or int(bid) in known:
                continue
            bag = read_bag(int(bid))
            if not bag:
                continue
            rows.append(("", int(bid), bag))
    except OSError:
        pass

    rows.sort(key=lambda r: (r[0].lower(), r[1]))

    print(f"MRU entries with a bag id : {len(pairs)}")
    print(f"bags resolved to a path   : {len(rows)}")
    print()
    print(f"{'MODE':<10}{'ICON':<6}{'SORT':<22}PATH")
    for path, bag_id, bag in rows[: args.limit]:
        vals = next(iter(bag.values()))
        mode = vals.get("Mode")
        icon = vals.get("IconSize")
        sort = decode_sort(vals.get("Sort", ""))
        sort_txt = ", ".join(f"{s['column']}:{s['direction']}" for s in sort) or "-"
        print(f"{FVM.get(mode, mode)!s:<10}{icon!s:<6}{sort_txt:<22}{path}")

    if args.out:
        os.makedirs(args.out, exist_ok=True)
        # Curate two independent dimensions so the fixture set pins every decode
        # branch: one bag per (view mode, icon size) and one per sort signature.
        by_view, by_sort = {}, {}
        for path, bag_id, bag in rows:
            vals = next(iter(bag.values()))
            sort = decode_sort(vals.get("Sort", ""))
            columns, widths = decode_col_info(vals.get("ColInfo", ""))
            view_key = (vals.get("Mode"), vals.get("IconSize"))
            sort_key = tuple((s["column"] or s["fmtid"], s["direction"]) for s in sort)
            entry = (path, bag_id, bag, vals, sort, columns, widths)
            by_view.setdefault(view_key, entry)
            by_sort.setdefault(sort_key, entry)

        picked, seen = [], set()
        for entry in list(by_view.values()) + list(by_sort.values()):
            key = entry[1]
            if key in seen:
                continue
            seen.add(key)
            picked.append(entry)

        written = 0
        for (path, bag_id, bag, vals, sort, columns, widths) in picked:
            fixture = {
                "path": path,
                "bagId": bag_id,
                "mode": vals.get("Mode"),
                "logicalViewMode": vals.get("LogicalViewMode"),
                "iconSize": vals.get("IconSize"),
                "sort": vals.get("Sort"),
                "colInfo": vals.get("ColInfo"),
                "groupView": vals.get("GroupView"),
                "groupByKeyFmtid": vals.get("GroupByKey:FMTID"),
                "groupByKeyPid": vals.get("GroupByKey:PID"),
                "groupByDirection": vals.get("GroupByDirection"),
                "decodedSort": sort,
                "decodedColumns": columns,
                "decodedColumnWidths": widths,
            }
            safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", path.strip("\\"))[:60] or f"bag_{bag_id}"
            if safe.startswith("."):
                safe = "dot" + safe
            mode = vals.get("Mode")
            icon = vals.get("IconSize")
            sort_sig = "_".join(f"{s['column'] or s['fmtid']}-{s['direction']}" for s in sort) or "nosort"
            name = f"bag{bag_id}_{FVM.get(mode, mode)}_{icon}_{sort_sig}.json"
            with open(os.path.join(args.out, name), "w", encoding="utf-8") as fh:
                json.dump(fixture, fh, indent=2)
            written += 1
        print(f"\ndistinct view signatures : {len(by_view)}")
        print(f"distinct sort signatures: {len(by_sort)}")
        print(f"wrote {written} fixtures to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
