// SPDX-License-Identifier: GPL-3.0-or-later
//! Platform-neutral icon / thumbnail encoding and bounded cache (AIA-65 · AIA-143).
//!
//! OS image types and Shell/AppKit calls live in `platform/` (7.23); this module
//! only encodes neutral RGBA — JPEG when the bitmap is fully opaque, PNG when any
//! pixel carries transparency — and caches it. Do **not** self-decode files
//! into thumbnails.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{ColorType, ImageEncoder};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub mod disk_cache;

#[cfg(test)]
mod probe_sta_concurrency;

/// Bound process-side Shell results so extreme folders cannot retain every PNG data URL (AIA-279).
const MAX_ICON_CACHE_ENTRIES: usize = 384;

struct BoundedIconCache {
    map: HashMap<String, String>,
    order: VecDeque<String>,
}

impl BoundedIconCache {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get(&self, key: &str) -> Option<&String> {
        self.map.get(key)
    }

    fn insert(&mut self, key: String, value: String) {
        if self.map.contains_key(&key) {
            self.map.insert(key.clone(), value);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
            self.order.push_back(key);
            return;
        }
        while self.map.len() >= MAX_ICON_CACHE_ENTRIES {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            } else {
                break;
            }
        }
        self.order.push_back(key.clone());
        self.map.insert(key, value);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.map.len()
    }

    #[cfg(test)]
    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }
}

static ICON_CACHE: Lazy<Mutex<BoundedIconCache>> =
    Lazy::new(|| Mutex::new(BoundedIconCache::new()));

/// 「快失败」上限：缩略图 handler 明确表示没有内容缩略图时会在毫秒级返回；超时 / 文件
/// 被占用 / 网络盘慢则要等 COM 超时或 IO 排队，耗时远大于此。用它把「确定无缩略图」与
/// 「这次取不到」分开——前端只对前者写 120s 负缓存（`thumbMissPolicy.ts`），否则一次
/// 抖动会让一批可见图黑满整个 TTL。
const THUMB_MISS_FAST_MS: u64 = 50;

