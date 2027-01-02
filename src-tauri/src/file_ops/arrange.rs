// SPDX-License-Identifier: GPL-3.0-or-later
//! Quick Tools arrange kernel (ADR 0046): folder flatten (in-place) and the
//! batch undo for flatten / prefix-merge operations.
//!
//! The frontend owns the interaction (conflict dialogs, editable previews) and
//! hands this module a fully resolved plan; the kernel executes real moves
//! through `safe_io`, removes the directories that became empty, and returns
//! the committed `changes` + removed directories so the frontend can record a
//! single undo entry for the whole batch.

use super::*;
use serde::{Deserialize, Serialize};

/// Hard ceiling for the flatten depth limit (mirrors `MAX_DRILL_DEPTH`).
pub const MAX_FLATTEN_DEPTH: u32 = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlattenScanItem {
    pub folder: String,
    pub source: String,
    pub name: String,
    pub parent_name: String,
    /// Relative depth from the source folder root: a file directly in the root
    /// is depth 0 (never a candidate); a file in an immediate subfolder is 1.
    pub depth: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlattenFolderStat {
    pub folder: String,
    pub file_count: usize,
    pub dir_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FlattenScan {
    pub folders: Vec<FlattenFolderStat>,
    pub items: Vec<FlattenScanItem>,
    /// Directories whose whole subtree consists of candidate files, deepest
    /// first. `flatten_apply` tries `remove_dir` on each (non-empty → ignored),
    /// so skipped / replaced conflicts simply keep their directory alive.
    pub removable_dirs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlattenOp {
    pub source: String,
    pub dest: String,
    #[serde(default)]
    pub replace: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FlattenApplyResult {
    pub ok: bool,
    pub paths: Vec<String>,
    pub changes: Vec<TransferChange>,
    pub removed_dirs: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArrangeUndoMove {
    /// Where the entry currently lives (the post-operation path).
    pub current: String,
    /// Where the entry lived before the operation (original directory + name).
    pub original: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ArrangeUndoResult {
    pub ok: bool,
    /// Committed move-backs (`from` = current path, `to` = original path).
    pub changes: Vec<TransferChange>,
    pub error: Option<String>,
}

/// `None` (absent) and `Some(0)` both mean "no depth limit"; values above the
/// ceiling are clamped (the UI only offers 1..=5).
pub fn normalize_depth_limit(depth_limit: Option<u32>) -> Option<u32> {
    match depth_limit {
        None | Some(0) => None,
        Some(limit) => Some(limit.min(MAX_FLATTEN_DEPTH)),
    }
}

fn is_plain_dir(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => meta.file_type().is_dir() && !meta.file_type().is_symlink() && !is_reparse_point(path),
        Err(_) => false,
    }
}

struct ScanState<'a> {
    folder_text: String,
    limit: Option<u32>,
    items: Vec<FlattenScanItem>,
    removable: Vec<String>,
    scanned_dirs: &'a mut usize,
}

/// Walk `dir` at `level` (root folder = 0). Returns `(has_candidate, has_untouched)`:
/// - `has_candidate`: at least one candidate file lives in this subtree;
/// - `has_untouched`: something that will stay right here after the operation
///   (an ineligible file, an out-of-scope subfolder, an empty folder, or an
///   unreadable entry). A directory with candidates and no untouched content is
///   removable once its candidates are lifted out.
fn scan_dir(dir: &Path, level: u32, state: &mut ScanState<'_>) -> (bool, bool) {
    let Ok(read) = fs::read_dir(dir) else {
        return (false, true);
    };
    let mut entries: Vec<PathBuf> = read
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .collect();
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    let mut has_candidate = false;
    let mut has_untouched = false;
    for path in entries {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            has_untouched = true;
            continue;
        };
        let file_type = meta.file_type();
        let is_real_dir = file_type.is_dir() && !file_type.is_symlink() && !is_reparse_point(&path);
        if is_real_dir {
            let child_level = level + 1;
            let descend = state.limit.map_or(true, |limit| child_level <= limit);
            if !descend {
                // Out-of-scope subfolder stays put → its parent cannot become empty.
                has_untouched = true;
                continue;
            }
            *state.scanned_dirs += 1;
            let (child_candidate, child_untouched) = scan_dir(&path, child_level, state);
            if child_untouched || !child_candidate {
                // Contains something that stays (or is simply empty) → not removed.
                has_untouched = true;
            } else {
                // Every descendant is a candidate: it empties out once they move.
                state.removable.push(display_path(&path));
                has_candidate = true;
            }
        } else {
            let eligible = level >= 1 && state.limit.map_or(true, |limit| level <= limit);
            if !eligible {
                has_untouched = true;
                continue;
            }
            let name = path
                .file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default();
            // Direct parent name: the folder that directly contains this entry.
            let parent_name = path
                .parent()
                .and_then(|parent| parent.file_name())
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default();
            state.items.push(FlattenScanItem {
                folder: state.folder_text.clone(),
                source: display_path(&path),
                name,
                parent_name,
                depth: level,
            });
            has_candidate = true;
        }
    }
    (has_candidate, has_untouched)
}

fn flatten_scan_blocking(folders: &[String], depth_limit: Option<u32>) -> Result<FlattenScan, String> {
    let limit = normalize_depth_limit(depth_limit);
    let mut scan = FlattenScan::default();
    let mut seen: Vec<String> = Vec::new();
    for folder in folders {
        let trimmed = folder.trim();
        if trimmed.is_empty() {
            continue;
        }
        assert_os_path(trimmed)?;
        let key = trimmed.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        let root = Path::new(trimmed);
        if !is_plain_dir(root) {
            // Not a plain directory (missing, symlink/junction) → skip silently
            // (never follow links); the dialog lists what was scanned.
            continue;
        }
        seen.push(key);
        let mut scanned_dirs = 0usize;
        let mut state = ScanState {
            folder_text: display_path(root),
            limit,
            items: Vec::new(),
            removable: Vec::new(),
            scanned_dirs: &mut scanned_dirs,
        };
        let _ = scan_dir(root, 0, &mut state);
        scan.folders.push(FlattenFolderStat {
            folder: display_path(root),
            file_count: state.items.len(),
            dir_count: state.removable.len(),
        });
        scan.items.extend(state.items);
        scan.removable_dirs.extend(state.removable);
    }
    Ok(scan)
}

fn flatten_apply_blocking(ops: &[FlattenOp], removable_dirs: &[String]) -> FlattenApplyResult {
    let mut result = FlattenApplyResult {
        ok: true,
        ..Default::default()
    };
    for op in ops {
        let outcome = (|| -> Result<TransferChange, String> {
            assert_os_path(&op.source)?;
            assert_os_path(&op.dest)?;
            let src = ensure_existing(&op.source)?;
            let dest = PathBuf::from(op.dest.trim());
            if dest == src {
                return Err("Source and destination are the same path".to_string());
            }
            if !dest.is_absolute() || dest.file_name().is_none() {
                return Err(format!("Invalid destination path: {}", op.dest));
            }
            let parent = dest
                .parent()
                .ok_or_else(|| "Destination has no parent".to_string())?;
            if !parent.is_dir() {
                return Err(format!("Destination folder is missing: {}", display_path(parent)));
            }
            if src.is_dir() && is_descendant_or_same(&src, parent) {
                return Err("Cannot move a folder into itself".to_string());
            }
            safe_io::safe_move_entry(&src, &dest, op.replace)?;
            Ok(TransferChange::new(&src, &dest, true, op.replace))
        })();
        match outcome {
            Ok(change) => {
                result.paths.push(change.to.clone());
                result.changes.push(change);
            }
            Err(error) => {
                result.ok = false;
                result.error = Some(error);
                return result;
            }
        }
    }
    // Remove the directories that actually became empty (deepest first). A
    // skipped / kept-both conflict leaves a file behind → remove_dir fails and
    // the directory (and its ancestors) stay.
    let mut candidates: Vec<PathBuf> = removable_dirs
        .iter()
        .map(|dir| PathBuf::from(dir.trim()))
        .filter(|dir| assert_os_path(&dir.to_string_lossy()).is_ok())
        .collect();
    candidates.sort_by_key(|dir| std::cmp::Reverse(dir.components().count()));
    for dir in candidates {
        if is_plain_dir(&dir) && fs::remove_dir(&dir).is_ok() {
            result.removed_dirs.push(display_path(&dir));
        }
    }
    result
}

fn arrange_undo_blocking(
    moves: &[ArrangeUndoMove],
    created_dirs: &[String],
    removed_dirs: &[String],
) -> ArrangeUndoResult {
    let mut result = ArrangeUndoResult {
        ok: true,
        ..Default::default()
    };
    // Reverse order: the last move is undone first.
    for item in moves.iter().rev() {
        let outcome = (|| -> Result<TransferChange, String> {
            assert_os_path(&item.current)?;
            assert_os_path(&item.original)?;
            let from = ensure_existing(&item.current)?;
            let to = PathBuf::from(item.original.trim());
            if !to.is_absolute() || to.file_name().is_none() {
                return Err("Expected absolute original paths".to_string());
            }
            move_to_vacant_path(&from, &to)?;
            Ok(TransferChange::new(&from, &to, true, false))
        })();
        match outcome {
            Ok(change) => result.changes.push(change),
            Err(error) => {
                // Partial restore: the caller keeps the remaining moves in the
                // undo record; directories are left untouched on failure.
                result.ok = false;
                result.error = Some(error);
                return result;
            }
        }
    }
    // Recreate the empty directories the flatten deleted (shallow first).
    let mut removed: Vec<PathBuf> = removed_dirs
        .iter()
        .map(|dir| PathBuf::from(dir.trim()))
        .filter(|dir| assert_os_path(&dir.to_string_lossy()).is_ok())
        .collect();
    removed.sort_by_key(|dir| dir.components().count());
    for dir in removed {
        let _ = fs::create_dir_all(&dir);
    }
    // Delete the folders created by the merge, deepest first, only when empty.
    let mut created: Vec<PathBuf> = created_dirs
        .iter()
        .map(|dir| PathBuf::from(dir.trim()))
        .filter(|dir| assert_os_path(&dir.to_string_lossy()).is_ok())
        .collect();
    created.sort_by_key(|dir| std::cmp::Reverse(dir.components().count()));
    for dir in created {
        let _ = fs::remove_dir(&dir);
    }
    result
}

/// Scan folders for candidates of a flatten preview. Read-only.
#[tauri::command]
pub async fn file_ops_flatten_scan(
    folders: Vec<String>,
    depth_limit: Option<u32>,
) -> Result<FlattenScan, String> {
    tauri::async_runtime::spawn_blocking(move || flatten_scan_blocking(&folders, depth_limit))
        .await
        .map_err(|error| format!("file_ops_flatten_scan worker failed: {error}"))?
}

/// Execute a fully resolved flatten plan (source → dest + replace flag) and
/// remove the directories that became empty. Fail-stop: already committed
/// moves stay and are returned in `changes` for the undo record.
#[tauri::command]
pub async fn file_ops_flatten_apply(
    ops: Vec<FlattenOp>,
    removable_dirs: Vec<String>,
) -> FlattenApplyResult {
    tauri::async_runtime::spawn_blocking(move || flatten_apply_blocking(&ops, &removable_dirs))
        .await
        .unwrap_or_else(|error| FlattenApplyResult {
            ok: false,
            error: Some(format!("file_ops_flatten_apply worker failed: {error}")),
            ..Default::default()
        })
}

/// Undo one whole flatten / merge batch using the recorded original paths:
/// move entries back (restoring original directory levels + names), recreate
/// removed empty directories, delete newly created folders when empty.
#[tauri::command]
pub async fn file_ops_arrange_undo(
    moves: Vec<ArrangeUndoMove>,
    created_dirs: Vec<String>,
    removed_dirs: Vec<String>,
) -> ArrangeUndoResult {
    tauri::async_runtime::spawn_blocking(move || {
        arrange_undo_blocking(&moves, &created_dirs, &removed_dirs)
    })
    .await
    .unwrap_or_else(|error| ArrangeUndoResult {
        ok: false,
        error: Some(format!("file_ops_arrange_undo worker failed: {error}")),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "afm-arrange-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp root");
        root
    }

    fn write_file(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn text(path: &Path) -> String {
        display_path(path)
    }

    #[test]
    fn scan_takes_nested_files_only_and_reports_removable_dirs_bottom_up() {
        let root = temp_root("scan");
        let folder = root.join("doc");
        write_file(&folder.join("root.txt"), b"r");
        write_file(&folder.join("a").join("x.txt"), b"x");
        write_file(&folder.join("a").join("b").join("y.txt"), b"y");

        let scan = flatten_scan_blocking(&[text(&folder)], None).unwrap();
        // Root-level file is never a candidate.
        assert_eq!(scan.items.len(), 2);
        assert!(scan.items.iter().all(|item| item.depth >= 1));
        let x = scan.items.iter().find(|item| item.name == "x.txt").unwrap();
        assert_eq!(x.parent_name, "a");
        assert_eq!(x.depth, 1);
        let y = scan.items.iter().find(|item| item.name == "y.txt").unwrap();
        assert_eq!(y.parent_name, "b");
        assert_eq!(y.depth, 2);
        // Deepest first: b before a.
        assert_eq!(scan.removable_dirs.len(), 2);
        assert!(scan.removable_dirs[0].ends_with("\\b") || scan.removable_dirs[0].ends_with("/b"));
        assert!(scan.removable_dirs[1].ends_with("\\a") || scan.removable_dirs[1].ends_with("/a"));
        assert_eq!(scan.folders[0].file_count, 2);
        assert_eq!(scan.folders[0].dir_count, 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_depth_limit_leaves_deeper_levels_untouched() {
        let root = temp_root("depth");
        let folder = root.join("doc");
        write_file(&folder.join("root.txt"), b"r");
        write_file(&folder.join("a").join("x.txt"), b"x");
        write_file(&folder.join("a").join("b").join("y.txt"), b"y");

        // Limit 1: only a\x.txt is a candidate; `a` still contains `b` → not removable.
        let scan = flatten_scan_blocking(&[text(&folder)], Some(1)).unwrap();
        assert_eq!(scan.items.len(), 1);
        assert_eq!(scan.items[0].name, "x.txt");
        assert!(scan.removable_dirs.is_empty());

        // Limit 2: both; b and a are removable (b first).
        let scan = flatten_scan_blocking(&[text(&folder)], Some(2)).unwrap();
        assert_eq!(scan.items.len(), 2);
        assert_eq!(scan.removable_dirs.len(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_keeps_dirs_that_still_hold_untouched_items() {
        let root = temp_root("mixed");
        let folder = root.join("doc");
        write_file(&folder.join("a").join("x.txt"), b"x");
        write_file(&folder.join("a").join("keep").join("z.txt"), b"z");
        // limit 1 → z.txt out of scope → `a/keep` untouched keeps `a` alive too.
        let scan = flatten_scan_blocking(&[text(&folder)], Some(1)).unwrap();
        assert_eq!(scan.items.len(), 1);
        assert!(scan.removable_dirs.is_empty(), "{:?}", scan.removable_dirs);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn apply_moves_files_and_removes_emptied_dirs() {
        let root = temp_root("apply");
        let folder = root.join("doc");
        write_file(&folder.join("root.txt"), b"r");
        write_file(&folder.join("a").join("b").join("y.txt"), b"y");
        let scan = flatten_scan_blocking(&[text(&folder)], None).unwrap();
        let ops: Vec<FlattenOp> = scan
            .items
            .iter()
            .map(|item| FlattenOp {
                source: item.source.clone(),
                dest: text(&folder.join(&item.name)),
                replace: false,
            })
            .collect();
        let result = flatten_apply_blocking(&ops, &scan.removable_dirs);
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(result.changes.len(), 1);
        assert_eq!(result.removed_dirs.len(), 2);
        assert_eq!(fs::read(folder.join("y.txt")).unwrap(), b"y");
        assert!(!folder.join("a").exists());
        assert!(folder.join("root.txt").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn apply_stops_on_conflict_without_replace_and_keeps_prior_moves() {
        let root = temp_root("conflict");
        let folder = root.join("doc");
        write_file(&folder.join("clash.txt"), b"existing");
        write_file(&folder.join("a").join("s1.txt"), b"s1");
        write_file(&folder.join("b").join("clash.txt"), b"new");
        let ops = vec![
            FlattenOp {
                source: text(&folder.join("a").join("s1.txt")),
                dest: text(&folder.join("s1.txt")),
                replace: false,
            },
            FlattenOp {
                source: text(&folder.join("b").join("clash.txt")),
                dest: text(&folder.join("clash.txt")),
                replace: false,
            },
        ];
        let result = flatten_apply_blocking(&ops, &[text(&folder.join("a")), text(&folder.join("b"))]);
        assert!(!result.ok);
        assert_eq!(result.changes.len(), 1);
        assert!(folder.join("s1.txt").exists());
        assert_eq!(fs::read(folder.join("clash.txt")).unwrap(), b"existing");
        assert!(folder.join("b").join("clash.txt").exists());
        // Directories are not cleaned up after a failed apply.
        assert!(result.removed_dirs.is_empty());
        assert!(folder.join("b").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn apply_with_replace_overwrites_the_existing_target() {
        let root = temp_root("replace");
        let folder = root.join("doc");
        write_file(&folder.join("x.txt"), b"old");
        write_file(&folder.join("a").join("x.txt"), b"new");
        let ops = vec![FlattenOp {
            source: text(&folder.join("a").join("x.txt")),
            dest: text(&folder.join("x.txt")),
            replace: true,
        }];
        let result = flatten_apply_blocking(&ops, &[text(&folder.join("a"))]);
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(fs::read(folder.join("x.txt")).unwrap(), b"new");
        assert_eq!(result.changes[0].kind, TransferKind::MovedReplace);
        assert!(!folder.join("a").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn undo_restores_original_folders_names_and_recreates_removed_dirs() {
        let root = temp_root("undo-flatten");
        let folder = root.join("doc");
        write_file(&folder.join("a").join("b").join("y.txt"), b"y");
        let scan = flatten_scan_blocking(&[text(&folder)], None).unwrap();
        // prefixParent rename: b_y.txt
        let item = &scan.items[0];
        let renamed = format!("{}_{}", item.parent_name, item.name);
        let ops = vec![FlattenOp {
            source: item.source.clone(),
            dest: text(&folder.join(&renamed)),
            replace: false,
        }];
        let applied = flatten_apply_blocking(&ops, &scan.removable_dirs);
        assert!(applied.ok, "{:?}", applied.error);
        assert!(folder.join(&renamed).exists());
        assert!(!folder.join("a").exists());

        // Undo with the recorded moves / removed dirs.
        let moves: Vec<ArrangeUndoMove> = applied
            .changes
            .iter()
            .map(|change| ArrangeUndoMove {
                current: change.to.clone(),
                original: change.from.clone(),
            })
            .collect();
        let undo = arrange_undo_blocking(&moves, &[], &applied.removed_dirs);
        assert!(undo.ok, "{:?}", undo.error);
        assert_eq!(undo.changes.len(), 1);
        // Original directory levels and the original name (not the prefixed one) are back.
        assert!(folder.join("a").join("b").join("y.txt").exists());
        assert!(!folder.join(&renamed).exists());
        assert_eq!(fs::read(folder.join("a").join("b").join("y.txt")).unwrap(), b"y");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn undo_removes_created_folders_only_when_empty() {
        let root = temp_root("undo-merge");
        let folder = root.join("doc");
        // Source file already moved into the newly created group folder.
        write_file(&folder.join("A").join("报告.txt"), b"r");
        // Original location: parent folder exists, the file itself does not.
        let original = root.join("src").join("报告.txt");
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        let created = folder.join("A");
        let moves = vec![ArrangeUndoMove {
            current: text(&folder.join("A").join("报告.txt")),
            original: text(&original),
        }];
        let undo = arrange_undo_blocking(&moves, &[text(&created)], &[]);
        assert!(undo.ok, "{:?}", undo.error);
        assert!(original.exists(), "entry moved back to its original path + name");
        assert!(!folder.join("A").exists(), "created folder removed when empty");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn undo_keeps_non_empty_created_folder() {
        let root = temp_root("undo-nonempty");
        let folder = root.join("doc");
        write_file(&folder.join("A").join("报告.txt"), b"r");
        write_file(&folder.join("A").join("已有.txt"), b"keep");
        let original = root.join("src").join("报告.txt");
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        let moves = vec![ArrangeUndoMove {
            current: text(&folder.join("A").join("报告.txt")),
            original: text(&original),
        }];
        let undo = arrange_undo_blocking(&moves, &[text(&folder.join("A"))], &[]);
        assert!(undo.ok, "{:?}", undo.error);
        assert!(original.exists());
        assert!(folder.join("A").join("已有.txt").exists());
        assert!(folder.join("A").exists(), "non-empty created folder stays");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn undo_partial_failure_reports_only_restored_moves() {
        let root = temp_root("undo-partial");
        let folder = root.join("doc");
        write_file(&folder.join("moved1.txt"), b"1");
        write_file(&folder.join("moved2.txt"), b"2");
        // Original target for moved1 is occupied → that move-back must fail.
        let orig1 = root.join("orig").join("moved1.txt");
        let orig2 = root.join("orig").join("moved2.txt");
        fs::create_dir_all(orig1.parent().unwrap()).unwrap();
        fs::write(&orig1, b"blocker").unwrap();
        let moves = vec![
            ArrangeUndoMove { current: text(&folder.join("moved1.txt")), original: text(&orig1) },
            ArrangeUndoMove { current: text(&folder.join("moved2.txt")), original: text(&orig2) },
        ];
        let undo = arrange_undo_blocking(&moves, &[], &[]);
        // Reverse order: moved2 restores first, then moved1 fails and stops.
        assert!(!undo.ok);
        assert_eq!(undo.changes.len(), 1);
        assert_eq!(undo.changes[0].to, text(&orig2));
        assert!(orig2.exists(), "restored entry landed on its original path");
        assert!(folder.join("moved1.txt").exists(), "failed move-back stays in place");
        assert_eq!(fs::read(&orig1).unwrap(), b"blocker", "occupied original target is untouched");
        let _ = fs::remove_dir_all(&root);
    }
}
