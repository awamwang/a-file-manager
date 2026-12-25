// SPDX-License-Identifier: GPL-3.0-or-later
//! Persistent on-disk thumbnail cache (2026-12-03).
//!
//! Root cause addressed: thumbnails were memory-only — every app restart and
//! every re-entry into a large directory (after the LRU had rotated) replayed
//! the full COM → base64 → IPC chain (~600 ms/photo measured). Explorer feels
//! instant because its `thumbcache_*.db` is an out-of-process persistent store.
//!
//! Design:
//! - Key = SHA-256(normalized path + size + source mtime) →
//!   `thumbnails/{size}/{hash}.{jpg|png}`; the extension follows the payload format,
//!   which is JPEG whenever the tile is fully opaque and PNG otherwise.
//!   Source mtime inside the key gives automatic invalidation on file change;
//!   the superseded file becomes an orphan reclaimed by size-cap pruning.
//! - Only content thumbnails (`want_thumb`, size ≥ `MIN_DISK_CACHED_SIZE`) are
//!   persisted; small shell icons stay in the in-memory type-icon cache.
//! - `resolve_icon` consults the disk cache after the in-memory cache misses
//!   and before the serial COM extraction; a hit reads the stored tile + base64
//!   encodes it (sub-ms) instead of the ~600 ms shell handler round trip. Lookup
//!   tries JPEG first, so a post-switch tile wins over the legacy PNG of the same key.
//! - Cleanup: total size cap (`DEFAULT_MAX_BYTES`). `prune` deletes files with
//!   the oldest cache-file mtime (≈ insertion time, FIFO) until under the cap.
//!   It runs once on startup and lazily after stores (debounced via an atomic
//!   flag on a background thread). A dedicated LRU stamp would need the
//!   `filetime` crate — deliberately not added to avoid re-vendoring.
//! - `shell_thumbnail_cache_stats` / `shell_thumbnail_cache_clear` commands
//!   expose manual inspection / cleanup for settings.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use sha2::{Digest, Sha256};

use crate::paths::to_native_fs_path;

/// Total size cap for the persisted thumbnail store. 512 MB ≈ 96px photos
/// (~60 KB/file) at ~8,500 files — several large directories before the
/// oldest entries rotate out.
pub const DEFAULT_MAX_BYTES: u64 = 512 * 1024 * 1024;

/// Thumbnails below this size stay memory-only (small shell icons rotate far
/// too fast to be worth persisting, and they share one glyph per file type).
pub const MIN_DISK_CACHED_SIZE: u16 = 64;

static CACHE_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
static LIVE_BYTES: AtomicU64 = AtomicU64::new(0);
static PRUNE_QUEUED: AtomicBool = AtomicBool::new(false);
/// Mirrors setting `power.thumbnailDiskCache`; runtime switch via
/// `shell_thumbnail_cache_set_enabled` (settings_set applies it on change).
static ENABLED: AtomicBool = AtomicBool::new(true);

const PNG_DATA_URL_PREFIX: &str = "data:image/png;base64,";
const JPEG_DATA_URL_PREFIX: &str = "data:image/jpeg;base64,";
/// Persisted payload formats, **in lookup priority order**. JPEG leads so that a
/// tile regenerated after the opaque→JPEG switch (clamped, ~5–7x smaller) wins over
/// the pre-switch `.png` stored under the identical hash; the PNG entry stays listed
/// so legacy tiles still resolve instead of cold-starting every folder the user
/// already paid to populate.
const DATA_URL_FORMATS: &[(&str, &str)] = &[(JPEG_DATA_URL_PREFIX, "jpg"), (PNG_DATA_URL_PREFIX, "png")];

/// Resolve which format a data URL persists as: `(payload prefix, file extension)`.
fn format_for(data_url: &str) -> Option<(&'static str, &'static str)> {
    DATA_URL_FORMATS
        .iter()
        .find(|(prefix, _)| data_url.starts_with(prefix))
        .copied()
}

fn dir_slot() -> &'static Mutex<Option<PathBuf>> {
    CACHE_DIR.get_or_init(|| Mutex::new(None))
}

fn cache_dir() -> Option<PathBuf> {
    dir_slot().lock().ok()?.clone()
}

