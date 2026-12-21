// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use tauri::async_runtime::block_on;
use tempfile::tempdir;

fn transfer(sources: &[&Path], dest: &Path, mode: NameConflict, is_move: bool) -> FileOpsResult {
    let paths = sources.iter().map(|p| display_path(p)).collect::<Vec<_>>();
    transfer_paths_inner(&paths, &display_path(dest), mode, is_move, None, None)
}

#[test]
fn self_copy_and_same_parent_move_only_select_the_original() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("original");
    fs::write(&src, b"original").unwrap();
    for is_move in [false, true] {
        let result = transfer(&[&src], dir.path(), NameConflict::Replace, is_move);
        assert!(result.ok);
        assert_eq!(result.paths, [display_path(&src)]);
        assert!(result.changes.is_empty());
    }
    let skip = transfer(&[&src], dir.path(), NameConflict::Skip, false);
    assert!(skip.ok && skip.paths.is_empty() && skip.changes.is_empty());
    let rename = block_on(file_ops_rename(display_path(&src), "original".into(), Some(true)));
    assert!(rename.ok && rename.changes.is_empty());
    assert_eq!(fs::read(&src).unwrap(), b"original");
}

#[test]
fn copy_receipt_keeps_created_and_replaced_before_failure() {
    let dir = tempdir().unwrap();
    let a = dir.path().join("a");
    let b = dir.path().join("b");
    let dest = dir.path().join("dst");
    fs::create_dir(&dest).unwrap();
    fs::write(&a, b"first").unwrap();
    fs::write(&b, b"second").unwrap();
    fs::write(dest.join("b"), b"old").unwrap();
    let result = transfer(&[&a, &b, &dir.path().join("missing")], &dest, NameConflict::Replace, false);
    assert!(!result.ok && !result.cancelled);
    assert_eq!(result.error_code.as_deref(), Some("path_missing"));
    assert_eq!(result.paths, [display_path(&dest.join("a")), display_path(&dest.join("b"))]);
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(json["changes"][0]["kind"], "created");
    assert_eq!(json["changes"][1]["kind"], "replaced");
    assert_eq!(fs::read(dest.join("b")).unwrap(), b"second");
}

#[test]
fn move_receipt_omits_skips_and_preserves_generated_nested_names_for_undo() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("tree");
    let original = src.join("inner").join("file.txt");
    let dest = dir.path().join("dst");
    let nested = dest.join("tree").join("inner");
    fs::create_dir_all(original.parent().unwrap()).unwrap();
    fs::create_dir_all(&nested).unwrap();
    fs::write(&original, b"ours").unwrap();
    fs::write(nested.join("file.txt"), b"old").unwrap();
    let other = src.join("other");
    fs::write(&other, b"other").unwrap();
    let skip = transfer(&[&src], &dest, NameConflict::Skip, true);
    assert!(skip.ok);
    assert_eq!(skip.changes.len(), 1);
    assert_eq!(skip.changes[0].from, display_path(&other));
    assert_eq!(skip.changes[0].kind, TransferKind::Moved);
    let moved = transfer(&[&src], &dest, NameConflict::KeepBoth, true);
    assert!(moved.ok && !src.exists());
    assert_eq!(moved.changes.len(), 1);
    let change = &moved.changes[0];
    assert_eq!(change.from, display_path(&original));
    assert_eq!(change.to, display_path(&nested.join("file - Copy.txt")));
    assert_eq!(change.kind, TransferKind::Moved);
    let undo = block_on(file_ops_undo_move(change.to.clone(), change.from.clone()));
    assert!(undo.ok, "{undo:?}");
    assert_eq!(undo.paths, [display_path(&original)]);
    assert_eq!(fs::read(&original).unwrap(), b"ours");
    assert_eq!(fs::read(nested.join("file.txt")).unwrap(), b"old");
    assert!(!Path::new(&change.to).exists());
}

#[test]
fn undo_move_refuses_occupied_files_folders_and_descendants() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("current");
    let dest = dir.path().join("original");
    fs::write(&source, b"ours").unwrap();
    fs::write(&dest, b"foreign").unwrap();
    let result = block_on(file_ops_undo_move(display_path(&source), display_path(&dest)));
    assert!(!result.ok && result.changes.is_empty() && result.paths.is_empty());
    assert_eq!(fs::read(&source).unwrap(), b"ours");
    assert_eq!(fs::read(&dest).unwrap(), b"foreign");
    let folder = dir.path().join("folder");
    let existing = dir.path().join("existing");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(&existing).unwrap();
    fs::write(folder.join("child"), b"payload").unwrap();
    for target in [existing.clone(), folder.join("inside").join("child")] {
        let result = block_on(file_ops_undo_move(display_path(&folder), display_path(&target)));
        assert!(!result.ok);
    }
    assert!(!existing.join("child").exists() && !folder.join("inside").exists());
    assert_eq!(fs::read(folder.join("child")).unwrap(), b"payload");
}