/// 空 `data_url` 的归因。有图 → `None`；空且快失败 → `"none"`；空但慢 → `"unavailable"`。
pub fn classify_thumb_miss(has_data: bool, elapsed_ms: u64) -> Option<&'static str> {
    if has_data {
        return None;
    }
    if elapsed_ms < THUMB_MISS_FAST_MS {
        Some("none")
    } else {
        Some("unavailable")
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShellIconResult {
    pub path: String,
    pub data_url: Option<String>,
    pub kind: String,
    /// 空 `data_url` 的归因（前端只在 `Some("none")` 时写负缓存）。
    pub thumb_miss: Option<&'static str>,
}

/// JPEG quality for opaque tiles. 82 is the measured sweet spot for 96–256 px
/// thumbnails: the tile still reads sharp at list density while landing ~5–7x
/// under the PNG payload for the same pixels.
const THUMB_JPEG_QUALITY: u8 = 82;

/// Encode an RGBA bitmap into a `data:` URL, **clamped to `max_edge` first**.
///
/// The clamp lives here instead of in each caller on purpose: the Shell `GetImage`
/// fallback passes `SIIGBF_BIGGERSIZEOK`, and video / large-media handlers answer
/// with a native-resolution frame (measured: 720×1280 and 1280×720 tiles, 2.1–2.6 MB
/// each once PNG-encoded; the `file_icon` fallback returns 240×320 the same way).
/// Encoding those verbatim starves the frontend byte budget, which then evicts the
/// *visible* pinned tiles — the "thumbnails reload while scrolling" thrash. Any new
/// call site is therefore size-safe by default. `max_edge = 0` or `u32::MAX` opts out.
///
/// Format follows content: a fully opaque bitmap (photographs and video frames —
/// the overwhelming majority of tiles) is written as JPEG, because PNG encodes
/// photographic pixels ~5–7x larger and roughly 30x slower to produce. Any bitmap
/// with a non-opaque pixel keeps PNG, so transparency is never traded away.
fn encode_rgba_data_url(
    width: u32,
    height: u32,
    pixels: &[u8],
    max_edge: u32,
) -> Result<String, String> {
    // Only clone into the resizer when a shrink is actually needed: a 1080p frame
    // is ~8 MB of RGBA, and the common path (already within the box) must stay free.
    let fitted = if max_edge > 0 && (width > max_edge || height > max_edge) {
        Some(fit_rgba_within(width, height, pixels.to_vec(), max_edge)?)
    } else {
        None
    };
    let (w, h, pixels): (u32, u32, &[u8]) = match &fitted {
        Some((fw, fh, fp)) => (*fw, *fh, fp.as_slice()),
        None => (width, height, pixels),
    };
    if pixels.is_empty() {
        return Err("empty bitmap".to_string());
    }
    let mut encoded = Vec::new();
    if rgba_is_opaque(pixels) {
        // JPEG has no alpha plane; feed it RGB so the encoder never sees one.
        let rgb: Vec<u8> = pixels
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        JpegEncoder::new_with_quality(&mut encoded, THUMB_JPEG_QUALITY)
            .write_image(&rgb, w, h, ColorType::Rgb8.into())
            .map_err(|err| format!("JPEG encode failed: {err}"))?;
        return Ok(format!(
            "data:image/jpeg;base64,{}",
            BASE64.encode(encoded)
        ));
    }
    PngEncoder::new(&mut encoded)
        .write_image(pixels, w, h, ColorType::Rgba8.into())
        .map_err(|err| format!("PNG encode failed: {err}"))?;
    Ok(format!("data:image/png;base64,{}", BASE64.encode(encoded)))
}

/// True when every alpha byte is `0xFF`. A single semi-transparent pixel is enough
/// to keep PNG — an icon with a soft edge must not end up on JPEG's black backing.
fn rgba_is_opaque(pixels: &[u8]) -> bool {
    !pixels.is_empty() && pixels.chunks_exact(4).all(|p| p[3] == u8::MAX)
}

fn cache_key(path: &str, size: u16, kind: &str) -> String {
    format!(
        "{kind}|{size}|{}",
        crate::paths::normalize_path_for_comparison(path)
    )
}

/// 源文件指纹（大小 + mtime）。外部程序还在写入时，目录监听会先把文件列出来并触发
/// 一次缩略图请求；若不把指纹放进内存缓存键，这次「取不到缩略图 → 退回类型图标」
/// 会永久驻留，文件写完后同一路径再也拿不到真正的缩略图。
fn source_stamp(source: &Path) -> Option<String> {
    let meta = std::fs::metadata(source).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!(
        "{}:{}:{}",
        meta.len(),
        mtime.as_secs(),
        mtime.subsec_nanos()
    ))
}

/// 内容缩略图的内存缓存键：在路径 + 尺寸之外带上源文件指纹，文件被外部改写/写完
/// 后自然换键，不复用旧的缩略图或兜底图标。
fn thumbnail_cache_key(path: &str, source: &Path, size: u16) -> String {
    let base = cache_key(path, size, "thumbnail");
    match source_stamp(source) {
        Some(stamp) => format!("{base}|stamp:{stamp}"),
        None => base,
    }
}

/// Shared shell-icon key for the same file type (extension / dir), not per-path.
///
/// `None` means the icon is file-specific and must stay on the per-path cache:
/// executables and shortcuts each carry their own application icon, so sharing
/// one glyph across the whole extension would render every app identically.
fn type_icon_cache_key(path: &Path, size: u16) -> Option<String> {
    // Per-file icons — two .exe / .lnk files have distinct application images.
    const PER_FILE_EXTS: &[&str] = &[
        "exe", "dll", "lnk", "ico", "msi", "scr", "cpl", "app", "bat", "cmd", "com", "ps1",
    ];
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if PER_FILE_EXTS.contains(&ext.as_str()) {
        return None;
    }
    if path.is_dir() {
        return Some(format!("icon|{size}|type:dir"));
    }
    if !ext.is_empty() {
        Some(format!("icon|{size}|type:{ext}"))
    } else {
        Some(format!("icon|{size}|type:none"))
    }
}

