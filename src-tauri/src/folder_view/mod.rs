// SPDX-License-Identifier: GPL-3.0-or-later
//! ADR 0033 — per-folder view memory + load system view config.
//!
//! Two opt-in settings live in `settings.json` (`power.perPathOverridesEnabled`
//! as the apply toggle for feature 1, `power.navigatorLoadSystemView` for feature 2),
//! but the per-folder payload itself is a SEPARATE store: `folder-view-memory.json`
//! under the app config dir, keyed by the canonical comparison path. It is NOT a
//! settings key, so it never passes through `settings/sanitize.rs` (which would drop
//! dynamic path keys) and is NOT in the `settings/migrate.rs` ladder.
//!
//! Feature 1 is **active-save**: nothing is written until the user clicks save in the
//! folder's properties view panel, so a fresh install has an empty mapping and an
//! existing `perPathOverridesEnabled=true` never triggers a write.
//!
//! Feature 2 is **read-only** (see `system.rs`). Resolution order in the frontend is
//! memory > system > global; this backend only stores / loads / clears entries.

mod probe;
mod shell_bags;
mod store;
mod system;

pub use store::FolderView;

use store::{clear_entry, read_all_count, read_entry, remove_entry, write_entry};
use tauri::{AppHandle, Manager};

fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|err| format!("Failed to resolve app config dir: {err}"))
}

/// Persist the current view for `path` into the per-folder mapping (feature 1 save).
/// Keyed by the canonical comparison path so renames/moves orphan the old entry rather
/// than colliding. Unwritable config dir → `Err` (frontend fails open, never blocks nav).
#[tauri::command]
pub fn folder_view_save(app: AppHandle, path: String, view: FolderView) -> Result<(), String> {
    let dir = config_dir(&app)?;
    write_entry(&dir, &path, &view)
}

/// Load the saved view for `path`, if any (feature 1 apply). Best-effort: an unreadable
/// or malformed store degrades to `Ok(None)` so navigation never breaks.
#[tauri::command]
pub fn folder_view_load(app: AppHandle, path: String) -> Result<Option<FolderView>, String> {
    let dir = config_dir(&app)?;
    Ok(read_entry(&dir, &path).unwrap_or(None))
}

/// Remove one folder's memory entry, or the whole store when `path` is `None`.
/// Returns the number of entries remaining after the operation.
#[tauri::command]
pub fn folder_view_clear(app: AppHandle, path: Option<String>) -> Result<usize, String> {
    let dir = config_dir(&app)?;
    match path {
        Some(p) => {
            remove_entry(&dir, &p)?;
            Ok(read_all_count(&dir).unwrap_or(0))
        }
        None => clear_entry(&dir),
    }
}

/// How many folders are remembered. Backs the panel's "clear all" affordance, which
/// must show the blast radius before asking for confirmation. A missing store reads as
/// `0` (nothing has been saved yet) rather than an error.
#[tauri::command]
pub fn folder_view_count(app: AppHandle) -> Result<usize, String> {
    let dir = config_dir(&app)?;
    Ok(read_all_count(&dir).unwrap_or(0))
}

/// Frontend seam (feature 2): read the OS file manager's stored view for `path`.
/// macOS decodes `.DS_Store`; Windows decodes Shell Bags, subject to the build gate in
/// `shell_bags.rs`. Anything unreadable, unsupported or ambiguous returns `None` and the
/// frontend falls back to the global default. Strictly read-only: nothing is written
/// back to Finder/Explorer.
/// NOTE: this `#[tauri::command]` must be defined in THIS module (not `system.rs`) —
/// `generate_handler!` resolves the macro's generated `__cmd__*` sibling in the
/// referenced module, and a `pub use` re-export from a submodule does not carry those
/// helper items.
#[tauri::command]
pub fn folder_view_read_system(path: String) -> Result<Option<FolderView>, String> {
    Ok(system::decode_system_view(&path))
}

/// Dev/diagnostic fixture capture for feature 2 (see `probe.rs`). Thin wrapper so the
/// `#[tauri::command]` helper items land in this module; never called on the nav path.
#[tauri::command]
pub fn folder_view_probe_system(path: String) -> probe::SystemProbe {
    probe::probe_system_view(path)
}

#[cfg(test)]
mod tests {
    use super::store::*;
    use serde_json::json;

