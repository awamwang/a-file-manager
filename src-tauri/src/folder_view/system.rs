// SPDX-License-Identifier: GPL-3.0-or-later
//! ADR 0033 feature 2 — load the OS file manager's per-folder view, read-only.
//!
//! Reading is reliable; WRITING back to Explorer/Finder is fragile (undocumented
//! binary formats + the OS flushes its cache on window close and overwrites us).
//! So this is a one-shot read on open that never writes back.
//!
//! Scope honesty: the AUTHORITATIVE per-folder view lives in undocumented binaries —
//! Windows Shell Bags `Sort`/`Mode`/`ColInfo` (REG_BINARY, reverse-engineered FMTID+PID
//! encoding walked via BagMRU) and macOS `.DS_Store` (a B-tree). The macOS decoder
//! below IS implemented and pinned by six real Finder fixtures; Windows Bags remain
//! deferred until real registry fixtures are captured, so that branch returns `None`.
//! The `folder_view_read_system` command is a thin wrapper defined in `mod.rs` (Tauri
//! resolves a command's generated `__cmd__*` helpers in the module `generate_handler!`
//! references, not across a `pub use`). An absent/unreadable/unknown store always
//! degrades to `None` — the frontend falls back to its global default. The safe,
//! deterministic `desktop.ini` `[ViewState]` text reader remains available for the
//! future Windows combination.

/// Keys AFM cares about from a `desktop.ini [ViewState]` section (all optional).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DesktopViewState {
    pub folder_type: Option<String>,
    pub mode: Option<String>,
    pub vid: Option<String>,
    pub icon_size: Option<String>,
    pub sort: Option<String>,
}

/// Parse a `[ViewState]` section from `desktop.ini` text. Pure + offline-testable.
/// Case-insensitive keys, surrounding quotes trimmed. NOTE: real desktop.ini is often
/// UTF-16-LE; callers that read the file must decode first (see `decode_ini_text`).
pub(crate) fn parse_desktop_ini_view_state(text: &str) -> DesktopViewState {
    let mut state = DesktopViewState::default();
    let mut in_view_state = false;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            in_view_state = line.eq_ignore_ascii_case("[viewstate]");
            continue;
        }
        if !in_view_state {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim().trim_matches('"').trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "foldertype" => state.folder_type = Some(value.to_string()),
            "mode" => state.mode = Some(value.to_string()),
            "vid" => state.vid = Some(value.to_string()),
            "iconsize" => state.icon_size = Some(value.to_string()),
            "sort" => state.sort = Some(value.to_string()),
            _ => {}
        }
    }
    state
}

/// Read + decode a folder's `desktop.ini` `[ViewState]` if present. Missing/locked/
/// undecodable files degrade to `None`. Cross-platform: `desktop.ini` is only written
/// by Explorer, so on macOS this normally returns `None` — harmless.
pub(crate) fn read_desktop_view_state(path: &str) -> Option<DesktopViewState> {
    let ini = std::path::Path::new(path).join("desktop.ini");
    let bytes = std::fs::read(ini).ok()?;
    let text = decode_ini_text(&bytes)?;
    let state = parse_desktop_ini_view_state(&text);
    // Treat an all-empty parse as "no view info".
    let has_any = state.folder_type.is_some()
        || state.mode.is_some()
        || state.vid.is_some()
        || state.icon_size.is_some()
        || state.sort.is_some();
    has_any.then_some(state)
}

/// Decode `desktop.ini` bytes: honour a UTF-16 BOM (the common encoding) else UTF-8.
pub(crate) fn decode_ini_text(bytes: &[u8]) -> Option<String> {
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        let unit = if bytes.starts_with(&[0xFF, 0xFE]) { 0u8 } else { 1u8 };
        let body = &bytes[2..];
        let mut u16s = Vec::with_capacity(body.len() / 2);
        for pair in body.chunks_exact(2) {
            let (lo, hi) = (pair[0], pair[1]);
            let code = if unit == 0 {
                (lo as u16) | ((hi as u16) << 8)
            } else {
                (hi as u16) | ((lo as u16) << 8)
            };
            u16s.push(code);
        }
        String::from_utf16(&u16s).ok()
    } else {
        let text = std::str::from_utf8(bytes).ok()?;
        Some(text.strip_prefix('\u{FEFF}').unwrap_or(text).to_string())
    }
}