/// Runtime enable/disable. Disabling also clears the persisted store
/// (the switch doubles as the privacy escape hatch) and this function **waits**
/// for the sweep: "off means the thumbnails are gone" must hold when the caller
/// returns, so a re-launch cannot resurrect a store the user just cleared.
///
/// Consequence for callers: never run this on the IPC main thread. It is reached
/// from `settings_set` and from the switch command below, both of which now hop
/// through `spawn_blocking` — inline on the main thread this froze the whole UI
/// for the size of the store (observed: 3187 files / 512 MB).
pub fn set_enabled(enabled: bool) {
    let was = ENABLED.swap(enabled, Ordering::AcqRel);
    if was && !enabled {
        clear_store();
    }
}

/// Wire the cache to the app cache dir. Called once from lib.rs setup.
/// If unset (tests / early calls), every operation is a no-op.
pub fn init(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(base) = app.path().cache_dir() else {
        return;
    };
    let dir = base.join("thumbnails");
    if fs::create_dir_all(&dir).is_ok() {
        if let Ok(mut slot) = dir_slot().lock() {
            if slot.is_none() {
                *slot = Some(dir);
            }
        }
        recount_live_bytes();
        spawn_prune_if_needed(DEFAULT_MAX_BYTES);
    }
}

/// Stable disk key for a source path at a thumbnail size.
/// Source mtime (secs + nanos) and file length participate in the hash: file
/// content changes rotate the key automatically without a separate invalidation pass.
/// The length matters for files written in place externally while the folder is
/// being watched — a coarse mtime or a copy tool that preserves timestamps must not
/// make the completed file resolve the partial tile persisted mid-copy.
pub fn disk_key(source: &Path, size: u16) -> Option<String> {
    let meta = fs::metadata(source).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?;
    let normalized = to_native_fs_path(&source.to_string_lossy());
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hasher.update([0u8]);
    hasher.update(size.to_le_bytes());
    hasher.update(meta.len().to_le_bytes());
    hasher.update(mtime.as_secs().to_le_bytes());
    hasher.update(mtime.subsec_nanos().to_le_bytes());
    Some(format!("{:x}", hasher.finalize()))
}

/// Pre-2026-12-26 key (no file length). Kept read-only so a populated store is
/// not thrown away on upgrade; new writes always use `disk_key`.
fn legacy_disk_key(source: &Path, size: u16) -> Option<String> {
    let meta = fs::metadata(source).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?;
    let normalized = to_native_fs_path(&source.to_string_lossy());
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hasher.update([0u8]);
    hasher.update(size.to_le_bytes());
    hasher.update(mtime.as_secs().to_le_bytes());
    hasher.update(mtime.subsec_nanos().to_le_bytes());
    Some(format!("{:x}", hasher.finalize()))
}

/// Look up a persisted thumbnail; returns the data URL on hit.
pub fn lookup(source: &Path, size: u16) -> Option<String> {
    if !ENABLED.load(Ordering::Relaxed) {
        return None;
    }
    let dir = cache_dir()?;
    if size < MIN_DISK_CACHED_SIZE {
        return None;
    }
    let sdir = dir.join(size.to_string());
    let hashes = [disk_key(source, size), legacy_disk_key(source, size)];
    // Walked in priority order, so a post-switch JPEG beats the legacy PNG of the
    // same key instead of resurrecting the oversized tile. The length-aware key is
    // checked before the legacy key so a completed file never reads a mid-copy tile.
    for hash in hashes.into_iter().flatten() {
        for (prefix, ext) in DATA_URL_FORMATS {
            let Ok(bytes) = fs::read(sdir.join(format!("{hash}.{ext}"))) else {
                continue;
            };
            return Some(format!("{prefix}{}", BASE64.encode(&bytes)));
        }
    }
    None
}

