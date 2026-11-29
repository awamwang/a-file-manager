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
/// the secondary sorts Explorer keeps around.
pub(crate) fn decode_sort(sort: &[u8]) -> Option<(&'static str, &'static str)> {
    if sort.len() < 20 {
        return None;
    }
    let count = u32::from_le_bytes([sort[16], sort[17], sort[18], sort[19]]) as usize;
    let mut off = 20usize;
    for _ in 0..count {
        if off + 24 > sort.len() {
            return None;
        }
        let fmtid = &sort[off..off + 16];
        let pid = u32::from_le_bytes([
            sort[off + 16],
            sort[off + 17],
            sort[off + 18],
            sort[off + 19],
        ]);
        let direction = u32::from_le_bytes([
            sort[off + 20],
            sort[off + 21],
            sort[off + 22],
            sort[off + 23],
        ]);
        if let (Some(column), Some(dir)) = (
            sort_column_from(fmtid, pid),
            sort_direction_from(direction),
        ) {
            return Some((column, dir));
        }
        off += 24;
    }
    None
}

/// Decode one bag's values into a `FolderView` (mode + sort only).
pub(crate) fn decode_bag_values(
    mode: Option<u32>,
    icon_size: Option<u32>,
    sort: Option<&[u8]>,
) -> Option<FolderView> {
    let view_mode = view_mode_from(mode?, icon_size.unwrap_or(0))?;
    let mut view = FolderView {
        view_mode: Some(view_mode.to_string()),
        ..FolderView::default()
    };
    if let Some(bytes) = sort {
        if let Some((column, direction)) = decode_sort(bytes) {
            view.sort_column = Some(column.to_string());
            view.sort_direction = Some(direction.to_string());
        }
    }
    Some(view)
}

