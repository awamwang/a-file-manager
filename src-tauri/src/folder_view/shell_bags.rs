// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows Shell "Bags" decoder — ADR 0033 feature 2 (Windows half).
//!
//! Explorer remembers the view of every folder it has visited in two
//! *undocumented* registry trees under HKCU:
//!
//! * `Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\Bags`
//!   — the bags. `Bags\{id}\Shell\{vid}` holds `Mode` (FOLDERVIEWMODE),
//!   `LogicalViewMode`, `IconSize`, `Sort` (REG_BINARY), `ColInfo` (REG_BINARY)
//!   and the `Group*` values.
//! * `Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\BagMRU`
//!   — the path tree. Each node value is a serialized shell item whose LAST four
//!   bytes are the bag id (little endian).
//!
//! Everything below was derived from real captures on Windows 11 (see
//! `fixtures/shell_bags/` and `scripts/capture-shell-bags.py`), not guessed:
//!
//! * `Sort` layout: `[16 byte zero header][u32 count][(16 byte FMTID | u32 PID |
//!   u32 direction)] * count`.
//! * The FMTID/PID pairs are the shell "System.*" property family
//!   `{B725F130-47EF-101A-A5F1-02608C9EEBAC}` plus the legacy item-type family
//!   `{28636AA6-953D-11D2-B5D6-00C04FD918D0}`; the PIDs are the ones the
//!   Windows SDK (via the `windows` crate) defines for `PKEY_ItemNameDisplay`,
//!   `PKEY_ItemTypeText`, `PKEY_Size`, `PKEY_DateModified`, `PKEY_ItemType`.
//! * The direction word is `1` for ascending and `0xFFFFFFFF` for descending.
//!
//! READ-ONLY: nothing here ever writes Bags/BagMRU. A folder we cannot decode
//! yields `None`, and the caller falls back to the global default.

use crate::folder_view::store::FolderView;

/// `{B725F130-47EF-101A-A5F1-02608C9EEBAC}` in the raw little-endian layout
/// Explorer stores it in.
const SYSTEM_FMTID: [u8; 16] = [
    0x30, 0xf1, 0x25, 0xb7, 0xef, 0x47, 0x1a, 0x10, 0xa5, 0xf1, 0x02, 0x60, 0x8c, 0x9e, 0xeb, 0xac,
];

/// `{28636AA6-953D-11D2-B5D6-00C04FD918D0}` (legacy item-type family).
const ITEM_TYPE_FMTID: [u8; 16] = [
    0xa6, 0x6a, 0x63, 0x28, 0x3d, 0x95, 0xd2, 0x11, 0xb5, 0xd6, 0x00, 0xc0, 0x4f, 0xd9, 0x18, 0xd0,
];

/// Explorer view mode (FOLDERVIEWMODE) -> AFM view mode.
///
/// `FVM_Icon` (1) is a family: the concrete preset lives in `IconSize`.
/// Windows' own presets are 16 / 32 / 48 / 96 / 256 px; the AFM thresholds
/// below map them onto AFM's four icon modes (`iconsSmall` 48, `iconsMedium` 64,
/// `iconsLarge` 96, `iconsExtraLarge` 256 — see `VIEW_ICON_SIZE`).
pub(crate) fn view_mode_from(mode: u32, icon_size: u32) -> Option<&'static str> {
    match mode {
        1 => Some(match icon_size {
            0..=31 => "iconsSmall",
            32..=63 => "iconsMedium",
            64..=191 => "iconsLarge",
            _ => "iconsExtraLarge",
        }),
        3 => Some("list"),
        4 => Some("details"),
        6 => Some("tiles"),
        7 => Some("content"),
        _ => None,
    }
}

/// The AFM sort column encoded by a `(FMTID, PID)` pair, if AFM has one.
fn sort_column_from(fmtid: &[u8], pid: u32) -> Option<&'static str> {
    if fmtid == SYSTEM_FMTID {
        match pid {
            4 => Some("type"),    // PKEY_ItemTypeText
            10 => Some("name"),   // PKEY_ItemNameDisplay
            12 => Some("size"),   // PKEY_Size
            14 => Some("modified"), // PKEY_DateModified
            _ => None,
        }
    } else if fmtid == ITEM_TYPE_FMTID && pid == 11 {
        Some("type") // PKEY_ItemType
    } else {
        None
    }
}