// ---------------------------------------------------------------------------
// macOS `.DS_Store` decoder (ADR 0033 feature 2, validated against real fixtures)
// ---------------------------------------------------------------------------
//
// Layout facts (verified against captured Finder files, not guessed):
// - The file starts with `00 00 00 01` + `Bud1`; the buddy allocator's bookkeeping
//   block offset is relative to the byte after that 4-byte alignment header.
// - The `DSDB` directory points at a B-tree whose leaf records are keyed by a
//   UTF-16BE name. Finder stores a folder's view settings in the PARENT's
//   `.DS_Store` under the child's name (and its own under ".").
// - `vstl` (data type `type`) is the view style: `icnv` icon, `Nlsv` list,
//   `clmv` column, `glyv` gallery. It is written when "Always open in … view" is
//   ticked in Finder's View Options.
// - `lsvp`/`lsvC`/`icvp` are binary plists carrying `sortColumn` and a `columns`
//   map whose `ascending` bool carries the direction. Icon view uses
//   `icvp.arrangeBy`; a missing/unknown field stays `None` (never guessed).
// Refs: kaitai-io/kaitai_struct_formats macos/ds_store.ksy, zarvox/ds_store.
// Everything here is READ-ONLY: we never write `.DS_Store` or notify Finder.
//
// The decoder is compiled on EVERY host (not only macOS) so the captured-fixture
// cargo tests can run on any machine; only the macOS branch actually calls it.
// Hence the `cfg_attr(not(target_os = "macos"), allow(dead_code))` on the items
// below — same pattern as `deps_probe.rs`.

use super::store::FolderView;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const DS_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct DsView {
    style: [u8; 4],
    icon_sort: Option<(String, Option<bool>)>,
    list_sort: Option<(String, Option<bool>)>,
    /// Visible Details columns (+ widths) as stored in the plist.
    columns: Option<(Vec<String>, std::collections::BTreeMap<String, u32>)>,
}

#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum PVal {
    Null,
    Bool(bool),
    Int(u64),
    Str(String),
    Dict(Vec<(String, PVal)>),
    Array(Vec<PVal>),
    Other,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl PVal {
    fn get(&self, key: &str) -> Option<&PVal> {
        match self {
            PVal::Dict(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            PVal::Str(s) => Some(s),
            _ => None,
        }
    }
    fn as_bool(&self) -> Option<bool> {
        match self {
            PVal::Bool(v) => Some(*v),
            _ => None,
        }
    }
    fn as_int(&self) -> Option<u64> {
        match self {
            PVal::Int(v) => Some(*v),
            _ => None,
        }
    }
}

/// Finder column identifier -> AFM column id.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn column_id_from_finder(id: &str) -> Option<&'static str> {
    match id {
        "name" => Some("name"),
        "kind" => Some("type"),
        "size" => Some("size"),
        "dateModified" => Some("modified"),
        _ => None,
    }
}