// ---------------------------------------------------------------------------
// Registry access (Windows only)
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, REG_BINARY, REG_DWORD, REG_VALUE_TYPE,
    };

    const BAGS_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\Bags";
    const BAGMRU_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\BagMRU";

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
            return None;
        }
        Some(hkey)
    }

    fn close(hkey: HKEY) {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }

    /// Subkey names of `hkey`.
    fn subkey_names(hkey: HKEY) -> Vec<String> {
        let mut out = Vec::new();
        let mut index = 0u32;
        loop {
            let mut len = 0u32;
            let status = unsafe {
                RegEnumKeyExW(
                    hkey,
                    index,
                    None,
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
            let mut buf = vec![0u16; len as usize + 1];
            let mut len2 = len;
            let status = unsafe {
                RegEnumKeyExW(
                    hkey,
                    index,
                    Some(windows::core::PWSTR(buf.as_mut_ptr())),
                    &mut len2,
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
            let mut name_len = 0u32;
            let mut value_type = 0u32;
            let mut data_len = 0u32;
            let status = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    None,
                    &mut name_len,
                    None,
                    Some(&mut value_type),
                    None,
                    Some(&mut data_len),
                )
            };
            if status != ERROR_SUCCESS {
                break;
            }
            let mut name = vec![0u16; name_len as usize + 1];
            let mut data = vec![0u8; data_len as usize + 2];
            let mut name_len2 = name_len;
            let mut data_len2 = data_len;
            let status = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    Some(windows::core::PWSTR(name.as_mut_ptr())),
                    &mut name_len2,
                    None,
                    Some(&mut value_type),
                    Some(data.as_mut_ptr()),
                    Some(&mut data_len2),
                )
            };
            if status != ERROR_SUCCESS {
                break;
            }
            let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            let name = String::from_utf16_lossy(&name[..end]);
            data.truncate(data_len2 as usize);
            out.push((name, REG_VALUE_TYPE(value_type), data));
            index += 1;
        }
        out
    }

    /// Read one bag's values: `(Mode, IconSize, Sort)`.
    fn read_bag(bag_id: u32) -> Option<(Option<u32>, Option<u32>, Option<Vec<u8>>)> {
        let path = format!("{}\\{}", BAGS_KEY, bag_id);
        let bag = open_key(&path)?;
        let mut result = (None, None, None);
        for family in subkey_names(bag) {
            let fam = match open_key(&format!("{}\\{}", path, family)) {
                Some(k) => k,
                None => continue,
            };
            for vid in subkey_names(fam) {
                let vk = match open_key(&format!("{}\\{}\\{}", path, family, vid)) {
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
                        _ => {}
                    }
                }
                close(vk);
            }
            close(fam);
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
    /// The shell item ends with the *long* file name as a UTF-16 string; the 8.3
    /// short name appears earlier as ASCII. Binary neighbours can decode into
    /// printable-but-not-path characters, so a candidate only counts when every
    /// character is a plausible path character (ASCII letters/digits plus the
    /// usual folder-name punctuation), or a drive root such as `C:\`.
    fn segment_of(blob: &[u8]) -> Option<String> {
        fn runs(blob: &[u8], shift: usize) -> Vec<String> {
            let mut out = Vec::new();
            let mut cur = String::new();
            let mut i = shift;
            while i + 1 < blob.len() {
                let ch = u16::from_le_bytes([blob[i], blob[i + 1]]) as u32;
                if (0x20..0xD800).contains(&ch) {
                    cur.push(char::from_u32(ch).unwrap_or('?'));
                } else {
                    if cur.chars().count() >= 2 {
                        out.push(std::mem::take(&mut cur));
                    } else {
                        cur.clear();
                    }
                }
                i += 2;
            }
            if cur.chars().count() >= 2 {
                out.push(cur);
            }
            out
        }
        fn path_like(run: &str) -> bool {
            if run.len() == 3 && run.ends_with(":\\") && run.as_bytes()[0].is_ascii_alphabetic() {
                return true; // drive root
            }
            run.chars()
                .all(|c| c.is_ascii_alphanumeric() || " ._()[]+-".contains(c))
        }
        let mut best: Option<String> = None;
        for shift in [0usize, 1usize] {
            for run in runs(blob, shift) {
                let trimmed = run.trim_start_matches('/');
                if !path_like(trimmed) {
                    continue;
                }
                if best.as_ref().map(|b| b.len()).unwrap_or(0) < trimmed.len() {
                    best = Some(trimmed.to_string());
                }
            }
        }
        best.filter(|s| s.chars().any(|c| c.is_ascii_alphanumeric()))
    }

    /// Find the bag id Explorer uses for `target` (case-insensitive, `\`-separated).
    ///
    /// Best effort by design: the MRU tree is walked, each node value yields the
    /// child folder name plus the bag id of that child. A candidate matches when
    /// the assembled path equals the target, or when it is a suffix of it. When
    /// more than one candidate matches with the same depth we refuse to guess.
    fn find_bag_for_path(target: &str) -> Option<u32> {
        let want: Vec<String> = target
            .trim_matches(|c| c == '\\' || c == '/')
            .split(|c| c == '\\' || c == '/')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase())
            .collect();
        if want.is_empty() {
            return None;
        }
        let root = open_key(BAGMRU_KEY)?;

        let mut best: Option<(usize, u32)> = None; // (matched components, bag id)
        let mut ambiguous = false;

        fn walk(
            hkey: HKEY,
            prefix: &[String],
            want: &[String],
            best: &mut Option<(usize, u32)>,
            ambiguous: &mut bool,
        ) {
            for (name, vtype, data) in value_bytes(hkey) {
                if vtype != REG_BINARY || data.len() < 4 || name == "MRUListEx" {
                    continue;
                }
                let bag_id = u32::from_le_bytes([
                    data[data.len() - 4],
                    data[data.len() - 3],
                    data[data.len() - 2],
                    data[data.len() - 1],
                ]);
                let Some(segment) = segment_of(&data) else {
                    continue;
                };
                let segment = segment.to_lowercase();
                let mut chain: Vec<String> = prefix.to_vec();
                chain.push(segment);
                // Does the tail of the target match this chain?
                let tail = &want[want.len().saturating_sub(chain.len())..];
                if tail == chain.as_slice() {
                    let depth = chain.len();
                    match best {
                        Some((d, _)) if *d == depth => *ambiguous = true,
                        Some((d, _)) if *d < depth => {
                            *best = Some((depth, bag_id));
                            *ambiguous = false;
                        }
                        _ => {
                            *best = Some((depth, bag_id));
                            *ambiguous = false;
                        }
                    }
                }
            }
            for sub in subkey_names(hkey) {
                let child = match open_key(&format!("{}\\{}", BAGMRU_KEY, sub)) {
                    Some(k) => k,
                    None => continue,
                };
                // The child's own name segment lives in THIS node's value whose
                // name equals the subkey name.
                let mut prefix = prefix.to_vec();
                for (name, vtype, data) in value_bytes(hkey) {
                    if name == sub && vtype == REG_BINARY {
                        if let Some(segment) = segment_of(&data) {
                            prefix.push(segment.to_lowercase());
                        }
                        break;
                    }
                }
                walk(child, &prefix, want, best, ambiguous);
                close(child);
            }
        }

        walk(root, &[], &want, &mut best, &mut ambiguous);
        close(root);
        if ambiguous {
            return None;
        }
        best.map(|(_, id)| id)
    }

    /// Read the system view of `path` from the Windows Shell Bags.
    pub(super) fn read_system_view(path: &str) -> Option<FolderView> {
        let bag_id = find_bag_for_path(path)?;
        let (mode, icon_size, sort) = read_bag(bag_id)?;
        decode_bag_values(mode, icon_size, sort.as_deref())
    }
}

