// SPDX-License-Identifier: GPL-3.0-or-later
//! ZIP compress / extract v1 (deflate).
//!
//! Both commands are long-running: they run on a blocking worker (never the
//! Tauri sync-command thread), report progress under a `taskId` and honor the
//! shared cancel registry (ADR 0036).

use crate::file_ops::cancel;
use crate::file_ops::progress::ProgressEmitter;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveResult {
    pub ok: bool,
    pub message: String,
    pub output_path: Option<String>,
}

fn fail(msg: impl Into<String>) -> ArchiveResult {
    ArchiveResult {
        ok: false,
        message: msg.into(),
        output_path: None,
    }
}

fn ok(msg: impl Into<String>, output: Option<String>) -> ArchiveResult {
    ArchiveResult {
        ok: true,
        message: msg.into(),
        output_path: output,
    }
}

fn sanitize_zip_entry_path(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn default_zip_name(first: &Path) -> String {
    let stem = first
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("archive");
    format!("{stem}.zip")
}

/// Total bytes + file count of the sources that will be compressed. The walk
/// mirrors the compression walk below so the two counts cannot drift.
fn measure_sources(sources: &[PathBuf]) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    for src in sources {
        if src.is_file() {
            if let Ok(meta) = fs::metadata(src) {
                bytes += meta.len();
            }
            files += 1;
        } else if src.is_dir() {
            for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
                if entry.file_type().is_file() {
                    if let Ok(meta) = entry.metadata() {
                        bytes += meta.len();
                    }
                    files += 1;
                }
            }
        }
    }
    (bytes, files)
}

/// Write one file into the archive, streaming it in fixed-size chunks so a
/// large file never has to fit in memory.
fn add_file_to_zip(
    zip: &mut ZipWriter<File>,
    path: &Path,
    name: &Path,
    options: SimpleFileOptions,
    emitter: Option<&ProgressEmitter>,
    cancel: Option<&cancel::CancelToken>,
) -> Result<(), String> {
    let display = name.to_string_lossy().replace('\\', "/");
    zip.start_file(display, options)
        .map_err(|e| format!("Failed to start zip entry: {e}"))?;
    let mut file = File::open(path).map_err(|e| format!("Failed to open {}: {e}", path.display()))?;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        if let Some(token) = cancel {
            if token.cancelled() {
                return Err("Cancelled".to_string());
            }
        }
        let read = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        zip.write_all(&buf[..read])
            .map_err(|e| format!("Failed to write zip entry: {e}"))?;
        if let Some(emitter) = emitter {
            emitter.on_bytes(read as u64);
        }
    }
    Ok(())
}

/// Compress one or more paths into a ZIP next to the first path (or `dest_zip`).
#[tauri::command]
pub async fn archive_compress_zip(
    app: tauri::AppHandle,
    paths: Vec<String>,
    dest_zip: Option<String>,
    task_id: Option<String>,
) -> ArchiveResult {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        compress_zip_blocking(Some(&app), paths, dest_zip, task_id)
    })
    .await;
    match outcome {
        Ok(result) => result,
        Err(err) => fail(format!("compress worker failed: {err}")),
    }
}