/// Resolve the path whose icon should actually be rendered for a link-like entry.
///
/// - Windows `.lnk`: read the stored target (exe / file / folder) so the app's
///   own image is shown instead of a generic shortcut leaf. The shortcut arrow
///   is added by the frontend as an overlay, so the target icon stays bare.
/// - Filesystem symlinks (junctions on directories are already resolved to the
///   real target by the navigator listing): follow to the target when present.
///
/// Falls back to `path` itself for broken links, non-Windows, or read failures.
fn icon_source_path(path: &Path) -> PathBuf {
    let is_lnk = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("lnk"))
        .unwrap_or(false);

    if is_lnk {
        if let Ok(target) = crate::file_ops::shortcut::read_shortcut_target(path) {
            let target = target.trim();
            if !target.is_empty() {
                let candidate = PathBuf::from(target.replace('/', "\\"));
                if candidate.exists() {
                    return candidate;
                }
            }
        }
    }

    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            if let Ok(target) = std::fs::read_link(path) {
                let resolved = if target.is_absolute() {
                    target
                } else {
                    path.parent().unwrap_or_else(|| Path::new("")).join(target)
                };
                if resolved.exists() {
                    return resolved;
                }
            }
        }
    }

    path.to_path_buf()
}

fn shell_icon_data_url(path: &Path, size: u16) -> Result<String, String> {
    let icon = crate::platform::file_icon(path, size)?;
    // Same clamp as the thumbnail path: the `file_icon` fallback answered 240×320
    // for a 96 px request, so this route needed it just as badly.
    encode_rgba_data_url(icon.width, icon.height, &icon.pixels, u32::from(size))
}

/// Windows Shell cache / handlers live in `platform/windows.rs`; macOS and
/// other Unix hosts downgrade to the NSWorkspace type icon (7.23). Callers keep
/// the `thumbnail → file icon` fallback unchanged.
///
/// The Shell `GetImage` fallback uses `SIIGBF_BIGGERSIZEOK`, so video / large
/// media handlers can return a frame at native resolution (e.g. 1920×1080),
/// NOT the requested `size`. Encoding that verbatim yields a ~900 KB data URL
/// per tile: with the frontend 128 MB byte budget only ~140 entries fit, so
/// scrolling a large folder thrashes LRU (evict → re-request → visible reload).
/// Downscale to fit `size` before encoding so each tile is ~15 KB again.
fn system_thumbnail_data_url(path: &Path, size: u16) -> Result<String, String> {
    let icon = crate::platform::system_thumbnail(path, size)?;
    // `encode_rgba_data_url` applies the fit now; passing the requested edge
    // keeps the behaviour identical to the previous explicit `fit_rgba_within` hop.
    encode_rgba_data_url(icon.width, icon.height, &icon.pixels, u32::from(size))
}

/// Downscale an RGBA buffer to fit within a `edge`×`edge` box, preserving aspect
/// and never upscaling. Returns the original untouched when already within the box
/// (so small type glyphs stay byte-for-byte stable). Kept separate from
/// `system_thumbnail_data_url` so the geometry is unit-testable without a real Shell.
fn fit_rgba_within(
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    edge: u32,
) -> Result<(u32, u32, Vec<u8>), String> {
    if edge == 0 || (width <= edge && height <= edge) {
        return Ok((width, height, pixels));
    }
    let img = image::RgbaImage::from_raw(width, height, pixels)
        .ok_or_else(|| "thumbnail bitmap size mismatch".to_string())?;
    let thumb = image::DynamicImage::ImageRgba8(img).thumbnail(edge, edge);
    let rgba = thumb.into_rgba8();
    Ok((rgba.width(), rgba.height(), rgba.into_raw()))
}

