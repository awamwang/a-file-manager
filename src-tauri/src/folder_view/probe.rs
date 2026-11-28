// SPDX-License-Identifier: GPL-3.0-or-later
//! ADR 0033 feature 2 — SYSTEM VIEW CONFIG PROBE (fixture capture).
//!
//! The authoritative per-folder view lives in two UNDOCUMENTED binary stores:
//! - Windows: Shell Bags (`HKCU\...\Shell\Bags` + the `BagMRU` tree that maps a
//!   path → bag id; each bag holds `Mode`/`LogicalViewMode`/`IconSize` REG_DWORDS
//!   and a `Sort`/`ColInfo` REG_BINARY with a reverse-engineered FMTID+PID layout).
//! - macOS: the folder's `.DS_Store` (a B-tree of per-directory `viewOptions`).
//!
//! Decoding those safely requires REAL captured fixtures (we must not guess a byte
//! layout and then mislabel a user's folders). This module is the probing capability:
//! it dumps the parts that are cheap/safe to capture so fixtures can be collected on a
//! real machine, then handed to the (still TODO) decoders in `system.rs`.
//!
//! It is deliberately diagnostic-only: the frontend's open-a-folder path does NOT call
//! it. A developer runs it (dev console / a one-off invoke) against a folder whose
//! view they configured in the OS, and records the result as the decode fixture.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use std::fs;
use std::path::Path;

use super::system::read_desktop_view_state;

/// Cap `.DS_Store` head capture so the fixture stays small; full files are usually a few
/// KiB. 64 KiB covers typical folders; bump if a capture needs more.
const DS_STORE_CAPTURE_LIMIT: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopIniProbe {
    /// Whether `desktop.ini` exists (Windows writes `[ViewState]` here).
    pub exists: bool,
    pub folder_type: Option<String>,
    pub mode: Option<String>,
    pub vid: Option<String>,
    pub icon_size: Option<String>,
    pub sort: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DsStoreProbe {
    pub exists: bool,
    pub byte_len: u64,
    /// base64 of the first `DS_STORE_CAPTURE_LIMIT` bytes — the fixture for the parser.
    pub head_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemProbe {
    pub platform: String,
    /// Always false today — true only once `system.rs` can return a decoded view.
    pub decoders_ready: bool,
    pub desktop_ini: Option<DesktopIniProbe>,
    pub ds_store: Option<DsStoreProbe>,
    /// Human-readable pointers for whoever is capturing the fixture.
    pub notes: Vec<String>,
}

fn probe_desktop_ini(path: &str) -> DesktopIniProbe {
    let exists = Path::new(path).join("desktop.ini").exists();
    let state = exists.then(|| read_desktop_view_state(path)).flatten();
    DesktopIniProbe {
        exists,
        folder_type: state.as_ref().and_then(|s| s.folder_type.clone()),
        mode: state.as_ref().and_then(|s| s.mode.clone()),
        vid: state.as_ref().and_then(|s| s.vid.clone()),
        icon_size: state.as_ref().and_then(|s| s.icon_size.clone()),
        sort: state.as_ref().and_then(|s| s.sort.clone()),
    }
}

/// Read the folder's `.DS_Store` head bytes (macOS only). Non-mac → `None`.
fn probe_ds_store(path: &str) -> Option<DsStoreProbe> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let file = Path::new(path).join(".DS_Store");
    let meta = fs::metadata(&file).ok()?;
    let bytes = fs::read(&file).ok()?;
    let head = if bytes.is_empty() {
        None
    } else {
        let take = bytes.len().min(DS_STORE_CAPTURE_LIMIT);
        Some(B64.encode(&bytes[..take]))
    };
    Some(DsStoreProbe {
        exists: true,
        byte_len: meta.len(),
        head_base64: head,
    })
}

/// Capture raw OS view configuration for `path` so a fixture can be recorded for the
/// feature-2 decoders. Safe + read-only; never called on the normal navigation path.
/// The `#[tauri::command]` wrapper lives in `mod.rs` — Tauri's generated `__cmd__*`
/// helper items are resolved in the module `generate_handler!` references, so a command
/// re-exported from a submodule via `pub use` would not resolve.
pub(crate) fn probe_system_view(path: String) -> SystemProbe {
    let mut notes = vec![
        "Feature 2 decoding is deferred: capture raw bytes here, validate the layout, \
         then implement the decoders in folder_view::system::decode_system_view."
            .to_string(),
    ];
    if cfg!(windows) {
        notes.push(
            "Windows: the authoritative per-folder view is in Shell Bags, not desktop.ini. \
             TODO: walk HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\Bags \
             + BagMRU to find this folder's bag id, then dump that bag's Mode/LogicalViewMode/IconSize/Sort/ColInfo \
             bytes. desktop.ini [ViewState] above is the folder-local hint when present."
                .to_string(),
        );
    }
    if cfg!(target_os = "macos") {
        notes.push(
            "macOS: dsStore.headBase64 is the fixture for the .DS_Store B-tree parser. \
             Set the desired view in Finder, close the window so Finder flushes it, then \
             capture here and record the expected viewMode/sort so the parser can be pinned."
                .to_string(),
        );
    }
    SystemProbe {
        platform: std::env::consts::OS.to_string(),
        decoders_ready: false,
        desktop_ini: Some(probe_desktop_ini(&path)),
        ds_store: probe_ds_store(&path),
        notes,
    }
}