/// Core compression. `app` is only needed to build the progress emitter; when it
/// is `None` (unit tests) or no `task_id` is supplied the work runs untracked,
/// so the filesystem logic never depends on a live Tauri handle.
fn compress_zip_blocking(
    app: Option<&tauri::AppHandle>,
    paths: Vec<String>,
    dest_zip: Option<String>,
    task_id: Option<String>,
) -> ArchiveResult {
    let cleaned: Vec<PathBuf> = paths
        .into_iter()
        .map(|p| PathBuf::from(p.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    if cleaned.is_empty() {
        return fail("No paths to compress");
    }
    for p in &cleaned {
        if !p.exists() {
            return fail(format!("Path not found: {}", p.display()));
        }
    }

    let out_path = if let Some(dest) = dest_zip.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(dest.trim())
    } else {
        let first = &cleaned[0];
        let parent = first.parent().unwrap_or_else(|| Path::new("."));
        parent.join(default_zip_name(first))
    };

    if out_path.exists() {
        return fail(format!("Target already exists: {}", out_path.display()));
    }

    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            if let Err(err) = fs::create_dir_all(parent) {
                return fail(format!("Failed to create parent: {err}"));
            }
        }
    }

    // Totals are measured before the write starts so the progress bar has a
    // real denominator from the first frame.
    let (bytes_total, items_total) = measure_sources(&cleaned);
    let tracked = task_id
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty());
    let (emitter, token) = match (&tracked, app) {
        (Some(id), Some(app)) => {
            let emitter = ProgressEmitter::with_totals(app.clone(), id.clone(), bytes_total, items_total);
            emitter.emit_start();
            let token = cancel::register(id);
            (Some(emitter), Some(token))
        }
        _ => (None, None),
    };
    let emitter_ref = emitter.as_ref();
    let token_ref = token.as_ref();

    let file = match File::create(&out_path) {
        Ok(f) => f,
        Err(err) => return fail(format!("Failed to create zip: {err}")),
    };
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mut compressed_items = 0u64;
    let mut result = Ok(());
    'outer: for src in &cleaned {
        let Some(root_name) = src.file_name().map(PathBuf::from) else {
            continue;
        };
        if src.is_file() {
            if let Err(err) = add_file_to_zip(
                &mut zip,
                src,
                &root_name,
                options,
                emitter_ref,
                token_ref,
            ) {
                result = Err(err);
                break 'outer;
            }
            compressed_items += 1;
            if let Some(emitter) = emitter_ref {
                emitter.on_item(1);
            }
        } else if src.is_dir() {
            for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
                let path = entry.path();
                let rel = match path.strip_prefix(src) {
                    Ok(r) => r,
                    Err(_) => continue,
                };
                let name = root_name.join(rel);
                if path.is_dir() {
                    let dir_name = format!("{}/", name.to_string_lossy().replace('\\', "/"));
                    if let Err(err) = zip.add_directory(dir_name, options) {
                        result = Err(format!("Failed to add directory: {err}"));
                        break 'outer;
                    }
                } else if path.is_file() {
                    if let Err(err) =
                        add_file_to_zip(&mut zip, path, &name, options, emitter_ref, token_ref)
                    {
                        result = Err(err);
                        break 'outer;
                    }
                    compressed_items += 1;
                    if let Some(emitter) = emitter_ref {
                        emitter.on_item(1);
                    }
                }
            }
        }
    }

    // Any failure (including a cancel) must not leave a half-written archive.
    if result.is_err() {
        let _ = zip.abort_file();
        drop(zip);
        let _ = fs::remove_file(&out_path);
        if let Some(emitter) = emitter_ref {
            emitter.emit_done(false, result.clone().err());
        }
        let message = result.unwrap_err();
        if message == "Cancelled" {
            return fail("Cancelled");
        }
        return fail(message);
    }

    if let Err(err) = zip.finish() {
        let _ = fs::remove_file(&out_path);
        if let Some(emitter) = emitter_ref {
            emitter.emit_done(false, Some(err.to_string()));
        }
        return fail(format!("Failed to finish zip: {err}"));
    }
    let _ = compressed_items;

    if let Some(emitter) = emitter_ref {
        emitter.emit_done(true, None);
    }
    ok(
        "Compressed".to_string(),
        Some(out_path.to_string_lossy().into_owned()),
    )
}

/// Extract a ZIP into `dest_dir` (or beside the zip if omitted). On failure or
/// cancel every extracted file is removed again, so no half-extracted tree is
/// left behind.
#[tauri::command]
pub async fn archive_extract_zip(
    app: tauri::AppHandle,
    zip_path: String,
    dest_dir: Option<String>,
    task_id: Option<String>,
) -> ArchiveResult {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        extract_zip_blocking(Some(&app), zip_path, dest_dir, task_id)
    })
    .await;
    match outcome {
        Ok(result) => result,
        Err(err) => fail(format!("extract worker failed: {err}")),
    }
}