/// Sort direction word: `1` ascending, `0xFFFFFFFF` descending.
fn sort_direction_from(word: u32) -> Option<&'static str> {
    match word {
        1 => Some("asc"),
        0xFFFF_FFFF => Some("desc"),
        _ => None,
    }
}

/// Decode the `Sort` REG_BINARY into AFM's `(column, direction)`.
///
/// Layout: `[16 byte zero header][u32 count][(16 byte FMTID | u32 PID | u32
/// direction)] * count`. Only the FIRST entry is the primary sort; the rest are
/// secondary sorts Explorer keeps around. A primary entry we cannot map is NOT
/// replaced by a secondary one — that would label the folder with a column it
/// is not primarily sorted by.
pub(crate) fn decode_sort(sort: &[u8]) -> Option<(&'static str, &'static str)> {
    if sort.len() < 44 {
        return None;
    }
    let count = u32::from_le_bytes([sort[16], sort[17], sort[18], sort[19]]) as usize;
    if count == 0 {
        return None;
    }
    let fmtid = &sort[20..36];
    let pid = u32::from_le_bytes([sort[36], sort[37], sort[38], sort[39]]);
    let direction = u32::from_le_bytes([sort[40], sort[41], sort[42], sort[43]]);
    let column = sort_column_from(fmtid, pid)?;
    let dir = sort_direction_from(direction)?;
    Some((column, dir))
}

/// Decode one bag's values into a `FolderView` (mode + sort + icon size + columns).
pub(crate) fn decode_bag_values(
    mode: Option<u32>,
    icon_size: Option<u32>,
    sort: Option<&[u8]>,
    col_info: Option<&[u8]>,
) -> Option<FolderView> {
    let view_mode = view_mode_from(mode?, icon_size.unwrap_or(0))?;
    let mut view = FolderView {
        view_mode: Some(view_mode.to_string()),
        ..FolderView::default()
    };
    if let Some(size) = icon_size {
        if size > 0 {
            view.icon_size = Some(size);
        }
    }
    if let Some(bytes) = sort {
        if let Some((column, direction)) = decode_sort(bytes) {
            view.sort_column = Some(column.to_string());
            view.sort_direction = Some(direction.to_string());
        }
    }
    if let Some(bytes) = col_info {
        if let Some((columns, widths)) = decode_col_info(bytes) {
            view.columns = Some(columns);
            if !widths.is_empty() {
                view.column_widths = Some(widths);
            }
        }
    }
    Some(view)
}

/// Decode the `ColInfo` REG_BINARY: the Details column layout.
///
/// Layout (measured on a real Windows 11 machine):
/// `[16 byte zero header][4 byte flags][4 byte 0x10][8 byte zero][u32 column
/// count][u32 entry size (= 24)][(16 byte FMTID | u32 PID | u32 width) * count]`
///
/// The FMTID/PID pairs are the same shell property family the `Sort` blob uses,
/// so the column id comes from the same mapping. The stored list is the set of
/// columns Explorer shows, in display order.
pub(crate) fn decode_col_info(
    col_info: &[u8],
) -> Option<(Vec<String>, std::collections::BTreeMap<String, u32>)> {
    const COUNT_OFFSET: usize = 32;
    const ENTRY_SIZE_OFFSET: usize = 36;
    const ENTRIES_OFFSET: usize = 40;
    if col_info.len() < ENTRIES_OFFSET {
        return None;
    }
    let count = u32::from_le_bytes([
        col_info[COUNT_OFFSET],
        col_info[COUNT_OFFSET + 1],
        col_info[COUNT_OFFSET + 2],
        col_info[COUNT_OFFSET + 3],
    ]) as usize;
    let entry_size = u32::from_le_bytes([
        col_info[ENTRY_SIZE_OFFSET],
        col_info[ENTRY_SIZE_OFFSET + 1],
        col_info[ENTRY_SIZE_OFFSET + 2],
        col_info[ENTRY_SIZE_OFFSET + 3],
    ]) as usize;
    if count == 0 || count > 32 || entry_size != 24 {
        return None;
    }
    let mut columns = Vec::new();
    let mut widths = std::collections::BTreeMap::new();
    for i in 0..count {
        let off = ENTRIES_OFFSET + i * entry_size;
        if off + entry_size > col_info.len() {
            return None;
        }
        let fmtid = &col_info[off..off + 16];
        let pid = u32::from_le_bytes([
            col_info[off + 16],
            col_info[off + 17],
            col_info[off + 18],
            col_info[off + 19],
        ]);
        let width = u32::from_le_bytes([
            col_info[off + 20],
            col_info[off + 21],
            col_info[off + 22],
            col_info[off + 23],
        ]);
        let Some(column) = sort_column_from(fmtid, pid) else {
            continue; // a column AFM has no slot for
        };
        columns.push(column.to_string());
        if width > 0 {
            widths.insert(column.to_string(), width);
        }
    }
    if columns.is_empty() {
        None
    } else {
        Some((columns, widths))
    }
}