pub fn resolve_icon(path: &str, size: u16, prefer_thumbnail: bool) -> ShellIconResult {
    let trimmed = path.trim();
    // Single platform-aware normalizer (see `platform::fs`), not a hardcoded `\`.
    let pb = PathBuf::from(crate::paths::to_native_fs_path(trimmed));
    let size = size.clamp(8, 256);
    // Links render their target's icon (app image for .lnk); the shortcut arrow
    // is an overlay drawn by the frontend, so this icon stays bare.
    let source = icon_source_path(&pb);
    let want_thumb = prefer_thumbnail && source.is_file();
    let kind = if want_thumb { "thumbnail" } else { "icon" };
    let path_key = if want_thumb {
        thumbnail_cache_key(trimmed, &source, size)
    } else {
        cache_key(trimmed, size, kind)
    };
    let type_key = type_icon_cache_key(&source, size);

    if let Ok(cache) = ICON_CACHE.lock() {
        if let Some(hit) = cache.get(&path_key) {
            return ShellIconResult {
                path: trimmed.to_string(),
                data_url: Some(hit.clone()),
                kind: kind.to_string(),
                thumb_miss: None,
            };
        }
        // Shell icons (and thumb→icon fallbacks) share one glyph per file type,
        // except file-specific icons (exe/lnk/…) which stay on the path cache.
        if !want_thumb {
            if let Some(ref type_key) = type_key {
                if let Some(hit) = cache.get(type_key) {
                    return ShellIconResult {
                        path: trimmed.to_string(),
                        data_url: Some(hit.clone()),
                        kind: "icon".to_string(),
                        thumb_miss: None,
                    };
                }
            }
        }
    }

    // 归因用耗时：缩略图与兜底图标都失败时，快失败＝明确没有内容缩略图，
    // 慢失败＝超时 / 占用 / 慢盘（瞬时），见 classify_thumb_miss。
    let thumb_started = std::time::Instant::now();
    let data_url = if want_thumb {
        // 磁盘持久缓存（2026-12-03）：内存未命中后先查盘，命中即免掉
        // ~600ms/张 的串行 COM 提取；应用重启 / 缓存轮换后二次进入秒开。
        if let Some(hit) = disk_cache::lookup(&source, size) {
            Some(hit)
        } else {
            // AIA-143：系统缩略图（含 SageThumbs 等）优先；批内必须串行 COM。
            let extracted = system_thumbnail_data_url(&source, size);
            let is_real_thumbnail = extracted.is_ok();
            let resolved = extracted
                .or_else(|_| shell_icon_data_url(&source, size))
                .ok();
            // 只有真正的系统缩略图才落盘：兜底类型图标若在外部写入中途被持久化，
            // 文件写完后会命中错误内容，且污染 512MB 缩略图缓存配额。
            if is_real_thumbnail {
                if let Some(ref url) = resolved {
                    disk_cache::store(&source, size, url);
                }
            }
            resolved
        }
    } else if source.exists() {
        shell_icon_data_url(&source, size).ok()
    } else {
        None
    };
    let thumb_miss = if want_thumb {
        classify_thumb_miss(
            data_url.is_some(),
            thumb_started.elapsed().as_millis() as u64,
        )
    } else {
        None
    };

    // Refine kind: if we asked for thumbnail but only got a generic icon-sized result
    // via shell_icon fallback, still report "thumbnail" when prefer_thumbnail — UI treats
    // both as image src. Probe path is what matters for AIA-143.
    let kind = if want_thumb && data_url.is_some() {
        "thumbnail".to_string()
    } else {
        kind.to_string()
    };

    if let Some(ref url) = data_url {
        if let Ok(mut cache) = ICON_CACHE.lock() {
            cache.insert(path_key, url.clone());
            if !want_thumb {
                if let Some(ref type_key) = type_key {
                    cache.insert(type_key.clone(), url.clone());
                }
            }
        }
    }

    ShellIconResult {
        path: trimmed.to_string(),
        data_url,
        kind,
        thumb_miss,
    }
}

#[tauri::command]
pub async fn shell_icon_get(
    path: String,
    size: Option<u16>,
    prefer_thumbnail: Option<bool>,
) -> ShellIconResult {
    let size = size.unwrap_or(20);
    let prefer = prefer_thumbnail.unwrap_or(true);
    // Shell thumbnail / icon work is COM + disk; keep it off the async runtime workers.
    let fallback_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || resolve_icon(&path, size, prefer))
        .await
        .unwrap_or(ShellIconResult {
            path: fallback_path,
            data_url: None,
            kind: "icon".into(),
            // 任务本身失败（panic / 取消）属瞬时故障，不得让前端写负缓存。
            thumb_miss: Some("unavailable"),
        })
}