/// Persist a thumbnail data URL. Best effort: failures never affect callers.
pub fn store(source: &Path, size: u16, data_url: &str) {
    if !ENABLED.load(Ordering::Relaxed) {
        return;
    }
    let Some(dir) = cache_dir() else { return };
    if size < MIN_DISK_CACHED_SIZE {
        return;
    }
    let Some((prefix, ext)) = format_for(data_url) else {
        return; // unknown payload format: never persist under a misleading extension
    };
    let Some(hash) = disk_key(source, size) else { return };
    let Ok(bytes) = BASE64.decode(&data_url[prefix.len()..]) else {
        return;
    };
    let sdir = dir.join(size.to_string());
    if fs::create_dir_all(&sdir).is_err() {
        return;
    }
    let file = sdir.join(format!("{hash}.{ext}"));
    if !file.exists() {
        let Ok(mut f) = fs::File::create(&file) else { return };
        if f.write_all(&bytes).is_err() {
            let _ = fs::remove_file(&file);
            return;
        }
        LIVE_BYTES.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    // Retire the sibling format for the same key. Without this, converting an
    // existing store from PNG to JPEG leaves both tiles on disk and lets
    // LIVE_BYTES drift above the real footprint, which then makes prune over-delete.
    for (_, stale_ext) in DATA_URL_FORMATS.iter().filter(|(_, e)| *e != ext) {
        let stale = sdir.join(format!("{hash}.{stale_ext}"));
        let Ok(meta) = fs::metadata(&stale) else { continue };
        if fs::remove_file(&stale).is_ok() {
            let _ = LIVE_BYTES.try_update(
                Ordering::Relaxed,
                Ordering::Relaxed,
                |live: u64| Some(live.saturating_sub(meta.len())),
            );
        }
    }
    spawn_prune_if_needed(DEFAULT_MAX_BYTES);
}

fn recount_live_bytes() {
    let Some(dir) = cache_dir() else { return };
    let mut total = 0u64;
    for entry in walkdir::WalkDir::new(dir).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_file() {
            if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    LIVE_BYTES.store(total, Ordering::Relaxed);
}

fn spawn_prune_if_needed(max_bytes: u64) {
    if LIVE_BYTES.load(Ordering::Relaxed) <= max_bytes {
        return;
    }
    if PRUNE_QUEUED.swap(true, Ordering::AcqRel) {
        return; // a prune pass is already scheduled
    }
    std::thread::spawn(move || {
        prune(max_bytes);
        PRUNE_QUEUED.store(false, Ordering::Release);
    });
}

/// Delete files with the oldest cache-file mtime (≈ insertion time) until the
/// store is back under `max_bytes`. Orphans (superseded mtime keys) age out
/// through the same pass.
pub fn prune(max_bytes: u64) {
    let Some(dir) = cache_dir() else { return };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    for entry in walkdir::WalkDir::new(dir).into_iter().filter_map(Result::ok) {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let stamp = meta
            .modified()
            .unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((entry.into_path(), meta.len(), stamp));
    }
    let total: u64 = files.iter().map(|(_, len, _)| *len).sum();
    if total <= max_bytes {
        LIVE_BYTES.store(total, Ordering::Relaxed);
        return;
    }
    files.sort_by_key(|(_, _, stamp)| *stamp);
    let mut live = total;
    for (path, len, _) in &files {
        if live <= max_bytes {
            break;
        }
        if fs::remove_file(path).is_ok() {
            live = live.saturating_sub(*len);
        }
    }
    LIVE_BYTES.store(live, Ordering::Relaxed);
}

/// Aggregate stats for the settings surface.
#[derive(serde::Serialize, Default)]
pub struct ThumbnailCacheStats {
    pub files: u64,
    pub bytes: u64,
    pub dir: String,
    pub max_bytes: u64,
    pub enabled: bool,
}

#[tauri::command]
pub async fn shell_thumbnail_cache_stats() -> ThumbnailCacheStats {
    // Walks the whole store: kept off the IPC main thread so mounting the settings
    // page over a populated cache cannot freeze the UI.
    tauri::async_runtime::spawn_blocking(collect_stats)
        .await
        .unwrap_or_default()
}

fn collect_stats() -> ThumbnailCacheStats {
    let enabled = ENABLED.load(Ordering::Relaxed);
    let Some(dir) = cache_dir() else {
        return ThumbnailCacheStats {
            files: 0,
            bytes: 0,
            dir: String::new(),
            max_bytes: DEFAULT_MAX_BYTES,
            enabled,
        };
    };
    let mut files = 0u64;
    let mut bytes = 0u64;
    for entry in walkdir::WalkDir::new(&dir).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_file() {
            files += 1;
            if let Ok(meta) = entry.metadata() {
                bytes += meta.len();
            }
        }
    }
    ThumbnailCacheStats {
        files,
        bytes,
        dir: dir.to_string_lossy().into_owned(),
        max_bytes: DEFAULT_MAX_BYTES,
        enabled,
    }
}

/// Delete every persisted thumbnail (manual cleanup entry point).
#[tauri::command]
pub async fn shell_thumbnail_cache_clear() -> u64 {
    tauri::async_runtime::spawn_blocking(clear_store)
        .await
        .unwrap_or(0)
}

/// Apply the persisted `power.thumbnailDiskCache` setting at runtime.
#[tauri::command]
pub async fn shell_thumbnail_cache_set_enabled(enabled: bool) -> bool {
    // Awaited on purpose: the switch must not report success before the store is
    // really gone. Hopping to a blocking thread keeps the sweep off the WebView's
    // main thread, which is what used to freeze the settings page.
    tauri::async_runtime::spawn_blocking(move || {
        set_enabled(enabled);
        enabled
    })
    .await
    .unwrap_or(enabled)
}

fn clear_store() -> u64 {
    let Some(dir) = cache_dir() else { return 0 };
    let mut removed = 0u64;
    for entry in walkdir::WalkDir::new(dir).min_depth(1).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_file() && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    LIVE_BYTES.store(0, Ordering::Relaxed);
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "afm-thumbdisk-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Tests share one process-wide dir slot; hold this guard for the whole
    /// test body so parallel threads cannot swap the cache dir mid-flight.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn set_dir(dir: &Path) {
        *dir_slot().lock().unwrap() = Some(dir.to_path_buf());
        LIVE_BYTES.store(0, Ordering::Relaxed);
    }

    #[test]
    fn lookup_store_roundtrip_and_size_floor() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("roundtrip");
        set_dir(&dir);
        let img = dir.join("img.png");
        fs::write(&img, b"pixels").unwrap();
        let url = format!("{PNG_DATA_URL_PREFIX}{}", BASE64.encode(b"pixels"));

        // Below the size floor: no persistence, no lookup.
        store(&img, 20, &url);
        assert!(lookup(&img, 20).is_none());
        assert!(dir.join("20").join("anything").exists() == false);

        store(&img, 96, &url);
        assert_eq!(lookup(&img, 96).as_deref(), Some(url.as_str()));
        assert!(lookup(&img, 256).is_none(), "size participates in the key");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_key_stable_and_size_dependent() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("key");
        set_dir(&dir);
        let img = dir.join("img.png");
        fs::write(&img, b"v1").unwrap();
        let k1 = disk_key(&img, 96).unwrap();
        let k2 = disk_key(&img, 96).unwrap();
        assert_eq!(k1, k2, "same mtime must be stable within a run");
        assert_ne!(disk_key(&img, 128).unwrap(), k1, "size participates in key");
        let _ = fs::remove_dir_all(&dir);
    }

    /// 外部写入中途落盘的半成品缩略图，在文件写完后不得被完成态命中：
    /// 文件长度变化必须换键（即便 mtime 被拷贝工具保留 / 文件系统时间戳粒度粗）。
    #[test]
    fn disk_key_rotates_when_source_length_changes() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("key-len");
        set_dir(&dir);
        let clip = dir.join("clip.mp4");
        fs::write(&clip, b"partial").unwrap();
        let partial = disk_key(&clip, 96).unwrap();
        fs::write(&clip, b"partial-plus-more-bytes").unwrap();
        assert_ne!(
            disk_key(&clip, 96).unwrap(),
            partial,
            "completed file must not resolve the mid-copy tile"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// 升级前的磁盘缓存（键不含文件长度）仍应命中，避免升级后所有已填充目录冷重生成。
    #[test]
    fn legacy_lengthless_key_tile_still_resolves() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("legacy-key");
        set_dir(&dir);
        ENABLED.store(true, Ordering::Relaxed);
        let fdir = temp_dir("legacy-key-src");
        let img = fdir.join("old.jpg");
        fs::write(&img, b"photo").unwrap();
        let legacy_hash = legacy_disk_key(&img, 96).unwrap();
        let sdir = dir.join("96");
        fs::create_dir_all(&sdir).unwrap();
        fs::write(sdir.join(format!("{legacy_hash}.png")), b"legacy-tile").unwrap();

        let hit = lookup(&img, 96).expect("lengthless legacy entry must still resolve");
        assert!(hit.starts_with(PNG_DATA_URL_PREFIX));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }

    #[test]
    fn prune_drops_oldest_first() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("prune");
        set_dir(&dir);
        let payload = vec![b'x'; 100];
        // Create files sequentially; NTFS mtime resolution suffices to order
        // them deterministically for the FIFO prune stamp.
        for i in 0..3u32 {
            fs::write(dir.join(format!("{i}.png")), &payload).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        LIVE_BYTES.store(300, Ordering::Relaxed);
        prune(200); // cap 200 → 删掉最旧的 0.png 后恰好回到线下，只删一张
        assert!(!dir.join("0.png").exists(), "oldest file pruned");
        assert!(dir.join("1.png").exists());
        assert!(dir.join("2.png").exists());
        assert_eq!(LIVE_BYTES.load(Ordering::Relaxed), 200);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disable_blocks_paths_and_clears_store() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("toggle");
        set_dir(&dir);
        let fdir = temp_dir("toggle-src");
        let img = fdir.join("img.png");
        fs::write(&img, b"pixels").unwrap();
        let url = format!("{PNG_DATA_URL_PREFIX}{}", BASE64.encode(b"pixels"));
        ENABLED.store(true, Ordering::Relaxed);
        store(&img, 96, &url);
        assert!(lookup(&img, 96).is_some());
        // Turning the switch off must stop persistence AND clear what exists.
        set_enabled(false);
        assert!(lookup(&img, 96).is_none());
        store(&img, 256, &url);
        assert!(!dir.join("256").exists(), "disabled store must not write");
        assert!(!dir.join("96").join("anything.png").exists());
        assert_eq!(
            collect_stats().files,
            0,
            "disable must have cleared the persisted files"
        );
        // Re-enabling resumes normal operation.
        set_enabled(true);
        store(&img, 96, &url);
        assert_eq!(lookup(&img, 96).as_deref(), Some(url.as_str()));
        ENABLED.store(true, Ordering::Relaxed);
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }

    #[test]
    fn stats_and_clear() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("stats");
        set_dir(&dir);
        // Fixture lives OUTSIDE the cache root: stats() walks the whole tree.
        let fdir = temp_dir("stats-src");
        let img = fdir.join("img.png");
        fs::write(&img, b"pixels").unwrap();
        let url = format!("{PNG_DATA_URL_PREFIX}{}", BASE64.encode(b"pixels"));
        store(&img, 96, &url);
        // Exercises the blocking internals directly: the commands are now thin
        // `spawn_blocking` wrappers (they used to run the sweep on the IPC main
        // thread and froze the settings page), and a sync test cannot await them.
        let st = collect_stats();
        assert_eq!(st.files, 1);
        assert_eq!(st.bytes, 6);
        assert_eq!(clear_store(), 1);
        assert_eq!(collect_stats().files, 0);
        assert!(lookup(&img, 96).is_none(), "cleared entries must not resolve");
        let _ = fs::remove_dir_all(&dir);
    }

    /// End-to-end proof that the oversized-thumbnail fix flows all the way into
    /// the persistent disk cache — the store that, when left holding ~900 KB
    /// video frames, starved the frontend 128 MB byte budget and caused the
    /// "thumbnails reload while scrolling" thrash (F′ regression report).
    #[test]
    fn oversized_frame_persists_downscaled_to_disk() {
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("downscale");
        set_dir(&dir);
        ENABLED.store(true, Ordering::Relaxed);

        // A native-resolution video frame the Shell BIGGERSIZEOK fallback can return.
        let fdir = temp_dir("downscale-src");
        let source = fdir.join("clip.mp4");
        fs::write(&source, b"fake-video").unwrap();

        let w = 1920u32;
        let h = 1080u32;
        let raw = vec![9u8; (w * h * 4) as usize];
        // Same code path resolve_icon uses after system_thumbnail().
        let (fw, fh, fp) = crate::shell_icons::fit_rgba_within(w, h, raw, 96).unwrap();
        let data_url = crate::shell_icons::encode_rgba_data_url(fw, fh, &fp, 96).unwrap();

        // The encoded tile is small, not the ~900 KB pre-fix behemoth.
        assert!(data_url.len() < 30_000, "downscaled tile too big: {}", data_url.len());

        store(&source, 96, &data_url);

        // On-disk file must be the downscaled tile, not the original frame. The
        // extension is derived from the payload instead of hardcoded, so this test
        // cannot pass by accidentally reading a stale PNG after a format change.
        let hash = disk_key(&source, 96).unwrap();
        let (_, ext) = format_for(&data_url).expect("encoded tile must map to a known format");
        let on_disk = dir.join("96").join(format!("{hash}.{ext}"));
        let persisted = fs::metadata(&on_disk).expect("cached tile must exist").len();
        assert!(persisted < 20_000, "persisted tile too big: {persisted} bytes");

        // Re-entry (fresh process) reads the small tile back — cheap, no COM replay.
        let hit = lookup(&source, 96).expect("disk cache must hit");
        assert_eq!(hit, data_url);

        set_enabled(true);
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }

    /// A real opaque tile straight from the encoder (photo-like RGB noise, alpha
    /// pinned to 0xFF), so these exercise the JPEG branch production now takes.
    fn opaque_tile_url() -> String {
        let w = 96u32;
        let h = 96u32;
        let mut pixels = vec![0u8; (w * h * 4) as usize];
        for (i, chunk) in pixels.chunks_exact_mut(4).enumerate() {
            let v = (i as u32).wrapping_mul(2_654_435_761).rotate_right(13) as u8;
            chunk[0] = v;
            chunk[1] = v.rotate_left(3);
            chunk[2] = v.rotate_left(7);
            chunk[3] = u8::MAX;
        }
        crate::shell_icons::encode_rgba_data_url(w, h, &pixels, 96).unwrap()
    }

    #[test]
    fn jpeg_tile_persists_as_jpg_and_round_trips() {
        // The silent-failure mode this change hinged on: had the store kept matching
        // only the PNG prefix, every JPEG tile would be dropped on the floor and the
        // disk cache would quietly stop helping anyone — no error, no test red.
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("jpeg");
        set_dir(&dir);
        ENABLED.store(true, Ordering::Relaxed);
        let fdir = temp_dir("jpeg-src");
        let img = fdir.join("shot.jpg");
        fs::write(&img, b"photo").unwrap();
        let url = opaque_tile_url();
        assert!(url.starts_with(JPEG_DATA_URL_PREFIX), "fixture must be a JPEG tile");

        store(&img, 96, &url);
        let hash = disk_key(&img, 96).unwrap();
        assert!(
            dir.join("96").join(format!("{hash}.jpg")).exists(),
            "a JPEG payload must be persisted under a .jpg name"
        );
        assert_eq!(lookup(&img, 96).as_deref(), Some(url.as_str()));

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }

    #[test]
    fn legacy_png_tile_still_resolves_after_the_switch() {
        // The other half of the risk: dropping PNG from the lookup order would
        // cold-regenerate every folder a user already paid to populate on the first
        // launch after upgrading — precisely the cost this cache exists to avoid.
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("legacy");
        set_dir(&dir);
        ENABLED.store(true, Ordering::Relaxed);
        let fdir = temp_dir("legacy-src");
        let img = fdir.join("old.jpg");
        fs::write(&img, b"photo").unwrap();
        let hash = disk_key(&img, 96).unwrap();
        let sdir = dir.join("96");
        fs::create_dir_all(&sdir).unwrap();
        fs::write(sdir.join(format!("{hash}.png")), b"legacy-png-bytes").unwrap();

        let hit = lookup(&img, 96).expect("legacy PNG tile must still hit");
        assert!(
            hit.starts_with(PNG_DATA_URL_PREFIX),
            "a legacy hit must keep the PNG prefix"
        );
        assert_eq!(
            BASE64.decode(&hit[PNG_DATA_URL_PREFIX.len()..]).unwrap(),
            b"legacy-png-bytes"
        );

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }

    #[test]
    fn jpeg_store_retires_the_legacy_png_sibling() {
        // One thumbnail must not occupy two files, and the retired bytes have to
        // leave LIVE_BYTES or prune over-deletes against a phantom footprint.
        let _guard = TEST_LOCK.lock().unwrap();
        let dir = temp_dir("retire");
        set_dir(&dir);
        ENABLED.store(true, Ordering::Relaxed);
        let fdir = temp_dir("retire-src");
        let img = fdir.join("clip.mp4");
        fs::write(&img, b"video").unwrap();
        let hash = disk_key(&img, 96).unwrap();
        let sdir = dir.join("96");
        fs::create_dir_all(&sdir).unwrap();
        let legacy = sdir.join(format!("{hash}.png"));
        fs::write(&legacy, b"oversized-legacy-frame").unwrap();
        let legacy_bytes = fs::metadata(&legacy).unwrap().len();
        LIVE_BYTES.store(legacy_bytes, Ordering::Relaxed);

        let url = opaque_tile_url();
        store(&img, 96, &url);
        let tile_bytes = BASE64.decode(&url[JPEG_DATA_URL_PREFIX.len()..]).unwrap().len() as u64;

        assert!(!legacy.exists(), "stale PNG sibling must be retired on write");
        assert!(sdir.join(format!("{hash}.jpg")).exists());
        assert_eq!(
            lookup(&img, 96).as_deref(),
            Some(url.as_str()),
            "the JPEG must win over the legacy PNG of the same key"
        );
        assert_eq!(
            LIVE_BYTES.load(Ordering::Relaxed),
            tile_bytes,
            "byte accounting must net out the retired sibling"
        );

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&fdir);
    }
}