/// Read the system view of `path` from the Windows Shell Bags (read-only).
#[cfg(windows)]
pub(crate) fn read_system_view(path: &str) -> Option<FolderView> {
    win::read_system_view(path)
}

#[cfg(not(windows))]
pub(crate) fn read_system_view(_path: &str) -> Option<FolderView> {
    None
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
        #[serde(default)]
        decoded_sort: Vec<DecodedSort>,
    }

    #[derive(serde::Deserialize)]
    struct DecodedSort {
        column: Option<String>,
        direction: String,
    }

    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/folder_view/fixtures/shell_bags")
    }

    fn load(name: &str) -> BagFixture {
        let text = std::fs::read_to_string(fixtures_dir().join(name)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn sort_bytes(fixture: &BagFixture) -> Option<Vec<u8>> {
        fixture.sort.as_ref().map(|hex| {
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
        let cases = [
            ("bag68_Icon_96_name-asc.json", "iconsLarge", Some("name"), Some("asc")),
            ("bag24_Details_16_name-asc.json", "details", Some("name"), Some("asc")),
            (
                "bag16_Icon_96_modified-desc.json",
                "iconsLarge",
                Some("modified"),
                Some("desc"),
            ),
        ];
        for (file, mode, column, direction) in cases {
            let fixture = load(file);
            let bytes = sort_bytes(&fixture);
            let decoded = decode_bag_values(
                Some(fixture.mode),
                Some(fixture.icon_size),
                bytes.as_deref(),
            )
            .unwrap_or_else(|| panic!("{file} did not decode"));
            assert_eq!(decoded.view_mode.as_deref(), Some(mode), "{file} view mode");
            assert_eq!(decoded.sort_column.as_deref(), column, "{file} sort column");
            assert_eq!(decoded.sort_direction.as_deref(), direction, "{file} sort direction");
            // The capture tool's own expectation must agree with the decoder.
            if let Some(expected) = fixture.decoded_sort.first() {
                assert_eq!(expected.column.as_deref(), column, "{file} captured column");
                assert_eq!(expected.direction, direction.unwrap(), "{file} captured direction");
            }
            // Grouping is never part of the system layer.
            assert_eq!(decoded.group_by, None);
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

    /// Manual live check (never part of `npm test`): point at a folder Explorer has
    /// visited and confirm the registry decode agrees with the Explorer UI.
    #[cfg(windows)]
    #[test]
    #[ignore = "requires a real Windows folder with an Explorer bag"]
    fn real_windows_folder_decodes_live_bag() {
        let dir = std::env::var("AFM_SHELL_BAGS_SAMPLE_DIR")
            .unwrap_or_else(|_| r"C:\Windows\System32".to_string());
        let view = crate::folder_view::shell_bags::read_system_view(&dir)
            .expect("no view decoded from live folder");
        assert!(view.view_mode.is_some());
    }
}
