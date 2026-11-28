// SPDX-License-Identifier: GPL-3.0-or-later
//! ADR 0033 feature 2 — load the OS file manager's per-folder view, read-only.
//!
//! Reading is reliable; WRITING back to Explorer/Finder is fragile (undocumented
//! binary formats + the OS flushes its cache on window close and overwrites us).
//! So this is a one-shot read on open that never writes back.
//!
//! Scope honesty: the AUTHORITATIVE per-folder view lives in undocumented binaries —
//! Windows Shell Bags `Sort`/`Mode`/`ColInfo` (REG_BINARY, reverse-engineered FMTID+PID
//! encoding walked via BagMRU) and macOS `.DS_Store` (a B-tree). Those decoders must be
//! validated against captured fixtures on the real OS before they can be trusted, so
//! they are deliberately NOT implemented here — the `folder_view_read_system` command
//! (a thin wrapper defined in `mod.rs`, because Tauri resolves a command's generated
//! `__cmd__*` helpers in the module `generate_handler!` references, not across a
//! `pub use`) returns `None` (the frontend falls back to global default) rather than
//! shipping a guessed mapping that would mislabel folders. The safe, deterministic piece
//! that IS implemented and unit-tested is the `desktop.ini` `[ViewState]` text reader
//! below, which future work will combine with the binary decoders.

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

/// Frontend seam (feature 2), called by the `folder_view_read_system` command in
/// `mod.rs`. Returns `None` today; this is where the value→`FolderView` mapping goes
/// once the Shell Bags / `.DS_Store` decoders are validated against captured fixtures.
pub(crate) fn decode_system_view(_path: &str) -> Option<super::store::FolderView> {
    // TODO(feature-2): decode Windows Shell Bags (BagMRU walk → per-bag `Mode`/
    //   `LogicalViewMode`/`IconSize` for view mode, `Sort` REG_BINARY FMTID+PID for
    //   sort) and macOS `.DS_Store` (`viewOptions` → style + sortKey + descending).
    //   Both are undocumented → validate against fixtures captured by
    //   `folder_view/probe.rs` on a real machine before mapping any value, so we never
    //   mislabel a folder. Until then the frontend falls back to the global default.
    None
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
}