/// Core extraction. Same `app: Option<&…>` untracked-in-tests rule as
/// [`compress_zip_blocking`].
fn extract_zip_blocking(
    app: Option<&tauri::AppHandle>,
    zip_path: String,
    dest_dir: Option<String>,
    task_id: Option<String>,
) -> ArchiveResult {
    let zip_pb = PathBuf::from(zip_path.trim());
    if !zip_pb.is_file() {
        return fail(format!("ZIP not found: {}", zip_pb.display()));
    }
    let out_dir = if let Some(d) = dest_dir.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(d.trim())
    } else {
        let stem = zip_pb
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("extracted");
        let parent = zip_pb.parent().unwrap_or_else(|| Path::new("."));
        parent.join(stem)
    };

    if let Err(err) = fs::create_dir_all(&out_dir) {
        return fail(format!("Failed to create dest dir: {err}"));
    }

    let file = match File::open(&zip_pb) {
        Ok(f) => f,
        Err(err) => return fail(format!("Failed to open zip: {err}")),
    };
    let mut archive = match ZipArchive::new(file) {
        Ok(a) => a,
        Err(err) => return fail(format!("Invalid zip: {err}")),
    };

    // Totals come from the archive directory: uncompressed bytes + entry count.
    let mut bytes_total = 0u64;
    let mut items_total = 0u64;
    for index in 0..archive.len() {
        if let Ok(entry) = archive.by_index(index) {
            bytes_total += entry.size();
            if entry.is_file() {
                items_total += 1;
            }
        }
    }

    let tracked = task_id
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty());
    let (emitter, token) = match (&tracked, app) {
        (Some(id), Some(app)) => {
            let emitter =
                ProgressEmitter::with_totals(app.clone(), id.clone(), bytes_total, items_total);
            emitter.emit_start();
            let token = cancel::register(id);
            (Some(emitter), Some(token))
        }
        _ => (None, None),
    };
    let emitter_ref = emitter.as_ref();
    let token_ref = token.as_ref();

    // Everything written in this run, so a failure can be rolled back.
    let mut written: Vec<PathBuf> = Vec::new();
    let mut outcome: Result<(), String> = Ok(());

    for index in 0..archive.len() {
        if let Some(token) = token_ref {
            if token.cancelled() {
                outcome = Err("Cancelled".to_string());
                break;
            }
        }
        let mut entry = match archive.by_index(index) {
            Ok(e) => e,
            Err(err) => {
                outcome = Err(format!("Failed to read entry {index}: {err}"));
                break;
            }
        };
        let raw_name = entry.name().to_string();
        let Some(rel) = sanitize_zip_entry_path(&raw_name) else {
            outcome = Err(format!("Unsafe zip entry path: {raw_name}"));
            break;
        };
        let out_path = out_dir.join(&rel);
        if entry.is_dir() || raw_name.ends_with('/') {
            if let Err(err) = fs::create_dir_all(&out_path) {
                outcome = Err(format!("Failed to create dir {}: {err}", out_path.display()));
                break;
            }
            continue;
        }
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                if let Err(err) = fs::create_dir_all(parent) {
                    outcome = Err(format!("Failed to create parent: {err}"));
                    break;
                }
            }
        }
        let mut outfile = match File::create(&out_path) {
            Ok(f) => f,
            Err(err) => {
                outcome = Err(format!("Failed to create {}: {err}", out_path.display()));
                break;
            }
        };
        written.push(out_path.clone());
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            if let Some(token) = token_ref {
                if token.cancelled() {
                    outcome = Err("Cancelled".to_string());
                    break;
                }
            }
            let read = match entry.read(&mut buf) {
                Ok(n) => n,
                Err(err) => {
                    outcome = Err(format!("Failed to extract {}: {err}", out_path.display()));
                    break;
                }
            };
            if read == 0 {
                break;
            }
            if let Err(err) = outfile.write_all(&buf[..read]) {
                outcome = Err(format!("Failed to extract {}: {err}", out_path.display()));
                break;
            }
            if let Some(emitter) = emitter_ref {
                emitter.on_bytes(read as u64);
            }
        }
        if outcome.is_err() {
            break;
        }
        if let Some(emitter) = emitter_ref {
            emitter.on_item(1);
        }
    }

    if let Err(err) = outcome {
        // Roll back: remove every file this run created. Directories are left
        // in place (they may be empty, but removing them could delete
        // pre-existing user directories that merely share the path).
        for path in written.iter().rev() {
            let _ = fs::remove_file(path);
        }
        if let Some(emitter) = emitter_ref {
            emitter.emit_done(false, Some(err.clone()));
        }
        return fail(err);
    }

    if let Some(emitter) = emitter_ref {
        emitter.emit_done(true, None);
    }
    ok(
        "Extracted".to_string(),
        Some(out_dir.to_string_lossy().into_owned()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_millis();
        let root = std::env::temp_dir().join(format!(
            "afm-zip-{label}-{}-{}",
            stamp,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp root");
        root
    }

    #[test]
    fn compress_and_extract_roundtrip() {
        let root = temp_root("roundtrip");
        let src = root.join("hello.txt");
        fs::write(&src, b"zip-v1").expect("write source");
        let zip_path = root.join("hello.zip");
        // Untracked (app = None): exercises the filesystem path without a live
        // Tauri handle — the command wrapper adds progress/cancel on top.
        let c = compress_zip_blocking(
            None,
            vec![src.to_string_lossy().into_owned()],
            Some(zip_path.to_string_lossy().into_owned()),
            None,
        );
        assert!(c.ok, "{}", c.message);
        let out = root.join("out");
        let e = extract_zip_blocking(
            None,
            zip_path.to_string_lossy().into_owned(),
            Some(out.to_string_lossy().into_owned()),
            None,
        );
        assert!(e.ok, "{}", e.message);
        assert_eq!(
            fs::read_to_string(out.join("hello.txt")).expect("read extracted"),
            "zip-v1"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn compress_directory_roundtrip() {
        let root = temp_root("dir-roundtrip");
        let dir = root.join("docs");
        fs::create_dir_all(dir.join("sub")).expect("mk sub");
        fs::write(dir.join("a.txt"), b"AAA").expect("a");
        fs::write(dir.join("sub/b.txt"), b"BBBB").expect("b");
        let zip_path = root.join("docs.zip");
        let c = compress_zip_blocking(
            None,
            vec![dir.to_string_lossy().into_owned()],
            Some(zip_path.to_string_lossy().into_owned()),
            None,
        );
        assert!(c.ok, "{}", c.message);
        let out = root.join("out");
        let e = extract_zip_blocking(
            None,
            zip_path.to_string_lossy().into_owned(),
            Some(out.to_string_lossy().into_owned()),
            None,
        );
        assert!(e.ok, "{}", e.message);
        assert_eq!(fs::read(out.join("docs/a.txt")).expect("ra"), b"AAA");
        assert_eq!(fs::read(out.join("docs/sub/b.txt")).expect("rb"), b"BBBB");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_zip_slip() {
        assert!(sanitize_zip_entry_path("../evil.txt").is_none());
        assert!(sanitize_zip_entry_path("ok/a.txt").is_some());
    }

    #[test]
    fn extract_failure_rolls_back_written_files() {
        let root = temp_root("rollback");
        let zip_path = root.join("mixed.zip");
        {
            let f = File::create(&zip_path).expect("create zip");
            let mut w = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            w.start_file("good.txt", opts).expect("start good");
            w.write_all(b"payload").expect("write good");
            // A zip-slip entry after a good one must abort and roll back good.txt.
            w.start_file("../evil.txt", opts).expect("start evil");
            w.write_all(b"boom").expect("write evil");
            w.finish().expect("finish zip");
        }
        let out_dir = root.join("out");
        let e = extract_zip_blocking(
            None,
            zip_path.to_string_lossy().into_owned(),
            Some(out_dir.to_string_lossy().into_owned()),
            None,
        );
        assert!(!e.ok, "zip-slip entry must fail extraction");
        assert!(
            !out_dir.join("good.txt").exists(),
            "already-written files must be rolled back"
        );
        assert!(
            !root.join("evil.txt").exists(),
            "the escaping target must never be created"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn measures_sources_bytes_and_files() {
        let root = temp_root("measure");
        fs::write(root.join("a.txt"), b"12345").expect("write a");
        let dir = root.join("d");
        fs::create_dir_all(&dir).expect("create dir");
        fs::write(dir.join("b.txt"), b"1234567890").expect("write b");
        let (bytes, files) = measure_sources(&[root.join("a.txt"), dir]);
        assert_eq!(bytes, 15);
        assert_eq!(files, 2);
        let _ = fs::remove_dir_all(&root);
    }
}
