// SPDX-License-Identifier: GPL-3.0-or-later
//! Disk-safe copy/move primitives (AIA-275).
//!
//! Invariants:
//! - Prefer same-volume `rename` (atomic on NTFS for a single entry).
//! - Cross-volume: copy → verify → commit staging → only then delete source.
//! - Never delete the destination until a verified staging copy exists.
//! - On interrupt/failure before commit: leave source intact; scrub staging.

use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};


/// 每块回调一次的已复制字节数（长任务进度上报）。
pub type BytesCallback<'a> = Option<&'a (dyn Fn(u64) -> Result<(), String> + Send + Sync)>;

fn checkpoint(on_bytes: BytesCallback) -> Result<(), String> {
    if let Some(report) = on_bytes {
        report(0)?;
    }
    Ok(())
}

/// 分块复制的缓冲区大小（1 MiB，兼顾进度粒度与吞吐）。
const COPY_CHUNK_BYTES: usize = 1024 * 1024;

static STAGING_SEQ: AtomicU64 = AtomicU64::new(1);

/// Volume identity for same-volume decisions (drive letter or `\\server\share`).
pub fn volume_id(path: &Path) -> Option<String> {
    let raw = path.to_string_lossy();
    let normalized = raw.replace('/', "\\");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }

    let bytes = trimmed.as_bytes();
    // `\\server\share\...`
    if trimmed.starts_with("\\\\") {
        let rest = &trimmed[2..];
        let mut parts = rest.split('\\').filter(|p| !p.is_empty());
        let server = parts.next()?;
        let share = parts.next()?;
        return Some(format!("\\\\{}\\{}", server.to_ascii_lowercase(), share.to_ascii_lowercase()));
    }

    // `C:\...` or `C:...`
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Some(format!("{}:", bytes[0].to_ascii_lowercase() as char));
    }

    // Relative / unresolved — treat as unknown (force copy+verify path via rename probe).
    None
}