#[test]
fn cancellation_rolls_back_plain_items_but_keeps_replacements_and_merge_leaves() {
    for is_move in [false, true] {
        let dir = tempdir().unwrap();
        let source = dir.path();
        let dest = source.join("dst");
        fs::create_dir_all(dest.join("tree")).unwrap();
        fs::create_dir(source.join("tree")).unwrap();
        fs::write(source.join("plain"), b"plain").unwrap();
        fs::write(source.join("replace"), b"new").unwrap();
        fs::write(dest.join("replace"), b"old").unwrap();
        fs::write(source.join("tree").join("child"), b"ours").unwrap();
        let sources = ["plain", "replace", "tree"].map(|name| display_path(&source.join(name)));
        let context = TransferContext {
            conflict: NameConflict::Replace,
            is_move,
            emitter: None,
            cancel: None,
        };
        let mut run = MergeRun::default();
        transfer_entries(&sources, &display_path(&dest), &context, &mut run).unwrap();
        let result = run.finish(Ok(()), true);
        assert!(result.cancelled && !result.ok);
        assert!(source.join("plain").exists() && !dest.join("plain").exists());
        let leaf = dest.join("tree").join("child");
        assert_eq!(result.paths, [display_path(&dest.join("replace")), display_path(&leaf)]);
        assert_eq!(result.changes.len(), 2);
        assert_eq!(result.changes[0].kind, if is_move { TransferKind::MovedReplace } else { TransferKind::Replaced });
        assert_eq!(result.changes[1].from, display_path(&source.join("tree").join("child")));
        assert_eq!(fs::read(dest.join("replace")).unwrap(), b"new");
        assert_eq!(fs::read(leaf).unwrap(), b"ours");
    }
}

#[test]
fn rollback_failure_keeps_change_without_overwriting_foreign_write() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("src");
    let dest = dir.path().join("moved");
    fs::write(&src, b"ours").unwrap();
    let mut run = MergeRun::default();
    let context = TransferContext {
        conflict: NameConflict::KeepBoth,
        is_move: true,
        emitter: None,
        cancel: None,
    };
    let plan = DestPlan { path: dest.clone(), replace: false, merge: false };
    context.commit(&src, plan, true, &mut run).unwrap();
    fs::write(&src, b"foreign").unwrap();
    let result = run.finish(Ok(()), true);
    assert_eq!(result.paths, [display_path(&dest)]);
    assert_eq!(result.changes[0].kind, TransferKind::Moved);
    assert_eq!(fs::read(src).unwrap(), b"foreign");
    assert_eq!(fs::read(dest).unwrap(), b"ours");
}

#[test]
fn rename_failure_preserves_both_entries_and_success_reports_moved_replace() {
    let dir = tempdir().unwrap();
    let folder = dir.path().join("folder");
    let file = dir.path().join("file");
    let dest = dir.path().join("existing");
    fs::create_dir(&folder).unwrap();
    fs::write(&dest, b"old").unwrap();
    fs::write(&file, b"new").unwrap();
    let failure = block_on(file_ops_rename(display_path(&folder), "existing".into(), Some(true)));
    assert!(!failure.ok && failure.changes.is_empty());
    assert!(folder.is_dir());
    assert_eq!(fs::read(&dest).unwrap(), b"old");
    let result = block_on(file_ops_rename(display_path(&file), "existing".into(), Some(true)));
    assert!(result.ok && !file.exists());
    assert_eq!(fs::read(&dest).unwrap(), b"new");
    assert_eq!(serde_json::to_value(result.changes).unwrap(), serde_json::json!([{
        "from": display_path(&file), "to": display_path(&dest), "kind": "movedReplace"
    }]));
}

#[test]
fn delete_failure_returns_only_the_successful_prefix() {
    let dir = tempdir().unwrap();
    let first = dir.path().join("first");
    let last = dir.path().join("last");
    fs::write(&first, b"first").unwrap();
    fs::write(&last, b"last").unwrap();
    let result = block_on(file_ops_delete_permanent(vec![
        display_path(&first), display_path(&dir.path().join("missing")), display_path(&last),
    ]));
    assert!(!result.ok && result.changes.is_empty());
    assert_eq!(result.paths, [display_path(&first)]);
    assert_eq!(result.error_code.as_deref(), Some("path_missing"));
    assert!(!first.exists() && last.is_file());
}

#[test]
fn preflight_honors_cancel_and_metadata_commands_keep_input_order() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("file");
    fs::write(&file, b"payload").unwrap();
    let sources = vec![display_path(dir.path())];
    assert_eq!(total_transfer_bytes(&sources), 7);
    #[cfg(windows)]
    assert_eq!(transfer_bytes(&sources, Some(dir.path()), None), 0);
    let (id, token) = register_transfer(Some(" receipt-preflight ".into())).unwrap();
    assert!(file_ops_cancel(id));
    assert_eq!(transfer_bytes(&sources, None, Some(&token)), 0);
    let info = block_on(file_ops_name_conflict_info(
        display_path(dir.path()), "file".into(), display_path(dir.path()),
    )).unwrap();
    assert!(info.exists && info.type_mismatch);
    let prints = block_on(file_ops_fingerprints(vec![
        display_path(&file), display_path(&dir.path().join("missing")),
    ]));
    assert_eq!(prints[0].as_ref().unwrap().size, 7);
    assert_eq!(prints[1], None);
}