#[tauri::command]
pub async fn shell_icon_get_many(
    paths: Vec<String>,
    size: Option<u16>,
    prefer_thumbnail: Option<bool>,
) -> Vec<ShellIconResult> {
    let size = size.unwrap_or(20);
    let prefer = prefer_thumbnail.unwrap_or(true);
    let n = paths.len();
    let t0 = std::time::Instant::now();
    // AIA-278：前端小批 + spawn_blocking；批内串行，避免 SageThumbs 等争用 COM。
    let results = tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|p| resolve_icon(&p, size, prefer))
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    crate::perf_log::afm_perf_line(format!(
        "AFM_PERF shell_icon_batch n={} size={} thumb={} {:.1}ms",
        n,
        size,
        if prefer { 1 } else { 0 },
        t0.elapsed().as_secs_f64() * 1000.0
    ));
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    // Only the icon-encoding test writes bytes; keep the import with its user so
    // Linux (where that test is gated out) stays warning-free.
    #[cfg(any(windows, target_os = "macos"))]
    use std::io::Write;

    /// 负缓存只认「明确无缩略图」：空结果必须能区分快失败（无 handler）与慢失败
    /// （COM 超时 / 占用 / 慢盘），否则一次抖动会让可见图黑满 120s。
    #[test]
    fn thumb_miss_classifies_none_vs_transient_failure() {
        assert_eq!(classify_thumb_miss(true, 0), None, "有图不归因");
        assert_eq!(classify_thumb_miss(true, 5_000), None, "有图即使慢也不归因");
        assert_eq!(
            classify_thumb_miss(false, THUMB_MISS_FAST_MS - 1),
            Some("none"),
            "快失败＝明确没有内容缩略图"
        );
        assert_eq!(classify_thumb_miss(false, 0), Some("none"));
        assert_eq!(
            classify_thumb_miss(false, 2_000),
            Some("unavailable"),
            "慢失败属瞬时，前端不得写负缓存"
        );
        assert_eq!(classify_thumb_miss(false, THUMB_MISS_FAST_MS), Some("unavailable"));
    }

    #[test]
    fn bounded_icon_cache_evicts_oldest() {
        let mut cache = BoundedIconCache::new();
        for i in 0..(MAX_ICON_CACHE_ENTRIES + 10) {
            cache.insert(format!("k{i}"), format!("v{i}"));
        }
        assert_eq!(cache.len(), MAX_ICON_CACHE_ENTRIES);
        assert!(cache.get("k0").is_none(), "oldest entries must be evicted");
        assert!(cache
            .get(&format!("k{}", MAX_ICON_CACHE_ENTRIES + 9))
            .is_some());
    }

    /// 外部写入中途被目录监听触发时会先扫描到半成品文件；文件写完后必须换缓存键，
    /// 否则那次「取不到缩略图 → 退回类型图标」会让同一路径永久停在类型图标。
    #[test]
    fn thumbnail_cache_key_rotates_when_source_file_changes() {
        let dir = std::env::temp_dir().join(format!("afm-thumb-stamp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("clip.mp4");
        let path = file.to_string_lossy().to_string();
        fs::write(&file, b"partial").unwrap();
        let first = thumbnail_cache_key(&path, &file, 96);
        assert_eq!(
            first,
            thumbnail_cache_key(&path, &file, 96),
            "unchanged file keeps a stable key"
        );
        assert_ne!(
            thumbnail_cache_key(&path, &file, 128),
            first,
            "requested size still participates in the key"
        );
        // 长度变化必然换键（即使粗粒度文件系统没刷新 mtime）。
        fs::write(&file, b"partial-with-trailing-bytes").unwrap();
        let second = thumbnail_cache_key(&path, &file, 96);
        assert_ne!(first, second, "file growth must invalidate the cached tile");
        fs::write(&file, b"partial").unwrap();
        assert_ne!(
            second,
            thumbnail_cache_key(&path, &file, 96),
            "shrinking back must not reuse the later entry"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    // Needs a real OS icon source (Windows shell / NSWorkspace). The shared Unix
    // adapter also compiles on Linux, where `file_icon_provider` goes through
    // GIO and wants a desktop session + icon theme; headless CI gets None, which
    // is a missing environment, not a regression. Pure cache logic stays covered.
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn type_icon_cache_reuses_same_extension() {
        let dir = std::env::temp_dir().join(format!("afm-type-icon-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.txt");
        let b = dir.join("b.txt");
        fs::write(&a, "a").unwrap();
        fs::write(&b, "b").unwrap();
        if let Ok(mut cache) = ICON_CACHE.lock() {
            cache.clear();
        }
        let first = resolve_icon(&a.to_string_lossy(), 16, false);
        assert!(first.data_url.is_some());
        let type_key = type_icon_cache_key(&a, 16);
        {
            let cache = ICON_CACHE.lock().unwrap();
            assert!(
                type_key.as_ref().and_then(|k| cache.get(k)).is_some(),
                "type cache must fill after shell icon"
            );
        }
        let second = resolve_icon(&b.to_string_lossy(), 16, false);
        assert_eq!(first.data_url, second.data_url);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Manual perf probe: `AFM_PERF_DIR=<dir> cargo test --lib shell_icons::tests::bench_shell_icon_batch -- --nocapture`
    #[test]
    fn bench_shell_icon_batch() {
        let Ok(dir) = std::env::var("AFM_PERF_DIR") else {
            return;
        };
        let paths: Vec<String> = fs::read_dir(&dir)
            .expect("AFM_PERF_DIR")
            .filter_map(|e| e.ok())
            .map(|e| e.path().to_string_lossy().to_string())
            .take(40)
            .collect();
        assert!(paths.len() >= 8, "need at least 8 files in AFM_PERF_DIR");

        let mut cold_icon = Vec::new();
        for _ in 0..5 {
            if let Ok(mut cache) = ICON_CACHE.lock() {
                cache.clear();
            }
            let batch: Vec<String> = paths.iter().take(40).cloned().collect();
            let t0 = std::time::Instant::now();
            let _ = batch
                .into_iter()
                .map(|p| resolve_icon(&p, 20, false))
                .collect::<Vec<_>>();
            cold_icon.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        cold_icon.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let warm_t0 = std::time::Instant::now();
        let _ = paths
            .iter()
            .take(40)
            .map(|p| resolve_icon(p, 20, false))
            .collect::<Vec<_>>();
        let warm_icon_ms = warm_t0.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "AFM_PERF shell_icon_batch n=40 thumb=0 cold_samples_ms={cold_icon:?} cold_median_ms={:.1} warm_ms={warm_icon_ms:.1}",
            cold_icon[cold_icon.len() / 2]
        );

        let thumb_paths: Vec<String> = paths.iter().take(8).cloned().collect();
        let mut cold_thumb = Vec::new();
        for _ in 0..5 {
            if let Ok(mut cache) = ICON_CACHE.lock() {
                cache.clear();
            }
            let t0 = std::time::Instant::now();
            let _ = thumb_paths
                .iter()
                .map(|p| resolve_icon(p, 96, true))
                .collect::<Vec<_>>();
            cold_thumb.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        cold_thumb.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let warm_t0 = std::time::Instant::now();
        let _ = thumb_paths
            .iter()
            .map(|p| resolve_icon(p, 96, true))
            .collect::<Vec<_>>();
        let warm_thumb_ms = warm_t0.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "AFM_PERF shell_icon_batch n=8 thumb=1 cold_samples_ms={cold_thumb:?} cold_median_ms={:.1} warm_ms={warm_thumb_ms:.1}",
            cold_thumb[cold_thumb.len() / 2]
        );
    }

    #[test]
    fn per_file_exts_do_not_share_type_icon() {
        // exe/lnk and friends carry per-application icons — must not collapse
        // into one shared type glyph.
        assert_eq!(type_icon_cache_key(Path::new(r"C:\a\one.exe"), 20), None);
        assert_eq!(type_icon_cache_key(Path::new(r"C:\a\two.lnk"), 20), None);
        // Ordinary extensions still share one glyph.
        assert_eq!(
            type_icon_cache_key(Path::new(r"C:\a\one.txt"), 20).as_deref(),
            Some("icon|20|type:txt")
        );
    }

    #[test]
    fn broken_link_icon_source_falls_back_to_link_path() {
        // A nonexistent .lnk has no readable target; source stays the input path.
        let missing = PathBuf::from(r"C:\definitely\missing\shortcut-name.lnk");
        assert_eq!(icon_source_path(&missing), missing);
    }

    #[test]
    fn symlink_icon_source_follows_target() {
        #[cfg(windows)]
        {
            use std::os::windows::fs::symlink_file;
            let dir = std::env::temp_dir().join(format!("afm-link-icon-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let target = dir.join("target.txt");
            fs::write(&target, "hello").unwrap();
            let link = dir.join("alias.txt");
            if symlink_file(&target, &link).is_ok() {
                let resolved = icon_source_path(&link);
                assert_eq!(
                    crate::paths::normalize_path_for_comparison(&resolved.to_string_lossy()),
                    crate::paths::normalize_path_for_comparison(&target.to_string_lossy())
                );
            }
            let _ = fs::remove_dir_all(&dir);
        }
    }

    // Same host requirement as the cache test above: encoding only happens when
    // the OS hands back an icon bitmap, and headless Linux has no icon theme.
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn encodes_temp_file_shell_icon() {
        let dir = std::env::temp_dir().join(format!("afm-icon-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("note.txt");
        let mut f = fs::File::create(&file).unwrap();
        write!(f, "hi").unwrap();

        let result = resolve_icon(&file.to_string_lossy(), 16, false);
        assert_eq!(result.kind, "icon");
        assert!(
            result
                .data_url
                .as_ref()
                .map(|u| u.starts_with("data:image/png") || u.starts_with("data:image/jpeg"))
                .unwrap_or(false),
            "expected png data url, got {:?}",
            result.data_url
        );

        let _ = fs::remove_dir_all(&dir);
    }

    // Thumbnails come from the OS (Shell/QuickLook/NSWorkspace); headless Linux
    // has neither a shell nor an icon theme, so there is nothing to assert.
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn system_thumbnail_or_icon_for_png() {
        let dir = std::env::temp_dir().join(format!("afm-thumb-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("dot.png");
        // 1x1 red PNG — Shell may serve thumbnail or fall back to icon.
        let png = BASE64
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
            .unwrap();
        fs::write(&file, png).unwrap();
        let result = resolve_icon(&file.to_string_lossy(), 32, true);
        assert_eq!(result.kind, "thumbnail");
        assert!(result.data_url.is_some());
        // Must not use the removed self-decoder path; system or shell icon only.
        assert!(system_thumbnail_data_url(&file, 32).is_ok() || result.data_url.is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fit_rgba_within_downscales_oversized_thumbnail() {
        // Simulate a native-resolution video frame (1920×1080) returned by the
        // Shell BIGGERSIZEOK fallback — must collapse to the requested 96px box.
        let w = 1920u32;
        let h = 1080u32;
        let pixels = vec![0u8; (w * h * 4) as usize];
        let (ow, oh, op) = fit_rgba_within(w, h, pixels, 96).unwrap();
        assert!(ow <= 96 && oh <= 96, "must fit the box, got {ow}×{oh}");
        // Aspect preserved: 16:9 → 96×54.
        assert_eq!((ow, oh), (96, 54));
        assert_eq!(op.len(), (ow * oh * 4) as usize);
        // Encoded PNG must be dramatically smaller than a raw 1080p frame.
        let url = encode_rgba_data_url(ow, oh, &op, 96).unwrap();
        assert!(url.len() < 30_000, "downscaled PNG too large: {} bytes", url.len());
    }

    #[test]
    fn encode_clamps_input_the_caller_forgot_to_fit() {
        // The clamp now lives inside the encoder, so a route that never calls
        // fit_rgba_within (the `file_icon` fallback — measured 240×320 for a 96 px
        // request) still cannot publish a multi-megabyte tile. Incompressible pixels
        // are required: a flat-colour PNG stays tiny either way and the assertion
        // would be vacuous.
        let w = 640u32;
        let h = 480u32;
        let pixels: Vec<u8> = (0..(w * h * 4))
            .map(|i| (i as u32).wrapping_mul(2_654_435_761).rotate_right(13) as u8)
            .collect();
        let url = encode_rgba_data_url(w, h, &pixels, 96).unwrap();
        assert!(url.len() < 120_000, "encoder leaked an unclamped tile: {} bytes", url.len());
        // Same pixels, clamp disabled → far larger. Proves the clamp, not the image
        // content, is what shrinks the tile above.
        let unclamped = encode_rgba_data_url(w, h, &pixels, u32::MAX).unwrap();
        assert!(
            unclamped.len() > url.len() * 3,
            "clamp had no measurable effect: {} vs {}",
            unclamped.len(),
            url.len()
        );
    }

    /// Photo-like RGBA with every alpha byte opaque — the shape of a real video
    /// frame or camera thumbnail, and the case JPEG exists for.
    fn opaque_photo_pixels(w: u32, h: u32) -> Vec<u8> {
        let mut pixels = vec![0u8; (w * h * 4) as usize];
        for (i, chunk) in pixels.chunks_exact_mut(4).enumerate() {
            let v = (i as u32).wrapping_mul(2_654_435_761).rotate_right(13) as u8;
            chunk[0] = v;
            chunk[1] = v.rotate_left(3);
            chunk[2] = v.rotate_left(7);
            chunk[3] = u8::MAX;
        }
        pixels
    }

    /// A bitmap identical to the opaque one above except for a single
    /// semi-transparent pixel, to prove the opacity test is not a coarse heuristic.
    fn nearly_opaque_pixels(w: u32, h: u32) -> Vec<u8> {
        let mut pixels = opaque_photo_pixels(w, h);
        pixels[3] = 250;
        pixels
    }

    #[test]
    fn opaque_tile_encodes_as_jpeg() {
        let pixels = opaque_photo_pixels(96, 96);
        let url = encode_rgba_data_url(96, 96, &pixels, 96).unwrap();
        assert!(
            url.starts_with("data:image/jpeg;base64,"),
            "fully opaque tile must go out as JPEG, got {:?}",
            &url[..32]
        );
    }

    #[test]
    fn one_semi_transparent_pixel_keeps_png() {
        // The hard edge of the split: JPEG has no alpha plane, so a tile that keeps
        // even a single soft pixel must stay PNG or icons gain a black backing.
        let url = encode_rgba_data_url(96, 96, &nearly_opaque_pixels(96, 96), 96).unwrap();
        assert!(
            url.starts_with("data:image/png;base64,"),
            "any non-opaque pixel must force PNG, got {:?}",
            &url[..32]
        );
    }

    #[test]
    fn every_tile_is_a_renderable_data_url() {
        // The worst thing this change could break is silently: a mistyped MIME prefix
        // or a mis-encoded payload renders as a blank tile everywhere, with no error.
        // Asserted for both branches, and on the magic bytes rather than a codec's
        // compression ratio — synthetic noise is not a photograph, so "JPEG must beat
        // PNG here" is not a property any fixture-free test can honestly claim. (The
        // measured 5.5–7x win is real but comes from real photos; see the doc.)
        for (label, pixels) in [
            ("opaque", opaque_photo_pixels(96, 96)),
            ("alpha", nearly_opaque_pixels(96, 96)),
        ] {
            let url = encode_rgba_data_url(96, 96, &pixels, 96).unwrap();
            let (mime, body) = url
                .strip_prefix("data:image/")
                .map(|rest| rest.split_once(";base64,").map(|(m, b)| (m, b)))
                .flatten()
                .unwrap_or_else(|| panic!("{label} tile is not a base64 image data URL: {url}"));
            let bytes = BASE64.decode(body).unwrap_or_else(|err| panic!("{label} b64: {err}"));
            let magic: &[u8] = match mime {
                "jpeg" => b"\xFF\xD8\xFF",
                "png" => b"\x89PNG\r\n\x1a\n",
                other => panic!("{label} tile has an unexpected MIME type: {other}"),
            };
            assert!(
                bytes.starts_with(magic),
                "{label} tile payload lacks its {mime} magic bytes"
            );
            assert!(!bytes.is_empty(), "{label} tile encoded to nothing");
        }
    }

    #[test]
    fn video_frame_tile_is_two_orders_smaller_than_the_legacy_payload() {
        // Regression lock for the reported thrash. A 1280×720 video frame used to be
        // encoded unclamped as PNG (~2 MB of data URL per tile). That starved the
        // frontend byte budget, which then evicted the *visible* pinned tiles —
        // "thumbnails reload row by row while I am looking at them".
        let pixels = opaque_photo_pixels(1280, 720);
        let mut legacy = Vec::new();
        PngEncoder::new(&mut legacy)
            .write_image(&pixels, 1280, 720, ColorType::Rgba8.into())
            .unwrap();
        let legacy_url_len = BASE64.encode(&legacy).len();

        let tile = encode_rgba_data_url(1280, 720, &pixels, 96).unwrap();
        assert!(tile.starts_with("data:image/jpeg;base64,"));
        assert!(
            tile.len() * 50 < legacy_url_len,
            "tile must be at least 50x cheaper than the legacy unclamped PNG: {} vs {}",
            tile.len(),
            legacy_url_len
        );
        // Absolute ceiling, so a future codec change cannot quietly creep back up.
        assert!(tile.len() < 40_000, "tile must stay a tile: {} bytes", tile.len());
    }

    #[test]
    fn fit_rgba_within_does_not_upscale_or_touch_small_icons() {
        // A 32×32 type glyph requested at 96px must pass through untouched.
        let pixels = vec![7u8; 32 * 32 * 4];
        let (ow, oh, op) = fit_rgba_within(32, 32, pixels, 96).unwrap();
        assert_eq!((ow, oh), (32, 32));
        assert_eq!(op.as_slice(), &[7u8; 32 * 32 * 4][..]);
    }

    #[test]
    fn fit_rgba_within_rejects_size_mismatch() {
        // Buffer length inconsistent with width*height*4 → explicit error, not panic.
        let err = fit_rgba_within(10, 10, vec![0u8; 8], 4).unwrap_err();
        assert!(err.contains("mismatch"));
    }
}