pub fn same_volume(a: &Path, b: &Path) -> bool {
    match (volume_id(a), volume_id(b)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

pub fn refuse_volume_root(path: &Path) -> Result<(), String> {
    if is_volume_root(path) {
        return Err(format!(
            "Refusing destructive op on a volume root: {}",
            display_path(path)
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn is_volume_root(path: &Path) -> bool {
    let parent = path.parent();
    if parent.map(|item| item.as_os_str().is_empty()).unwrap_or(true) {
        return true;
    }
    // `C:\` style after normalize — also catch paths whose components are only a prefix root.
    let comps: Vec<_> = path.components().collect();
    if comps.len() <= 1 {
        return true;
    }
    if comps.len() == 2 {
        if let (Component::Prefix(_), Component::RootDir) = (&comps[0], &comps[1]) {
            return true;
        }
    }
    false
}

/// POSIX has no drive letters: `/` and the root of each mounted volume
/// (`/Volumes/<name>` on macOS) are the destructive-op boundaries.
/// `sysinfo::Disks` lists mounted volumes, it does not decide whether a
/// *given path* is a volume root, so this stays a small local predicate.
#[cfg(not(windows))]
fn is_volume_root(path: &Path) -> bool {
    let comps: Vec<_> = path.components().collect();
    if comps.len() == 1 && comps.first() == Some(&Component::RootDir) {
        return true;
    }
    if comps.len() == 3 {
        if let (Component::RootDir, Component::Normal(first), Component::Normal(_)) =
            (&comps[0], &comps[1], &comps[2])
        {
            if first.to_string_lossy() == "Volumes" {
                return true;
            }
        }
    }
    false
}

fn display_path(path: &Path) -> String {
    crate::paths::display_path(path)
}

pub fn remove_path(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|err| format!("Failed to remove directory: {err}"))
    } else {
        fs::remove_file(path).map_err(|err| format!("Failed to remove file: {err}"))
    }
}

/// Hidden-ish staging sibling next to the final destination name.
pub fn staging_path(parent: &Path, final_name: &str) -> PathBuf {
    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    let safe_name = final_name.replace(['\\', '/', ':'], "_");
    parent.join(format!(
        ".afm-staging-{}-{}-{}",
        std::process::id(),
        seq,
        safe_name
    ))
}

/// 带进度回调的复制：文件按 1 MiB 分块，每块完成后上报增量字节。
pub fn copy_entry_with_progress(
    src: &Path,
    dest: &Path,
    on_bytes: BytesCallback,
) -> Result<(), String> {
    let mut ancestors = Vec::new();
    copy_followed(src, dest, on_bytes, &mut ancestors)
}

fn is_directory_link(path: &Path, meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 && fs::read_link(path).is_ok() {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

/// TR-203 跟随目录链接复制实际内容；同一真实目录再次进入则按 TR-204 停止，避免环。
fn copy_followed(
    src: &Path,
    dest: &Path,
    on_bytes: BytesCallback,
    ancestors: &mut Vec<PathBuf>,
) -> Result<(), String> {
    checkpoint(on_bytes)?;
    let meta = fs::symlink_metadata(src).map_err(|err| format!("Failed to stat entry: {err}"))?;
    let link = is_directory_link(src, &meta);
    let followed = if link {
        fs::metadata(src).map_err(|err| {
            format!("Cannot follow link {}: {err}", display_path(src))
        })?
    } else {
        meta
    };
    if followed.is_dir() {
        let real = fs::canonicalize(src)
            .map_err(|err| format!("Failed to resolve directory: {err}"))?;
        if ancestors.iter().any(|seen| seen == &real) {
            return Err(format!(
                "Directory link cycle: {}",
                display_path(src)
            ));
        }
        ancestors.push(real);
        let result = copy_dir_followed(src, dest, on_bytes, ancestors);
        ancestors.pop();
        return result;
    }
    if !followed.is_file() {
        return Err(format!("Not a file or directory: {}", display_path(src)));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create parent directory: {err}"))?;
    }
    copy_file_with_progress(src, dest, on_bytes)?;
    // 与 fs::copy 对齐：尽力保留只读等属性位。
    let _ = fs::set_permissions(dest, followed.permissions());
    Ok(())
}

fn copy_file_with_progress(src: &Path, dest: &Path, on_bytes: BytesCallback) -> Result<(), String> {
    if on_bytes.is_none() {
        fs::copy(src, dest).map_err(|err| format!("Failed to copy file: {err}"))?;
        return Ok(());
    }
    let mut reader =
        fs::File::open(src).map_err(|err| format!("Failed to open source file: {err}"))?;
    let mut writer =
        fs::File::create(dest).map_err(|err| format!("Failed to create destination file: {err}"))?;
    let mut buffer = vec![0u8; COPY_CHUNK_BYTES];
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|err| format!("Failed to read source file: {err}"))?;
        if read == 0 {
            break;
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|err| format!("Failed to write destination file: {err}"))?;
        if let Some(report) = on_bytes {
            report(read as u64)?;
        }
    }
    writer
        .flush()
        .map_err(|err| format!("Failed to flush destination file: {err}"))
}

fn copy_dir_followed(
    src: &Path,
    dest: &Path,
    on_bytes: BytesCallback,
    ancestors: &mut Vec<PathBuf>,
) -> Result<(), String> {
    fs::create_dir(dest).or_else(|err| {
        if dest.is_dir() {
            Ok(())
        } else {
            Err(err)
        }
    }).map_err(|err| format!("Failed to create directory: {err}"))?;
    for item in fs::read_dir(src).map_err(|err| format!("Failed to read directory: {err}"))? {
        let entry = item.map_err(|err| format!("Failed to read entry: {err}"))?;
        let from = entry.path();
        let to = dest.join(entry.file_name());
        copy_followed(&from, &to, on_bytes, ancestors)?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TreeFingerprint {
    files: u64,
    dirs: u64,
    bytes: u64,
}

fn fingerprint(path: &Path, on_bytes: BytesCallback) -> Result<TreeFingerprint, String> {
    let mut print = TreeFingerprint {
        files: 0,
        dirs: 0,
        bytes: 0,
    };
    let mut ancestors = Vec::new();
    fingerprint_followed(path, on_bytes, &mut ancestors, &mut print)?;
    Ok(print)
}

fn fingerprint_followed(
    path: &Path,
    on_bytes: BytesCallback,
    ancestors: &mut Vec<PathBuf>,
    print: &mut TreeFingerprint,
) -> Result<(), String> {
    checkpoint(on_bytes)?;
    let meta = fs::symlink_metadata(path).map_err(|err| format!("Failed to stat entry: {err}"))?;
    let link = is_directory_link(path, &meta);
    let followed = if link {
        fs::metadata(path).map_err(|err| {
            format!("Cannot follow link {}: {err}", display_path(path))
        })?
    } else {
        meta
    };
    if followed.is_dir() {
        let real = fs::canonicalize(path)
            .map_err(|err| format!("Failed to resolve directory: {err}"))?;
        if ancestors.iter().any(|seen| seen == &real) {
            return Err(format!("Directory link cycle: {}", display_path(path)));
        }
        ancestors.push(real);
        print.dirs += 1;
        let result = (|| {
            for item in fs::read_dir(path).map_err(|err| format!("Failed to verify directory: {err}"))? {
                let entry = item.map_err(|err| format!("Failed to verify entry: {err}"))?;
                fingerprint_followed(&entry.path(), on_bytes, ancestors, print)?;
            }
            Ok(())
        })();
        ancestors.pop();
        return result;
    }
    if !followed.is_file() {
        return Err(format!("Cannot verify entry: {}", display_path(path)));
    }
    print.files += 1;
    print.bytes += followed.len();
    Ok(())
}

/// 进度预扫描与复制使用同一套跟随/防环规则；失败按 0 计，前端显示不确定进度。
pub(super) fn followed_file_bytes(
    path: &Path,
    cancelled: &(dyn Fn() -> bool + Send + Sync),
) -> u64 {
    let cancel = |_: u64| {
        if cancelled() {
            Err("Cancelled".to_string())
        } else {
            Ok(())
        }
    };
    fingerprint(path, Some(&cancel)).map(|print| print.bytes).unwrap_or(0)
}

/// Byte-count / entry-count mirror check (durable enough before deleting source).
// 仅测试使用：发布构建不产生 dead_code 告警。
#[cfg_attr(not(test), allow(dead_code))]
pub fn verify_mirror(src: &Path, dest: &Path) -> Result<(), String> {
    verify_with_progress(src, dest, None)
}

fn verify_with_progress(src: &Path, dest: &Path, on_bytes: BytesCallback) -> Result<(), String> {
    if !dest.exists() {
        return Err(format!(
            "Verification failed: destination missing: {}",
            display_path(dest)
        ));
    }
    let left = fingerprint(src, on_bytes)?;
    let right = fingerprint(dest, on_bytes)?;
    if left != right {
        return Err(format!(
            "Verification failed: source {:?}, dest {:?}",
            left, right
        ));
    }
    checkpoint(on_bytes)
}

/// Commit staging into `dest`. If `replace`, swap out the existing dest only after staging is verified.
fn commit_staging(staging: &Path, dest: &Path, replace: bool) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| "Destination has no parent".to_string())?;

    if replace && dest.exists() {
        let backup = staging_path(
            parent,
            &format!(
                "replaced-{}",
                dest.file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "item".into())
            ),
        );
        fs::rename(dest, &backup)
            .map_err(|err| format!("Failed to park existing destination: {err}"))?;
        match fs::rename(staging, dest) {
            Ok(()) => {
                let _ = remove_path(&backup);
                Ok(())
            }
            Err(err) => {
                let _ = fs::rename(&backup, dest);
                let _ = remove_path(staging);
                Err(format!("Failed to commit staged move: {err}"))
            }
        }
    } else if dest.exists() {
        let _ = remove_path(staging);
        Err(format!(
            "Destination already exists: {}",
            display_path(dest)
        ))
    } else {
        match fs::rename(staging, dest) {
            Ok(()) => Ok(()),
            Err(err) => {
                let _ = remove_path(staging);
                Err(format!("Failed to commit staged copy: {err}"))
            }
        }
    }
}

fn same_volume_move(src: &Path, dest: &Path, replace: bool) -> Result<(), String> {
    if src == dest {
        return Ok(());
    }
    if replace && dest.exists() {
        let parent = dest
            .parent()
            .ok_or_else(|| "Destination has no parent".to_string())?;
        let backup = staging_path(
            parent,
            &format!(
                "replaced-{}",
                dest.file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "item".into())
            ),
        );
        fs::rename(dest, &backup)
            .map_err(|err| format!("Failed to park existing destination: {err}"))?;
        match fs::rename(src, dest) {
            Ok(()) => {
                let _ = remove_path(&backup);
                Ok(())
            }
            Err(err) => {
                let _ = fs::rename(&backup, dest);
                Err(format!("Failed to move: {err}"))
            }
        }
    } else {
        fs::rename(src, dest).map_err(|err| format!("Failed to move: {err}"))
    }
}

/// Cross-volume move with optional early stop for interrupt-invariant tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrossVolumeStop {
    /// Full successful move.
    None,
    /// After verified staging copy — source still intact (crash/cancel before commit).
    AfterVerify,
    /// After dest commit — both may exist briefly (crash before source delete).
    AfterCommit,
}

pub fn cross_volume_move_with_progress(
    src: &Path,
    dest: &Path,
    replace: bool,
    stop: CrossVolumeStop,
    on_bytes: BytesCallback,
) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| "Destination has no parent".to_string())?;
    let name = dest
        .file_name()
        .ok_or_else(|| "Destination has no file name".to_string())?
        .to_string_lossy()
        .into_owned();
    let staging = staging_path(parent, &name);
    if staging.exists() {
        remove_path(&staging)?;
    }

    if let Err(err) = copy_entry_with_progress(src, &staging, on_bytes) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    if let Err(err) = verify_with_progress(src, &staging, on_bytes) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    if stop == CrossVolumeStop::AfterVerify {
        // Simulate cancel/crash: scrub staging, leave source untouched.
        let _ = remove_path(&staging);
        return Err("Interrupted after verify (source left intact)".to_string());
    }

    commit_staging(&staging, dest, replace)?;
    if stop == CrossVolumeStop::AfterCommit {
        return Err("Interrupted after commit (destination durable; source retained)".to_string());
    }

    remove_path(src).map_err(|err| {
        format!("Moved copy ok but failed to remove source (destination is durable): {err}")
    })
}