/// The visible Details columns of a Finder folder (id + width).
///
/// Finder stores them in the same `columns` map/array that carries the sort
/// direction: either a dict keyed by the column identifier, or an array of
/// dicts with `identifier` / `width`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn columns_from_plist(
    plist: &PVal,
) -> Option<(Vec<String>, std::collections::BTreeMap<String, u32>)> {
    let cols = plist.get("columns")?;
    let mut columns = Vec::new();
    let mut widths = std::collections::BTreeMap::new();
    let mut push = |id: &str, width: Option<u64>| {
        let Some(afm) = column_id_from_finder(id) else {
            return;
        };
        if !columns.iter().any(|c| c == afm) {
            columns.push(afm.to_string());
        }
        if let Some(w) = width {
            if w > 0 && w <= 2000 {
                widths.insert(afm.to_string(), w as u32);
            }
        }
    };
    match cols {
        PVal::Dict(items) => {
            for (id, value) in items {
                let width = value.get("width").and_then(PVal::as_int);
                push(id, width);
            }
        }
        PVal::Array(items) => {
            for item in items {
                let Some(id) = item.get("identifier").and_then(PVal::as_str) else {
                    continue;
                };
                let width = item.get("width").and_then(PVal::as_int);
                push(id, width);
            }
        }
        _ => return None,
    }
    if columns.is_empty() {
        return None;
    }
    Some((columns, widths))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn be_u32(b: &[u8], o: usize) -> Option<u32> {
    let s = b.get(o..o + 4)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn be_u64(b: &[u8], o: usize) -> Option<u64> {
    let s = b.get(o..o + 8)?;
    Some(u64::from_be_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn uint_at(b: &[u8], o: usize, size: usize) -> Option<u64> {
    if size == 0 || size > 8 || o + size > b.len() {
        return None;
    }
    let mut v = 0u64;
    for &byte in &b[o..o + size] {
        v = (v << 8) | byte as u64;
    }
    Some(v)
}

/// Minimal `bplist00` reader: only the object kinds Finder uses for view settings.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct BinaryPlist<'a> {
    bytes: &'a [u8],
    offsets: Vec<usize>,
    ref_size: usize,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl<'a> BinaryPlist<'a> {
    fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() < 40 || !bytes.starts_with(b"bplist00") {
            return None;
        }
        let trailer = bytes.len() - 32;
        let offset_size = *bytes.get(trailer + 6)? as usize;
        let ref_size = *bytes.get(trailer + 7)? as usize;
        let count = be_u64(bytes, trailer + 8)? as usize;
        let table = be_u64(bytes, trailer + 24)? as usize;
        if count == 0 || count > 4096 || offset_size == 0 || offset_size > 8 || ref_size == 0 || ref_size > 8 {
            return None;
        }
        if table + count * offset_size > bytes.len() {
            return None;
        }
        let offsets = (0..count)
            .map(|i| uint_at(bytes, table + i * offset_size, offset_size).map(|v| v as usize))
            .collect::<Option<Vec<_>>>()?;
        if offsets.iter().any(|&o| o >= trailer) {
            return None;
        }
        Some(Self { bytes, offsets, ref_size })
    }

    fn object(&self, index: usize, depth: usize) -> Option<PVal> {
        if depth > 32 {
            return None;
        }
        let pos = *self.offsets.get(index)?;
        let marker = *self.bytes.get(pos)?;
        let kind = marker >> 4;
        let info = (marker & 0x0f) as usize;
        match kind {
            0 => Some(match marker {
                0x08 => PVal::Bool(false),
                0x09 => PVal::Bool(true),
                0x00 => PVal::Null,
                _ => PVal::Other,
            }),
            1 => {
                let size = 1usize.checked_shl(info as u32)?;
                Some(PVal::Int(uint_at(self.bytes, pos + 1, size)?))
            }
            2 => Some(PVal::Other), // real numbers are irrelevant here
            3 | 4 | 5 | 6 => {
                let (len, start) = self.length(pos, info)?;
                let end = start.checked_add(if kind == 6 { len * 2 } else { len })?;
                let data = self.bytes.get(start..end)?;
                match kind {
                    3 => Some(PVal::Other),                    // date
                    4 => Some(PVal::Other),                    // data
                    5 => Some(PVal::Str(String::from_utf8_lossy(data).into_owned())),
                    _ => {
                        let units = data
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .collect::<Vec<_>>();
                        Some(PVal::Str(String::from_utf16_lossy(&units)))
                    }
                }
            }
            8 | 9 => Some(PVal::Other),
            0xA | 0xC => {
                let (count, mut cursor) = self.count(pos, info)?;
                if count > 4096 {
                    return None;
                }
                let mut items = Vec::with_capacity(count);
                for _ in 0..count {
                    let r = uint_at(self.bytes, cursor, self.ref_size)? as usize;
                    cursor += self.ref_size;
                    items.push(self.object(r, depth + 1)?);
                }
                Some(PVal::Array(items))
            }
            0xD => {
                let (count, mut cursor) = self.count(pos, info)?;
                if count > 4096 {
                    return None;
                }
                let mut keys = Vec::with_capacity(count);
                for _ in 0..count {
                    let r = uint_at(self.bytes, cursor, self.ref_size)? as usize;
                    cursor += self.ref_size;
                    keys.push(r);
                }
                let mut items = Vec::with_capacity(count);
                for key in keys {
                    let r = uint_at(self.bytes, cursor, self.ref_size)? as usize;
                    cursor += self.ref_size;
                    let k = match self.object(key, depth + 1)? {
                        PVal::Str(s) => s,
                        _ => return None,
                    };
                    items.push((k, self.object(r, depth + 1)?));
                }
                Some(PVal::Dict(items))
            }
            _ => Some(PVal::Other),
        }
    }

    fn count(&self, pos: usize, info: usize) -> Option<(usize, usize)> {
        if info != 0x0f {
            return Some((info, pos + 1));
        }
        let marker = *self.bytes.get(pos + 1)?;
        if marker >> 4 != 1 {
            return None;
        }
        let size = 1usize.checked_shl((marker & 0x0f) as u32)?;
        Some((uint_at(self.bytes, pos + 2, size)? as usize, pos + 2 + size))
    }

    fn length(&self, pos: usize, info: usize) -> Option<(usize, usize)> {
        self.count(pos, info)
    }

    fn top(&self) -> Option<PVal> {
        let len = self.bytes.len();
        let top = be_u64(self.bytes, len - 32 + 16)? as usize;
        self.object(top, 0)
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn plist_blob(bytes: &[u8]) -> Option<PVal> {
    let start = bytes.windows(8).position(|w| w == b"bplist00")?;
    BinaryPlist::parse(&bytes[start..])?.top()
}

/// Icon view stores its arrangement in `icvp.arrangeBy` (a string); list-like
/// views store `sortColumn` + a `columns` map with the direction. Both are kept
/// separate because Finder leaves stale records of the other view style behind.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn sort_from_plist(plist: &PVal, icon: bool) -> Option<(String, Option<bool>)> {
    let key = if icon {
        plist.get("arrangeBy").and_then(PVal::as_str).map(str::to_string)
    } else {
        plist.get("sortColumn").and_then(PVal::as_str).map(str::to_string)
    }?;
    let ascending = plist.get("columns").and_then(|cols| match cols {
        PVal::Dict(items) => items
            .iter()
            .find(|(name, _)| name == &key)
            .and_then(|(_, v)| v.get("ascending").and_then(PVal::as_bool).or_else(|| v.as_bool())),
        PVal::Array(items) => items
            .iter()
            .find(|v| v.get("identifier").and_then(PVal::as_str) == Some(&key))
            .and_then(|v| v.get("ascending").and_then(PVal::as_bool)),
        _ => None,
    });
    Some((key, ascending))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn collect_record(view: &mut DsView, kind: &[u8; 4], dtype: &[u8; 4], data: &[u8]) {
    if dtype == b"type" && kind == b"vstl" && data.len() == 4 {
        view.style.copy_from_slice(data);
    } else if dtype == b"blob" && matches!(kind, b"lsvp" | b"lsvP" | b"icvp" | b"lsvC") {
        if let Some(plist) = plist_blob(data) {
            if kind == b"icvp" {
                if view.icon_sort.is_none() {
                    view.icon_sort = sort_from_plist(&plist, true);
                }
            } else if view.list_sort.is_none() || kind == b"lsvp" {
                view.list_sort = sort_from_plist(&plist, false);
            }
            // The column layout lives in the same plist; the list-style record is
            // the one that matches the current view style.
            if view.columns.is_none() && kind != b"icvp" {
                view.columns = columns_from_plist(&plist);
            }
        }
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn walk_ds_node(
    bytes: &[u8],
    blocks: &[usize],
    index: usize,
    target: &str,
    view: &mut DsView,
    depth: usize,
) -> Option<()> {
    if depth > 8 {
        return None;
    }
    let at = *blocks.get(index)?;
    let internal = be_u32(bytes, at)? != 0;
    let count = be_u32(bytes, at + 4)? as usize;
    if count > 1024 {
        return None;
    }
    let mut pos = at + 8;
    for _ in 0..count {
        let child = if internal {
            let c = be_u32(bytes, pos)? as usize;
            pos += 4;
            Some(c)
        } else {
            None
        };
        let name_units = be_u32(bytes, pos)? as usize;
        pos += 4;
        if name_units > 512 {
            return None;
        }
        let name_end = pos.checked_add(name_units * 2)?;
        let units = bytes
            .get(pos..name_end)?
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect::<Vec<_>>();
        let name = String::from_utf16_lossy(&units);
        pos = name_end;
        let kind: [u8; 4] = bytes.get(pos..pos + 4)?.try_into().ok()?;
        pos += 4;
        let dtype: [u8; 4] = bytes.get(pos..pos + 4)?.try_into().ok()?;
        pos += 4;
        let data: &[u8] = match &dtype {
            b"long" | b"shor" => {
                let s = bytes.get(pos..pos + 4)?;
                pos += 4;
                s
            }
            b"bool" => {
                let s = bytes.get(pos..pos + 1)?;
                pos += 1;
                s
            }
            b"type" => {
                let s = bytes.get(pos..pos + 4)?;
                pos += 4;
                s
            }
            b"blob" | b"ustr" => {
                let len = be_u32(bytes, pos)? as usize;
                pos += 4;
                let byte_len = if &dtype == b"ustr" { len * 2 } else { len };
                let s = bytes.get(pos..pos.checked_add(byte_len)?)?;
                pos += byte_len;
                s
            }
            b"comp" | b"dutc" => {
                let s = bytes.get(pos..pos + 8)?;
                pos += 8;
                s
            }
            _ => return None,
        };
        if name == target {
            collect_record(view, &kind, &dtype, data);
        }
        if let Some(child) = child {
            let _ = walk_ds_node(bytes, blocks, child, target, view, depth + 1);
        }
    }
    Some(())
}

/// Decode one named entry of a `.DS_Store` (offline/deterministic — the fixture
/// contract). `None` means "no trustworthy view info", never a guessed value.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_ds_store(bytes: &[u8], entry_name: &str) -> Option<FolderView> {
    if bytes.len() < 64 || bytes.len() > DS_MAX_BYTES {
        return None;
    }
    if bytes[..4] != [0, 0, 0, 1] || &bytes[4..8] != b"Bud1" {
        return None;
    }
    let info = (be_u32(bytes, 8)? as usize).checked_add(4)?; // skip alignment header
    let block_count = be_u32(bytes, info)? as usize;
    if block_count == 0 || block_count > 256 {
        return None;
    }
    let mut blocks = Vec::with_capacity(block_count);
    for i in 0..block_count {
        let raw = be_u32(bytes, info + 8 + i * 4)? as usize;
        let size = 1usize.checked_shl((raw & 0x1f) as u32)?;
        let offset = (raw & !0x1f).checked_add(4)?;
        if size == 0 || offset + size > bytes.len() {
            return None;
        }
        blocks.push(offset);
    }
    // Directory table starts after the 256-entry (1 KiB) block-address array.
    let mut pos = info + 8 + 256 * 4;
    let dirs = be_u32(bytes, pos)? as usize;
    pos += 4;
    if dirs > 64 {
        return None;
    }
    let mut dsdb = None;
    for _ in 0..dirs {
        let len = *bytes.get(pos)? as usize;
        pos += 1;
        let name = bytes.get(pos..pos + len)?;
        pos += len;
        let block = be_u32(bytes, pos)? as usize;
        pos += 4;
        if name == b"DSDB" {
            dsdb = Some(block);
        }
    }
    let tree_at = *blocks.get(dsdb?)?;
    let root = be_u32(bytes, tree_at)? as usize;
    let mut view = DsView {
        style: *b"????",
        icon_sort: None,
        list_sort: None,
        columns: None,
    };
    walk_ds_node(bytes, &blocks, root, entry_name, &mut view, 0)?;
    if view.style == *b"????" {
        return None;
    }
    let (view_mode, canonical_key) = match &view.style {
        b"icnv" => ("iconsLarge", None),
        b"Nlsv" => ("list", Some("list")),
        b"clmv" => ("details", Some("list")),
        b"glyv" => ("content", Some("list")),
        // Finder has no details/tiles equivalent; unknown styles are not guessed.
        _ => return None,
    };
    // Icon view's arrangeBy is authoritative for icons; every other style reads
    // the list-like plist. Stale records from the previous style are ignored.
    let (raw_key, ascending) = if canonical_key.is_none() {
        match view.icon_sort {
            Some((key, asc)) => (Some(key), asc),
            None => (None, None),
        }
    } else {
        match view.list_sort {
            Some((key, asc)) => (Some(key), asc),
            None => (None, None),
        }
    };
    let sort_column = raw_key.as_deref().and_then(|raw| match raw {
        "name" => Some("name"),
        "dateModified" => Some("modified"),
        "kind" => Some("type"),
        "size" => Some("size"),
        _ => None,
    });
    // List-like styles store direction in the plist `columns` map; icon view does
    // not persist a direction bit, so it stays None instead of inventing "asc".
    let sort_direction = if canonical_key.is_some() {
        ascending.map(|asc| if asc { "asc" } else { "desc" })
    } else {
        None
    };
    let (columns, column_widths) = match &view.columns {
        Some((columns, widths)) => (
            Some(columns.clone()),
            if widths.is_empty() {
                None
            } else {
                Some(widths.clone())
            },
        ),
        None => (None, None),
    };
    Some(FolderView {
        view_mode: Some(view_mode.to_string()),
        sort_column: sort_column.map(str::to_string),
        sort_direction: sort_direction.map(str::to_string),
        // The OS view layer carries no grouping (Finder/Explorer grouping is a
        // separate store), so grouping falls through to the lower layers.
        group_by: None,
        group_direction: None,
        // Finder stores the visible Details columns (+ widths) in the same plist
        // as the sort direction.
        columns,
        column_widths,
        ..FolderView::default()
    })
}

/// Read-only system view seam (feature 2). macOS decodes `.DS_Store`; Windows
/// decodes the Explorer "Shell Bags" registry (see `shell_bags.rs`).
pub(crate) fn decode_system_view(path: &str) -> Option<FolderView> {
    #[cfg(target_os = "macos")]
    {
        let folder = std::path::Path::new(path);
        let name = folder.file_name()?.to_str()?;
        // Finder keeps a child folder's view in the parent's `.DS_Store` under the
        // child's name; its own is under "." in the folder's own store.
        if let Some(parent) = folder.parent() {
            if let Ok(bytes) = std::fs::read(parent.join(".DS_Store")) {
                if let Some(view) = parse_ds_store(&bytes, name) {
                    return Some(view);
                }
            }
        }
        if let Ok(bytes) = std::fs::read(folder.join(".DS_Store")) {
            if let Some(view) = parse_ds_store(&bytes, ".") {
                return Some(view);
            }
        }
        None
    }
    #[cfg(windows)]
    {
        super::shell_bags::read_system_view(path)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = path;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_view_state_section_only() {
        let ini = "[.ShellClassInfo]\nIconResource=a.dll,0\n\n[ViewState]\nMode=4\nIconSize=32\nFolderType=Pictures\nVid={1}\n";
        let s = parse_desktop_ini_view_state(ini);
        assert_eq!(s.mode.as_deref(), Some("4"));
        assert_eq!(s.icon_size.as_deref(), Some("32"));
        assert_eq!(s.folder_type.as_deref(), Some("Pictures"));
        assert_eq!(s.vid.as_deref(), Some("{1}"));
    }

    #[test]
    fn quoted_values_are_unquoted_case_insensitive_keys() {
        let s = parse_desktop_ini_view_state("[viewstate]\nFolderType=\"Documents\"\n");
        assert_eq!(s.folder_type.as_deref(), Some("Documents"));
    }

    #[test]
    fn ignores_keys_outside_viewstate_and_comments() {
        let s = parse_desktop_ini_view_state("[ViewState]\n;Mode=1\n;Mode=2\n");
        assert_eq!(s.mode, None);
    }

    #[test]
    fn empty_or_missing_section_yields_defaults() {
        let s = parse_desktop_ini_view_state("");
        assert_eq!(s, DesktopViewState::default());
    }

    // ADR 0025 / 0033: each captured Finder `.DS_Store` is an offline byte→view
    // contract. The files were produced on macOS 15.8.3 by setting the view in
    // Finder (View Options "Always open in …" for `vstl`, View > Sort By for the
    // sort key/direction) and closing the window; the parent store is the fixture.
    const FIXTURES: &[(&str, &str, Option<&str>, Option<&str>)] = &[
        ("icons-name-asc.ds_store", "iconsLarge", Some("name"), None),
        ("list-name-asc.ds_store", "list", Some("name"), Some("asc")),
        ("list-date-desc.ds_store", "list", Some("modified"), Some("desc")),
        ("list-size-desc.ds_store", "list", Some("size"), Some("desc")),
        ("column-size-desc.ds_store", "details", Some("size"), Some("desc")),
        ("gallery-name-asc.ds_store", "content", Some("name"), Some("asc")),
    ];

    #[test]
    fn captured_ds_store_fixtures_decode_to_expected_folder_views() {
        for (file, mode, column, direction) in FIXTURES {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/folder_view/fixtures")
                .join(file);
            let data = std::fs::read(&path).unwrap_or_else(|e| panic!("read {file}: {e}"));
            let view = parse_ds_store(&data, "f1")
                .unwrap_or_else(|| panic!("no view decoded from {file}"));
            assert_eq!(view.view_mode.as_deref(), Some(*mode), "{file} viewMode");
            assert_eq!(view.sort_column.as_deref(), *column, "{file} sortColumn");
            assert_eq!(view.sort_direction.as_deref(), *direction, "{file} sortDirection");
        }
    }

    /// The list-style fixtures also carry the visible Details columns; the icon
    /// fixture does not (Finder only persists them for the list-like views).
    #[test]
    fn captured_ds_store_fixtures_expose_the_visible_columns() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/folder_view/fixtures/list-name-asc.ds_store");
        let data = std::fs::read(&path).unwrap();
        let view = parse_ds_store(&data, "f1").expect("no view decoded");
        let columns = view.columns.expect("no columns decoded");
        assert!(
            columns.contains(&"name".to_string()),
            "the name column is always visible: {columns:?}"
        );
        for id in &columns {
            assert!(
                ["name", "type", "size", "modified"].contains(&id.as_str()),
                "unknown column id decoded: {id}"
            );
        }
    }

    #[test]
    fn malformed_or_unknown_ds_store_degrades_to_none() {
        assert!(parse_ds_store(b"not a ds store", "f1").is_none());
        let mut bytes = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/folder_view/fixtures/icons-name-asc.ds_store"),
        )
        .unwrap();
        assert!(parse_ds_store(&bytes, "no-such-entry").is_none());
        bytes[4] = b'X';
        assert!(parse_ds_store(&bytes, "f1").is_none());
    }

    /// Manual real-FS probe (never part of `npm test`): point at a Finder folder
    /// whose view was just set, and confirm the live decoder agrees with Finder.
    #[test]
    #[ignore = "requires a real macOS Finder folder with a flushed .DS_Store"]
    fn real_mac_directory_decodes_live_store() {
        let dir = std::env::var("AFM_DS_STORE_SAMPLE_DIR")
            .unwrap_or_else(|_| "/Users/wangmeng/Code/a-file-manager/.afm-capture/f1".to_string());
        let view = decode_system_view(&dir).expect("no view decoded from live folder");
        assert!(!view.view_mode.as_deref().unwrap_or_default().is_empty());
    }
}
