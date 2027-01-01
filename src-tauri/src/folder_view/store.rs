// SPDX-License-Identifier: GPL-3.0-or-later
//! `folder-view-memory.json` — the per-folder view store (ADR 0033 feature 1).
//!
//! Independent of `settings.json`: it has its own tiny version field, its keys are
//! dynamic canonical paths (so it must never go through `settings/sanitize.rs`), and
//! it is written atomically. Every read degrades to `None`/empty rather than erroring,
//! because a corrupt memory file must never block navigation.

use crate::paths::normalize_path_for_comparison;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Bumped only when the on-disk shape changes; independent of SETTINGS_SCHEMA_VERSION.
pub const FOLDER_VIEW_STORE_VERSION: u32 = 1;

/// A folder's resolved view. v1 persists view mode + sort + grouping (ADR 0033 D4,
/// grouping added per product follow-up); the `#[serde]` field names are camelCase to
/// mirror the frontend `FolderView` contract. Every field is optional so a memory
/// entry written before grouping existed still loads (it simply carries no group),
/// and so a "reset" entry can omit view mode + sort and let the folder fall back
/// to the global defaults dynamically.
///
/// `icon_size` / `columns` / `column_widths` (2026-11-29) carry the per-folder
/// icon size and the Details column layout. They are optional: `None` means
/// "follow the global view mode / the default column set".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_column: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_direction: Option<String>,
    /// Icon edge length in pixels (Explorer stores 16/32/48/96/256).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_size: Option<u32>,
    /// Visible Details columns, in display order (`name`/`type`/`size`/`modified`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
    /// Per-column width in pixels, keyed by column id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_widths: Option<BTreeMap<String, u32>>,
    /// Saved type-filter categories (folder/image/video/...). An EMPTY list is a
    /// real saved value ("show everything"); `None` means the entry predates the
    /// filter, so applying it leaves the live selection alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_categories: Option<Vec<String>>,
    /// Saved specific-extension refinements of the type filter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_extensions: Option<Vec<String>>,
    /// Whether hidden items are listed in this folder. `None` means the entry
    /// does not own the flag, so the folder follows the global `core.showHidden`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_hidden: Option<bool>,
}

impl Default for FolderView {
    fn default() -> Self {
        FolderView {
            view_mode: None,
            sort_column: None,
            sort_direction: None,
            group_by: None,
            group_direction: None,
            icon_size: None,
            columns: None,
            column_widths: None,
            filter_categories: None,
            filter_extensions: None,
            show_hidden: None,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct StoreDoc {
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, FolderView>,
}

impl StoreDoc {
    fn empty() -> Self {
        Self {
            version: FOLDER_VIEW_STORE_VERSION,
            entries: BTreeMap::new(),
        }
    }
}

pub fn folder_view_path(config_dir: &Path) -> PathBuf {
    config_dir.join("folder-view-memory.json")
}

fn key_for(path: &str) -> String {
    normalize_path_for_comparison(path)
}

/// Parse the store; any read/parse problem yields an empty doc (never `Err`) so the
/// caller can still write a fresh file over a damaged one.
fn load_doc(path: &Path) -> StoreDoc {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(_) => return StoreDoc::empty(),
    };
    match serde_json::from_str::<StoreDoc>(&text) {
        Ok(doc) => doc,
        Err(_) => StoreDoc::empty(),
    }
}

/// Atomic write: serialize → temp sibling → rename. Same-dir temp keeps the rename
/// within one volume so it stays atomic.
fn save_doc(path: &Path, doc: &StoreDoc) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create folder-view dir: {err}"))?;
    }
    let text = serde_json::to_string_pretty(doc)
        .map_err(|err| format!("Failed to serialize folder view store: {err}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|err| format!("Failed to write folder view store: {err}"))?;
    fs::rename(&tmp, path).map_err(|err| format!("Failed to commit folder view store: {err}"))?;
    Ok(())
}

/// Read the raw entry map (used by `clear` accounting + tests). Missing/corrupt → empty.
pub fn read_map(path: &Path) -> Result<BTreeMap<String, FolderView>, String> {
    Ok(load_doc(path).entries)
}

pub fn read_all_count(config_dir: &Path) -> Result<usize, String> {
    Ok(read_map(&folder_view_path(config_dir))?.len())
}

pub fn read_entry(
    config_dir: &Path,
    path: &str,
) -> Result<Option<FolderView>, String> {
    let key = key_for(path);
    if key.is_empty() {
        return Ok(None);
    }
    Ok(load_doc(&folder_view_path(config_dir)).entries.remove(&key))
}

pub fn write_entry(config_dir: &Path, path: &str, view: &FolderView) -> Result<(), String> {
    let key = key_for(path);
    if key.is_empty() {
        return Err("Cannot store a folder view for an empty path".to_string());
    }
    let file = folder_view_path(config_dir);
    let mut doc = load_doc(&file);
    doc.version = FOLDER_VIEW_STORE_VERSION;
    doc.entries.insert(key, view.clone());
    save_doc(&file, &doc)
}

pub fn remove_entry(config_dir: &Path, path: &str) -> Result<(), String> {
    let key = key_for(path);
    let file = folder_view_path(config_dir);
    let mut doc = load_doc(&file);
    if doc.entries.remove(&key).is_some() {
        save_doc(&file, &doc)?;
    }
    Ok(())
}

pub fn clear_entry(config_dir: &Path) -> Result<usize, String> {
    let file = folder_view_path(config_dir);
    if file.exists() {
        fs::remove_file(&file).map_err(|err| format!("Failed to clear folder view store: {err}"))?;
    }
    Ok(0)
}