pub fn safe_move_entry(src: &Path, dest: &Path, replace: bool) -> Result<(), String> {
    safe_move_entry_with_progress(src, dest, replace, None)
}

pub fn safe_move_entry_with_progress(
    src: &Path,
    dest: &Path,
    replace: bool,
    on_bytes: BytesCallback,
) -> Result<(), String> {
    if src == dest {
        return Ok(());
    }
    refuse_volume_root(src)?;
    refuse_volume_root(dest)?;
    checkpoint(on_bytes)?;
    if !replace && fs::symlink_metadata(dest).is_ok() {
        return Err(format!("Destination already exists: {}", display_path(dest)));
    }

    if same_volume(src, dest) {
        // 同卷 rename 瞬时完成，无进度可报；失败回退走 staging 复制时仍上报。
        match same_volume_move(src, dest, replace) {
            Ok(()) => Ok(()),
            Err(_) => cross_volume_move_with_progress(
                src,
                dest,
                replace,
                CrossVolumeStop::None,
                on_bytes,
            ),
        }
    } else {
        // Different / unknown volumes: try rename once, then staging copy+verify.
        if !replace && dest.exists() {
            return Err(format!(
                "Destination already exists: {}",
                display_path(dest)
            ));
        }
        match fs::rename(src, dest) {
            Ok(()) => Ok(()),
            Err(_) => cross_volume_move_with_progress(
                src,
                dest,
                replace,
                CrossVolumeStop::None,
                on_bytes,
            ),
        }
    }
}