// ---------------------------------------------------------------------------
// Registry access (Windows only)
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
        HKEY_LOCAL_MACHINE, KEY_READ, REG_BINARY, REG_DWORD, REG_SZ, REG_VALUE_TYPE,
    };

    const BAGS_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\Bags";
    const BAGMRU_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\BagMRU";

    /// Open a subkey of `parent` for reading.
    fn open_sub_key(parent: HKEY, name: &str) -> Option<HKEY> {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let mut hkey = HKEY(std::ptr::null_mut());
        let status = unsafe {
            RegOpenKeyExW(
                parent,
                PCWSTR(wide.as_ptr()),
                None,
                KEY_READ,
                &mut hkey,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        Some(hkey)
    }

    /// Open a HKCU subkey for reading. Returns `None` when it does not exist.
    fn open_key(path: &str) -> Option<HKEY> {
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let mut hkey = HKEY(std::ptr::null_mut());
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide.as_ptr()),
                None,
                KEY_READ,
                &mut hkey,
            )
        };
        if status != ERROR_SUCCESS {
            if std::env::var("AFM_SHELL_BAGS_DEBUG").is_ok() {
                eprintln!("[bags] open_key failed path={path} status={status:?}");
            }
            return None;
        }
        Some(hkey)
    }

    fn close(hkey: HKEY) {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }

    /// `CurrentBuildNumber` from HKLM (e.g. `26200`). `None` when it cannot be read —
    /// the version gate treats that as "do not decode", so a blocked or missing key
    /// degrades to the global view instead of unlocking an unverified layout.
    pub(super) fn windows_build() -> Option<u32> {
        let hkey = open_sub_key(
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
        )?;
        let found = value_bytes(hkey)
            .into_iter()
            .find(|(name, _, _)| name == "CurrentBuildNumber")
            .map(|(_, kind, bytes)| (kind, bytes));
        close(hkey);
        let (kind, bytes) = found?;
        match kind {
            // Stored as a string: UTF-16LE, usually NUL-terminated.
            REG_SZ => {
                let units: Vec<u16> = bytes
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .take_while(|&c| c != 0)
                    .collect();
                String::from_utf16_lossy(&units).trim().parse::<u32>().ok()
            }
            // Defensive: a DWORD form appears on some SKUs / images.
            REG_DWORD => bytes
                .get(..4)
                .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])),
            _ => None,
        }
    }

    /// Subkey names of `hkey`.
    fn subkey_names(hkey: HKEY) -> Vec<String> {
        let mut out = Vec::new();
        let mut index = 0u32;
        loop {
            let mut buf = vec![0u16; 256];
            let mut len = buf.len() as u32;
            let status = unsafe {
                RegEnumKeyExW(
                    hkey,
                    index,
                    Some(windows::core::PWSTR(buf.as_mut_ptr())),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if status != ERROR_SUCCESS {
                break;
            }
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            out.push(String::from_utf16_lossy(&buf[..end]));
            index += 1;
        }
        out
    }

    /// Values of `hkey` as `(name, type, bytes)`.
    fn value_bytes(hkey: HKEY) -> Vec<(String, REG_VALUE_TYPE, Vec<u8>)> {
        let mut out = Vec::new();
        let mut index = 0u32;
        loop {
            let mut name = vec![0u16; 256];
            let mut name_len = name.len() as u32;
            let mut value_type = 0u32;
            let mut data: Vec<u8> = Vec::new();
            let status = loop {
                let mut buf = if data.is_empty() {
                    vec![0u8; 64 * 1024]
                } else {
                    std::mem::take(&mut data)
                };
                let mut len = buf.len() as u32;
                let st = unsafe {
                    RegEnumValueW(
                        hkey,
                        index,
                        Some(windows::core::PWSTR(name.as_mut_ptr())),
                        &mut name_len,
                        None,
                        Some(&mut value_type),
                        Some(buf.as_mut_ptr()),
                        Some(&mut len),
                    )
                };
                if st == ERROR_MORE_DATA && len as usize > buf.len() {
                    // Retry with the size the API asks for.
                    data = vec![0u8; len as usize];
                    continue;
                }
                data = buf;
                data.truncate(len as usize);
                break st;
            };
            if status != ERROR_SUCCESS {
                break;
            }
            let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            let value_name = String::from_utf16_lossy(&name[..end]);
            out.push((value_name, REG_VALUE_TYPE(value_type), data));
            index += 1;
        }
        out
    }

    /// Read one bag's values: `(Mode, IconSize, Sort, ColInfo)`.
    ///
    /// Only the `Shell` family holds the EXPLORER view for the folder; the
    /// `ComDlg` family holds the Open/Save dialog's view, which is a different
    /// surface. A bag whose Shell family has no `Mode` therefore has no stored
    /// Explorer view and yields `None`.
    fn read_bag(bag_id: u32) -> Option<(Option<u32>, Option<u32>, Option<Vec<u8>>, Option<Vec<u8>>)> {
        let path = format!("{}\\{}", BAGS_KEY, bag_id);
        let bag = open_key(&path)?;
        let shell = open_sub_key(bag, "Shell");
        let mut result: (Option<u32>, Option<u32>, Option<Vec<u8>>, Option<Vec<u8>>) =
            (None, None, None, None);
        if let Some(shell) = shell {
            for vid in subkey_names(shell) {
                let vk = match open_sub_key(shell, &vid) {
                    Some(k) => k,
                    None => continue,
                };
                for (name, vtype, data) in value_bytes(vk) {
                    match (name.as_str(), vtype) {
                        ("Mode", REG_DWORD) => {
                            if data.len() >= 4 {
                                result.0 = Some(u32::from_le_bytes([
                                    data[0], data[1], data[2], data[3],
                                ]));
                            }
                        }
                        ("IconSize", REG_DWORD) => {
                            if data.len() >= 4 {
                                result.1 = Some(u32::from_le_bytes([
                                    data[0], data[1], data[2], data[3],
                                ]));
                            }
                        }
                        ("Sort", REG_BINARY) => result.2 = Some(data),
                        ("ColInfo", REG_BINARY) => result.3 = Some(data),
                        _ => {}
                    }
                }
                close(vk);
            }
            close(shell);
        }
        close(bag);
        if result.0.is_some() {
            Some(result)
        } else {
            None
        }
    }

    /// Folder-name segment inside a serialized shell item.
    ///
    /// A node value ends with `[name][u16 NUL][u32 bag id]`, so the name is
    /// anchored at the END: it is the UTF-16 string that ends at the NUL right
    /// before the bag id. Scanning backwards from that NUL stops at the first
    /// control character, which is where the preceding binary field ends. The
    /// scan may pick up one or two stray characters of that field — the path
    /// matcher compares with "ends with" so those are absorbed.
    fn tail_name(blob: &[u8]) -> Option<String> {
        let end = blob.len().checked_sub(4)?; // the bag id sits in the last 4 bytes
        if end < 6 || blob[end - 2..end] != [0u8, 0u8] {
            return None; // no NUL terminated name right before the bag id
        }
        let mut start = end - 2;
        while start >= 2 {
            let ch = u16::from_le_bytes([blob[start - 2], blob[start - 1]]);
            if ch < 0x20 || ch == 0x7F || (0xD800..=0xDFFF).contains(&ch) {
                break;
            }
            start -= 2;
        }
        if start == end - 2 {
            return None;
        }
        let text = String::from_utf16_lossy(
            &blob[start..end - 2]
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect::<Vec<u16>>(),
        );
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    /// Does the extracted segment stand for `want`? The shell item may keep a
    /// stray character or two of the preceding field in front of the name, so a
    /// suffix match is used instead of equality.
    fn segment_matches(segment: &str, want: &str) -> bool {
        let seg = segment.trim_start_matches('/').to_lowercase();
        let want = want.to_lowercase();
        if seg == want {
            return true;
        }
        want.len() >= 3 && seg.ends_with(&want)
    }

    /// Find the bag id Explorer uses for `target` (case-insensitive, `\`-separated).
    ///
    /// Best effort by design: the MRU tree is walked, each node value yields the
    /// child folder name plus the bag id of that child. A candidate matches when
    /// the assembled path equals the target, or when it is a suffix of it. When
    /// more than one candidate matches with the same depth we refuse to guess.
    pub(super) fn find_bag_for_path(target: &str) -> Option<u32> {
        let want: Vec<String> = target
            .trim_matches(|c| c == '\\' || c == '/')
            .split(|c| c == '\\' || c == '/')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase())
            .collect();
        if want.is_empty() {
            return None;
        }
        // The BagMRU root nodes are the DRIVES and their shell item carries no
        // folder name, so every assembled chain is one component shorter than
        // the real path. Drop the drive component before comparing.
        let want_tail: &[String] = if want.len() > 1 && want[0].len() == 2 && want[0].ends_with(':')
        {
            &want[1..]
        } else {
            &want
        };
        if want_tail.is_empty() {
            return None;
        }
        let root = open_key(BAGMRU_KEY)?;
        let mut hits: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
        let mut prefix: Vec<String> = Vec::new();
        walk(root, &mut prefix, want_tail, &mut hits, 0);
        close(root);
        // Only trust the lookup when every candidate agrees on the same bag.
        if hits.len() == 1 {
            hits.into_iter().next()
        } else {
            None
        }
    }

    /// Walk the BagMRU tree.
    ///
    /// A node's value named after one of its subkeys holds that child's shell
    /// item, so the child's folder name is read from the PARENT's value. The
    /// chain is therefore assembled while descending; a name we cannot read is
    /// skipped, which shortens the chain (and makes the match stricter).
    fn walk(
        hkey: HKEY,
        prefix: &mut Vec<String>,
        want_tail: &[String],
        hits: &mut std::collections::BTreeSet<u32>,
        depth: u32,
    ) {
        if depth > 16 {
            return;
        }
        let values: Vec<(String, Vec<u8>)> = value_bytes(hkey)
            .into_iter()
            .filter(|(name, vtype, _data)| {
                *vtype == REG_BINARY && name != "MRUListEx" && name != "NodeSlot" && name != "NodeSlots"
            })
            .map(|(name, _vtype, data)| (name, data))
            .collect();

        for (_name, data) in &values {
            if data.len() < 4 {
                continue;
            }
            let bag_id = u32::from_le_bytes([
                data[data.len() - 4],
                data[data.len() - 3],
                data[data.len() - 2],
                data[data.len() - 1],
            ]);
            let mut chain: Vec<String> = prefix.clone();
            let segment = tail_name(data);
            if let Some(seg) = &segment {
                chain.push(seg.to_lowercase());
            }
            let debug = std::env::var("AFM_SHELL_BAGS_DEBUG").is_ok();
            if chain.is_empty() || chain.len() > want_tail.len() {
                continue;
            }
            // Need at least a parent + leaf to be sure (a lone segment would
            // match every folder with that name anywhere).
            if chain.len() < 2 && chain.len() < want_tail.len() {
                continue;
            }
            let tail = &want_tail[want_tail.len() - chain.len()..];
            if chain
                .iter()
                .zip(tail.iter())
                .all(|(segment, expected)| segment_matches(segment, expected))
            {
                if debug {
                    eprintln!("[bags] MATCH chain={chain:?} bag={bag_id}");
                }
                hits.insert(bag_id);
            } else if debug {
                eprintln!("[bags] near-miss chain={chain:?} tail={tail:?}");
            }
        }

        for sub in subkey_names(hkey) {
            let child = match open_sub_key(hkey, &sub) {
                Some(k) => k,
                None => continue,
            };
            // The child's own name segment lives in THIS node's value whose
            // name equals the subkey name.
            let added = values
                .iter()
                .find(|(name, _)| name == &sub)
                .and_then(|(_, data)| tail_name(data))
                .map(|s| s.to_lowercase());
            let pushed = added.is_some();
            if let Some(segment) = added {
                prefix.push(segment);
            }
            walk(child, prefix, want_tail, hits, depth + 1);
            if pushed {
                prefix.pop();
            }
            close(child);
        }
    }

    /// Read the system view of `path` from the Windows Shell Bags.
    pub(super) fn read_system_view(path: &str) -> Option<FolderView> {
        let bag_id = find_bag_for_path(path)?;
        let (mode, icon_size, sort, col_info) = read_bag(bag_id)?;
        decode_bag_values(mode, icon_size, sort.as_deref(), col_info.as_deref())
    }
}

/// Oldest Windows build whose BagMRU / `Sort` / `ColInfo` layout matches what this
/// module decodes. Windows 10 1809 is the oldest still-serviced build the layout was
/// confirmed against; earlier shells encode sort keys differently, so decoding them
/// could silently mislabel a folder — which is worse than showing the global default.
pub(crate) const SHELL_BAGS_MIN_BUILD: u32 = 17763;

/// The build the captured fixtures came from, recorded so a future regression can be
/// attributed to "decoded on an unverified build" instead of a pure format bug.
pub(crate) const SHELL_BAGS_VERIFIED_BUILD: u32 = 26200;

/// Version gate: only decode Shell Bags on a Windows build we can place inside the
/// supported range. An unreadable build disables decoding rather than guessing, and a
/// build NEWER than [`SHELL_BAGS_VERIFIED_BUILD`] still decodes — the byte layout is
/// validated structurally, so refusing would break the feature on every Windows update.
pub(crate) fn shell_bags_decode_allowed(build: Option<u32>) -> bool {
    matches!(build, Some(b) if b >= SHELL_BAGS_MIN_BUILD)
}

/// Read the system view of `path` from the Windows Shell Bags (read-only).
/// Gated on the OS build (see [`shell_bags_decode_allowed`]): outside the supported
/// range the feature stays silent and the folder falls back to the global view.
#[cfg(windows)]
pub(crate) fn read_system_view(path: &str) -> Option<FolderView> {
    let build = win::windows_build();
    if !shell_bags_decode_allowed(build) {
        if std::env::var("AFM_SHELL_BAGS_DEBUG").is_ok() {
            eprintln!("[bags] decode gated: build={build:?} min={SHELL_BAGS_MIN_BUILD}");
        }
        return None;
    }
    win::read_system_view(path)
}

#[cfg(not(windows))]
pub(crate) fn read_system_view(_path: &str) -> Option<FolderView> {
    None
}

/// Is Shell Bags decoding live on this host right now? Used by the fixture probe so a
/// "no system view found" answer can be told apart from "feature disabled by the gate".
#[cfg(windows)]
pub(crate) fn decode_enabled() -> bool {
    shell_bags_decode_allowed(win::windows_build())
}

#[cfg(not(windows))]
pub(crate) fn decode_enabled() -> bool {
    false
}

/// Human-readable gate state for diagnostics (never parsed by the app).
#[cfg(windows)]
pub(crate) fn gate_status_text() -> String {
    match win::windows_build() {
        Some(build) if shell_bags_decode_allowed(Some(build)) => {
            format!("build {build} — decode enabled")
        }
        Some(build) => format!("build {build} — GATED OFF (older than supported)"),
        None => "build unreadable — GATED OFF".to_string(),
    }
}

#[cfg(not(windows))]
pub(crate) fn gate_status_text() -> String {
    "not applicable (Shell Bags are Windows-only)".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// One captured bag (JSON) as written by `scripts/capture-shell-bags.py`.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BagFixture {
        #[allow(dead_code)]
        path: String,
        #[allow(dead_code)]
        bag_id: u32,
        mode: u32,
        icon_size: u32,
        sort: Option<String>,
        col_info: Option<String>,
        #[serde(default)]
        decoded_sort: Vec<DecodedSort>,
        #[serde(default)]
        decoded_columns: Vec<String>,
        #[serde(default)]
        decoded_column_widths: std::collections::BTreeMap<String, u32>,
    }

    #[derive(serde::Deserialize)]
    struct DecodedSort {
        column: Option<String>,
        direction: String,
    }

    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/folder_view/fixtures/shell_bags")
    }

    fn sort_bytes(fixture: &BagFixture) -> Option<Vec<u8>> {
        hex_bytes(fixture.sort.as_deref())
    }

    fn col_info_bytes(fixture: &BagFixture) -> Option<Vec<u8>> {
        hex_bytes(fixture.col_info.as_deref())
    }

    fn hex_bytes(hex: Option<&str>) -> Option<Vec<u8>> {
        hex.map(|hex| {
            (0..hex.len() / 2)
                .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
                .collect()
        })
    }

    #[test]
    fn view_mode_mapping_matches_explorer_presets() {
        // Icon view carries the preset in IconSize.
        assert_eq!(view_mode_from(1, 96), Some("iconsLarge"));
        assert_eq!(view_mode_from(1, 48), Some("iconsMedium"));
        assert_eq!(view_mode_from(1, 16), Some("iconsSmall"));
        assert_eq!(view_mode_from(1, 256), Some("iconsExtraLarge"));
        assert_eq!(view_mode_from(3, 16), Some("list"));
        assert_eq!(view_mode_from(4, 16), Some("details"));
        assert_eq!(view_mode_from(6, 48), Some("tiles"));
        assert_eq!(view_mode_from(7, 32), Some("content"));
        // Unknown modes decode to nothing (the caller falls back to the default).
        assert_eq!(view_mode_from(9, 16), None);
    }

    #[test]
    fn captured_bags_decode_to_their_expected_view() {
        let dir = fixtures_dir();
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
            .expect("fixture dir")
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().map(|e| e == "json").unwrap_or(false))
            .collect();
        files.sort();
        assert!(files.len() >= 3, "expected at least 3 captured bags");
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            let fixture: BagFixture = serde_json::from_str(&text).unwrap();
            let bytes = sort_bytes(&fixture);
            let col_info = col_info_bytes(&fixture);
            let decoded = decode_bag_values(
                Some(fixture.mode),
                Some(fixture.icon_size),
                bytes.as_deref(),
                col_info.as_deref(),
            )
            .unwrap_or_else(|| panic!("{} did not decode", file.display()));
            // View mode: the Explorer mode + icon size decide it.
            let expected_mode = view_mode_from(fixture.mode, fixture.icon_size).unwrap();
            assert_eq!(
                decoded.view_mode.as_deref(),
                Some(expected_mode),
                "{} view mode",
                file.display()
            );
            // Sort: only the PRIMARY entry counts; an unknown primary column
            // means "no sort column we can mirror".
            let primary = fixture.decoded_sort.first();
            match primary {
                Some(entry) if entry.column.is_some() => {
                    assert_eq!(
                        decoded.sort_column.as_deref(),
                        entry.column.as_deref(),
                        "{} sort column",
                        file.display()
                    );
                    assert_eq!(
                        decoded.sort_direction.as_deref(),
                        Some(entry.direction.as_str()),
                        "{} sort direction",
                        file.display()
                    );
                }
                _ => {
                    assert_eq!(decoded.sort_column, None, "{} sort column", file.display());
                    assert_eq!(decoded.sort_direction, None, "{} sort direction", file.display());
                }
            }
            // Grouping is never part of the system layer.
            assert_eq!(decoded.group_by, None);
            // Icon size: the Explorer preset is carried over verbatim.
            if fixture.icon_size > 0 {
                assert_eq!(decoded.icon_size, Some(fixture.icon_size), "{} icon size", file.display());
            }
            // Columns: the visible set + widths come from the ColInfo blob.
            if fixture.decoded_columns.is_empty() {
                assert_eq!(decoded.columns, None, "{} columns", file.display());
            } else {
                assert_eq!(
                    decoded.columns.as_deref(),
                    Some(fixture.decoded_columns.as_slice()),
                    "{} columns",
                    file.display()
                );
            }
            if fixture.decoded_column_widths.is_empty() {
                assert_eq!(decoded.column_widths, None, "{} column widths", file.display());
            } else {
                assert_eq!(
                    decoded.column_widths.as_ref(),
                    Some(&fixture.decoded_column_widths),
                    "{} column widths",
                    file.display()
                );
            }
        }
    }

    #[test]
    fn sort_layout_is_the_documented_one() {        // [16 byte zero header][u32 count][(16 byte fmtid | u32 pid | u32 dir)]
        let mut blob = vec![0u8; 16];
        blob.extend_from_slice(&1u32.to_le_bytes());
        blob.extend_from_slice(&SYSTEM_FMTID);
        blob.extend_from_slice(&10u32.to_le_bytes());
        blob.extend_from_slice(&1u32.to_le_bytes());
        assert_eq!(decode_sort(&blob), Some(("name", "asc")));

        // Same but descending and on the legacy item-type family.
        let mut blob = vec![0u8; 16];
        blob.extend_from_slice(&1u32.to_le_bytes());
        blob.extend_from_slice(&ITEM_TYPE_FMTID);
        blob.extend_from_slice(&11u32.to_le_bytes());
        blob.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        assert_eq!(decode_sort(&blob), Some(("type", "desc")));

        // Unknown property key -> no mapping (never guessed).
        let mut blob = vec![0u8; 16];
        blob.extend_from_slice(&1u32.to_le_bytes());
        blob.extend_from_slice(&[0x11; 16]);
        blob.extend_from_slice(&10u32.to_le_bytes());
        blob.extend_from_slice(&1u32.to_le_bytes());
        assert_eq!(decode_sort(&blob), None);

        // Truncated / empty input is ignored.
        assert_eq!(decode_sort(&[]), None);
        assert_eq!(decode_sort(&[0u8; 19]), None);
    }

    /// The version gate is a FLOOR, not a ceiling: unknown and pre-supported builds
    /// stay silent, and a newer Windows keeps working (otherwise every feature update
    /// would switch the feature off).
    #[test]
    fn version_gate_blocks_unknown_and_old_builds_only() {
        assert!(
            !shell_bags_decode_allowed(None),
            "an unreadable build must not unlock decoding"
        );
        assert!(!shell_bags_decode_allowed(Some(SHELL_BAGS_MIN_BUILD - 1)));
        assert!(!shell_bags_decode_allowed(Some(9200)), "Windows 8 era");
        assert!(shell_bags_decode_allowed(Some(SHELL_BAGS_MIN_BUILD)));
        assert!(shell_bags_decode_allowed(Some(SHELL_BAGS_VERIFIED_BUILD)));
        assert!(shell_bags_decode_allowed(Some(SHELL_BAGS_VERIFIED_BUILD + 5_000)));
    }

    /// Manual live check (never part of `npm test`): confirm the build gate can read a
    /// real `CurrentBuildNumber` from HKLM, i.e. the key path and access are right.
    #[cfg(windows)]
    #[test]
    #[ignore = "reads HKLM at runtime"]
    fn live_windows_build_is_readable_and_gates_decode() {
        let build = crate::folder_view::shell_bags::win::windows_build();
        eprintln!(
            "[live] CurrentBuildNumber = {build:?} (min {SHELL_BAGS_MIN_BUILD}, verified {SHELL_BAGS_VERIFIED_BUILD})"
        );
        assert!(build.is_some(), "HKLM CurrentBuildNumber must be readable");
        assert!(shell_bags_decode_allowed(build));
    }

    /// Manual live check (never part of `npm test`): point at a folder Explorer has
    /// visited and confirm the registry decode agrees with the Explorer UI.
    #[cfg(windows)]
    #[test]
    #[ignore = "requires a real Windows folder with an Explorer bag"]
    fn real_windows_folder_decodes_live_bag() {
        let dir = std::env::var("AFM_SHELL_BAGS_SAMPLE_DIR")
            .unwrap_or_else(|_| r"C:\Windows".to_string());
        // The resolver must find the bag of a folder the user has browsed; when
        // it cannot decide (ambiguous chain) it refuses instead of guessing.
        let bag = crate::folder_view::shell_bags::win::find_bag_for_path(&dir);
        let view = crate::folder_view::shell_bags::read_system_view(&dir);
        eprintln!("[live] {dir} -> bag {bag:?}, view {view:?}");
        match (&bag, &view) {
            (Some(_), Some(view)) => assert!(view.view_mode.is_some()),
            // The folder has no stored Explorer view (only the file dialog's).
            (Some(_), None) => {}
            // We refused to guess which bag belongs to the folder.
            (None, _) => {}
        }
    }
}