    fn sample() -> FolderView {
        FolderView {
            view_mode: Some("iconsLarge".to_string()),
            sort_column: Some("modified".to_string()),
            sort_direction: Some("desc".to_string()),
            group_by: Some("type".to_string()),
            group_direction: Some("asc".to_string()),
            ..FolderView::default()
        }
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "afm-folder-view-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn save_then_load_round_trips_under_canonical_key() {
        let dir = temp_dir("roundtrip");
        // Canonicalization is host-OS based: use an absolute path form this host
        // actually normalizes, otherwise the two keys are legitimately different.
        #[cfg(windows)]
        let (saved, mixed) = (r"C:\Projects\Mixed", r"c:/projects/mixed");
        #[cfg(not(windows))]
        let (saved, mixed) = ("/tmp/Projects/Mixed", "/tmp/Projects/Mixed/");
        write_entry(&dir, saved, &sample()).unwrap();
        // Different casing / separators must hit the same canonical entry.
        let loaded = read_entry(&dir, mixed).unwrap();
        assert_eq!(
            loaded.as_ref().and_then(|v| v.view_mode.clone()).as_deref(),
            Some("iconsLarge")
        );
        assert_eq!(
            loaded.as_ref().and_then(|v| v.sort_direction.clone()).as_deref(),
            Some("desc")
        );
        assert_eq!(
            loaded.as_ref().and_then(|v| v.group_by.clone()).as_deref(),
            Some("type")
        );
        assert_eq!(
            loaded.as_ref().and_then(|v| v.group_direction.clone()).as_deref(),
            Some("asc")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_entry_drops_only_the_named_path() {
        let dir = temp_dir("remove");
        write_entry(&dir, r"C:\A", &sample()).unwrap();
        write_entry(&dir, r"C:\B", &sample()).unwrap();
        remove_entry(&dir, r"C:\A").unwrap();
        assert_eq!(read_entry(&dir, r"C:\A").unwrap(), None);
        assert!(read_entry(&dir, r"C:\B").unwrap().is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The count behind the panel's "clear all" affordance: tracks writes and removals,
    /// and a store that has never been written reads as `0` rather than an error.
    #[test]
    fn read_all_count_tracks_entries_and_missing_store() {
        let dir = temp_dir("count");
        assert_eq!(read_all_count(&dir).unwrap(), 0);
        write_entry(&dir, r"C:\C1", &sample()).unwrap();
        write_entry(&dir, r"C:\C2", &sample()).unwrap();
        assert_eq!(read_all_count(&dir).unwrap(), 2);
        remove_entry(&dir, r"C:\C1").unwrap();
        assert_eq!(read_all_count(&dir).unwrap(), 1);
        assert_eq!(clear_entry(&dir).unwrap(), 0);
        assert_eq!(read_all_count(&dir).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_store_reads_as_none() {
        let dir = temp_dir("missing");
        assert_eq!(read_entry(&dir, r"C:\Nope").unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn malformed_store_degrades_to_none_not_error() {
        let dir = temp_dir("malformed");
        std::fs::write(folder_view_path(&dir), "{{not json".as_bytes()).unwrap();
        assert!(read_entry(&dir, r"C:\X").unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn store_is_valid_json_after_save() {
        let dir = temp_dir("validjson");
        write_entry(&dir, r"C:\V", &sample()).unwrap();
        let text = std::fs::read_to_string(folder_view_path(&dir)).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["version"], json!(FOLDER_VIEW_STORE_VERSION));
        assert_eq!(parsed["entries"].as_object().map(|m| m.len()), Some(1));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A "reset" entry carries ONLY the grouping marker: view mode + sort are
    /// omitted so the folder keeps following the global defaults.
    #[test]
    fn reset_entry_keeps_only_the_grouping_marker() {
        let dir = temp_dir("reset");
        let reset = FolderView {
            view_mode: None,
            sort_column: None,
            sort_direction: None,
            group_by: Some("none".to_string()),
            group_direction: Some("asc".to_string()),
            ..FolderView::default()
        };
        write_entry(&dir, r"C:\Reset", &reset).unwrap();
        let loaded = read_entry(&dir, r"C:\Reset").unwrap().expect("entry exists");
        assert_eq!(loaded.view_mode, None);
        assert_eq!(loaded.sort_column, None);
        assert_eq!(loaded.sort_direction, None);
        assert_eq!(loaded.group_by.as_deref(), Some("none"));
        assert_eq!(loaded.group_direction.as_deref(), Some("asc"));

        // The stored JSON must not carry empty view mode / sort keys.
        let text = std::fs::read_to_string(folder_view_path(&dir)).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        let entries = parsed["entries"].as_object().expect("entries map");
        let entry = entries.values().next().expect("one entry");
        assert!(entry.get("viewMode").is_none(), "reset omits viewMode");
        assert!(entry.get("sortColumn").is_none(), "reset omits sortColumn");
        assert_eq!(entry["groupBy"], json!("none"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The saved type filter is part of the folder view: categories +
    /// specific extensions survive a store round-trip, and an explicitly EMPTY
    /// selection is serialized as `[]` — that is what tells "saved: show
    /// everything" apart from "entry predates the filter" (`None`, key absent).
    #[test]
    fn saved_type_filter_round_trips_and_keeps_an_explicit_empty() {
        let dir = temp_dir("filter");
        let filtered = FolderView {
            view_mode: Some("details".to_string()),
            filter_categories: Some(vec!["image".to_string(), "video".to_string()]),
            filter_extensions: Some(vec!["png".to_string(), "mp4".to_string()]),
            ..FolderView::default()
        };
        write_entry(&dir, r"C:\Filtered", &filtered).unwrap();
        let loaded = read_entry(&dir, r"C:\Filtered").unwrap().expect("entry");
        assert_eq!(
            loaded.filter_categories.as_deref(),
            Some(&["image".to_string(), "video".to_string()][..])
        );
        assert_eq!(
            loaded.filter_extensions.as_deref(),
            Some(&["png".to_string(), "mp4".to_string()][..])
        );

        let cleared = FolderView {
            filter_categories: Some(Vec::new()),
            filter_extensions: Some(Vec::new()),
            ..FolderView::default()
        };
        write_entry(&dir, r"C:\Cleared", &cleared).unwrap();
        let loaded = read_entry(&dir, r"C:\Cleared").unwrap().expect("entry");
        assert_eq!(loaded.filter_categories.as_deref(), Some(&[][..]));

        // On disk: the explicit empty stays, and an entry without a filter keeps
        // the key out entirely (that `None` is what the frontend reads as
        // "leave the live selection alone").
        write_entry(&dir, r"C:\Plain", &FolderView::default()).unwrap();
        let text = std::fs::read_to_string(folder_view_path(&dir)).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        let entries = parsed["entries"].as_object().expect("entries map");
        assert_eq!(entries.len(), 3);
        let with_filter = entries
            .values()
            .filter(|entry| entry.get("filterCategories").is_some())
            .count();
        assert_eq!(with_filter, 2, "saved filters are serialized");
        let without_filter = entries
            .values()
            .filter(|entry| entry.get("filterCategories").is_none())
            .count();
        assert_eq!(without_filter, 1, "the plain entry omits the filter keys");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Hidden-item visibility rides along with the folder view and round-trips;
    /// an entry that omits it (including reset entries) serializes no key so the
    /// folder keeps following the global `core.showHidden` default.
    #[test]
    fn show_hidden_round_trips_and_is_omitted_when_unset() {
        let dir = temp_dir("show-hidden");
        let shown = FolderView {
            show_hidden: Some(true),
            ..FolderView::default()
        };
        write_entry(&dir, r"C:\Shown", &shown).unwrap();
        let loaded = read_entry(&dir, r"C:\Shown").unwrap().expect("entry");
        assert_eq!(loaded.show_hidden, Some(true));

        let hidden = FolderView {
            show_hidden: Some(false),
            ..FolderView::default()
        };
        write_entry(&dir, r"C:\Hidden", &hidden).unwrap();
        let loaded = read_entry(&dir, r"C:\Hidden").unwrap().expect("entry");
        assert_eq!(loaded.show_hidden, Some(false), "explicit false is kept");

        write_entry(&dir, r"C:\Plain", &FolderView::default()).unwrap();
        let text = std::fs::read_to_string(folder_view_path(&dir)).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        let entries = parsed["entries"].as_object().expect("entries map");
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries
                .values()
                .filter(|entry| entry.get("showHidden").is_some())
                .count(),
            2,
            "only entries that saved the flag carry showHidden",
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