// 仅测试使用：发布构建不产生 dead_code 告警。
#[cfg_attr(not(test), allow(dead_code))]
pub fn safe_copy_entry(src: &Path, dest: &Path, replace: bool) -> Result<(), String> {
    safe_copy_entry_with_progress(src, dest, replace, None)
}

pub fn safe_copy_entry_with_progress(
    src: &Path,
    dest: &Path,
    replace: bool,
    on_bytes: BytesCallback,
) -> Result<(), String> {
    if src == dest {
        return Ok(());
    }
    refuse_volume_root(dest)?;
    let parent = dest
        .parent()
        .ok_or_else(|| "Destination has no parent".to_string())?;
    let name = dest
        .file_name()
        .ok_or_else(|| "Destination has no file name".to_string())?
        .to_string_lossy()
        .into_owned();
    let staging = staging_path(parent, &name);
    if staging.exists() {
        remove_path(&staging)?;
    }
    if let Err(err) = copy_entry_with_progress(src, &staging, on_bytes) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    if let Err(err) = verify_with_progress(src, &staging, on_bytes) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    commit_staging(&staging, dest, replace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_workspace(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "afm-safe-io-{}-{}",
            label,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn chunk_cancel_preserves_source_and_old_destination() {
        let dir = temp_workspace("chunk-cancel");
        let src = dir.join("src");
        let dest = dir.join("dest");
        let content = vec![7; COPY_CHUNK_BYTES * 2];
        fs::write(&src, &content).unwrap();
        fs::write(&dest, b"previous").unwrap();
        for moving in [false, true] {
            let bytes = AtomicU64::new(0);
            let cancel = |n: u64| {
                if n == 0 {
                    return Ok(());
                }
                bytes.fetch_add(n, Ordering::Relaxed);
                Err("Cancelled".to_string())
            };
            let result = if moving {
                cross_volume_move_with_progress(&src, &dest, true, CrossVolumeStop::None, Some(&cancel))
            } else {
                safe_copy_entry_with_progress(&src, &dest, true, Some(&cancel))
            };
            assert_eq!(result.unwrap_err(), "Cancelled");
            assert_eq!(bytes.load(Ordering::Relaxed), COPY_CHUNK_BYTES as u64);
            assert_eq!(fs::read(&src).unwrap(), content);
            assert_eq!(fs::read(&dest).unwrap(), b"previous");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn volume_id_drive_and_unc() {
        assert_eq!(volume_id(Path::new(r"C:\Users\x")), Some("c:".into()));
        assert_eq!(volume_id(Path::new(r"d:/data")), Some("d:".into()));
        assert_eq!(
            volume_id(Path::new(r"\\Server\Share\folder")),
            Some(r"\\server\share".into())
        );
        assert!(same_volume(Path::new(r"C:\a"), Path::new(r"C:\b")));
        assert!(!same_volume(Path::new(r"C:\a"), Path::new(r"D:\b")));
    }

    #[cfg(windows)]
    #[test]
    fn refuse_volume_roots() {
        assert!(refuse_volume_root(Path::new(r"C:\")).is_err());
        assert!(refuse_volume_root(Path::new(r"D:\")).is_err());
        assert!(refuse_volume_root(Path::new(r"C:\Users")).is_ok());
    }

    #[cfg(not(windows))]
    #[test]
    fn refuse_volume_roots() {
        assert!(refuse_volume_root(Path::new("/")).is_err());
        assert!(refuse_volume_root(Path::new("/Volumes/External")).is_err());
        assert!(refuse_volume_root(Path::new("/Users")).is_ok());
        assert!(refuse_volume_root(&std::env::temp_dir()).is_ok());
    }

    #[test]
    fn same_volume_move_leaves_no_source() {
        let dir = temp_workspace("svm");
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let src = a.join("note.txt");
        fs::write(&src, b"hello").unwrap();
        let dest = b.join("note.txt");
        safe_move_entry(&src, &dest, false).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read(&dest).unwrap(), b"hello");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn interrupt_after_verify_keeps_source() {
        let dir = temp_workspace("interrupt");
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let src = a.join("tree");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("nested").join("x.bin"), b"payload").unwrap();
        let dest = b.join("tree");

        let err = cross_volume_move_with_progress(
            &src,
            &dest,
            false,
            CrossVolumeStop::AfterVerify,
            None,
        )
        .unwrap_err();
        assert!(err.contains("Interrupted"));
        assert!(src.exists(), "source must survive interrupt");
        assert!(src.join("nested").join("x.bin").is_file());
        assert!(!dest.exists(), "final dest must not appear after scrub");
        // No leftover staging dirs.
        let leftovers: Vec<_> = fs::read_dir(&b)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".afm-staging-")
            })
            .collect();
        assert!(leftovers.is_empty(), "staging scrubbed on interrupt");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn interrupt_after_commit_keeps_both_complete() {
        let dir = temp_workspace("after-commit");
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let src = a.join("file.dat");
        let mut f = fs::File::create(&src).unwrap();
        write!(f, "durable").unwrap();
        drop(f);
        let dest = b.join("file.dat");

        let err = cross_volume_move_with_progress(
            &src,
            &dest,
            false,
            CrossVolumeStop::AfterCommit,
            None,
        )
        .unwrap_err();
        assert!(err.contains("Interrupted"));
        assert!(src.exists(), "source retained when delete skipped");
        assert!(dest.is_file(), "destination durable before source delete");
        assert_eq!(fs::read(&dest).unwrap(), b"durable");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_move_does_not_drop_dest_on_failure_prep() {
        let dir = temp_workspace("replace");
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a.join("note.txt"), b"new").unwrap();
        fs::write(b.join("note.txt"), b"old").unwrap();
        safe_move_entry(&a.join("note.txt"), &b.join("note.txt"), true).unwrap();
        assert!(!a.join("note.txt").exists());
        assert_eq!(fs::read(b.join("note.txt")).unwrap(), b"new");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn safe_copy_replace_uses_staging() {
        let dir = temp_workspace("copy-replace");
        let src = dir.join("src.txt");
        let dest = dir.join("dest.txt");
        fs::write(&src, b"fresh").unwrap();
        fs::write(&dest, b"stale").unwrap();
        safe_copy_entry(&src, &dest, true).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"fresh");
        assert!(src.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn copy_follows_junction_and_stops_on_cycle() {
        let dir = temp_workspace("junction-cycle");
        let target = dir.join("target");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("data.txt"), b"junction-content").unwrap();
        let junction = dir.join("the-link");
        let linked = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .output()
            .expect("mklink");
        assert!(linked.status.success(), "{}", String::from_utf8_lossy(&linked.stderr));
        let copied = dir.join("copied");
        safe_copy_entry(&junction, &copied, false).unwrap();
        assert_eq!(fs::read(copied.join("data.txt")).unwrap(), b"junction-content");
        verify_mirror(&junction, &copied).unwrap();

        let cycle_root = dir.join("cycle");
        fs::create_dir_all(&cycle_root).unwrap();
        let loop_link = cycle_root.join("loop");
        let looped = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&loop_link)
            .arg(&cycle_root)
            .output()
            .expect("mklink cycle");
        assert!(looped.status.success(), "{}", String::from_utf8_lossy(&looped.stderr));
        let err = safe_copy_entry(&cycle_root, &dir.join("cycle-copy"), false).unwrap_err();
        assert!(err.contains("Directory link cycle"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn copy_broken_junction_fails_without_destination() {
        let dir = temp_workspace("junction-broken-copy");
        let target = dir.join("target");
        fs::create_dir_all(&target).unwrap();
        let junction = dir.join("the-link");
        let linked = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .output()
            .expect("mklink");
        assert!(linked.status.success(), "{}", String::from_utf8_lossy(&linked.stderr));
        fs::remove_dir_all(&target).unwrap();
        let copied = dir.join("copied");
        let err = safe_copy_entry(&junction, &copied, false).unwrap_err();
        assert!(!copied.exists(), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }
}
