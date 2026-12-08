// SPDX-License-Identifier: GPL-3.0-or-later
//! Minimal experiment: validate whether SageThumbs (and other shell thumbnail
//! handlers) are safe to call concurrently from multiple STA apartments.
//!
//! ## How to run
//!
//! ```sh
//! # From src-tauri/ (cargo context where vendored deps are configured):
//! AFM_THUMB_PROBE_DIR="C:\\path\\to\\20+images-or-archives" \
//!   cargo test --lib -- --ignored --nocapture com_sta_concurrency_probe
//! ```
//!
//! Prerequisites:
//!   1. Desktop session (interactive Windows, not headless/CI).
//!   2. SageThumbs (or another third-party IThumbnailProvider) installed & enabled.
//!   3. A directory with ≥12 files of types the handler claims.
//!
//! ## Disk cache
//!
//! In test context (`cargo test --lib`), `disk_cache::init(app)` was never called,
//! so `cache_dir()` returns `None` and all disk lookups/stores are no-ops.
//! The probe therefore hits real COM every time.
//!
//! ## What it proves / disproves
//!
//! PASS  → 2-4 STA threads, each calling `IShellItemImageFactory::GetImage` on
//!         distinct files, return valid PNGs with no crashes/hangs/corruption.
//!         → "Controlled concurrency" (F′) is feasible at the COM handler level.
//! FAIL  → Any thread panics, hangs beyond timeout, or returns corrupted/empty data.
//!         → Must use process-level semaphore (serial) or process isolation.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// ─── Configuration ────────────────────────────────────────────────────────────

/// Concurrency levels to test (ascending). The first (1) is the serial baseline.
const CONCURRENCY_LEVELS: &[usize] = &[1, 2, 3, 4];

/// Per-item hard timeout: if a COM call on a single thread hasn't returned after
/// this duration, we suspect deadlock. Used for reporting only (can't truly
/// preempt a hung COM call — the thread join will block).
const ITEM_TIMEOUT_HINT: Duration = Duration::from_secs(15);

/// Minimum plausible PNG size for a 96px thumbnail.
const MIN_VALID_PAYLOAD_BYTES: usize = 512;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/// Extensions that third-party handlers (SageThumbs, etc.) typically claim.
fn third_party_handler_exts() -> HashSet<&'static str> {
    ["rar", "zip", "7z", "pdf", "webp", "svg", "tiff", "tif", "psd"]
        .iter()
        .copied()
        .collect()
}

/// Fallback: native image types (still goes through COM, just WIC handler).
fn native_image_exts() -> HashSet<&'static str> {
    ["jpg", "jpeg", "png", "bmp", "gif"]
        .iter()
        .copied()
        .collect()
}

fn collect_probe_files(dir: &Path, want: usize) -> Vec<PathBuf> {
    let priority = third_party_handler_exts();
    let fallback = native_image_exts();

    let mut pri_files = Vec::new();
    let mut fb_files = Vec::new();

    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
                .unwrap_or_default();
            if priority.contains(ext.as_str()) {
                pri_files.push(path);
            } else if fallback.contains(ext.as_str()) {
                fb_files.push(path);
            }
        }
    }

    // Prefer third-party handler targets; pad with native if not enough
    let mut result = pri_files;
    result.extend(fb_files);
    result.truncate(want);
    result
}

/// Run `resolve_icon` on a single path. Returns (path, valid, elapsed_ms, detail).
fn probe_one(path: &Path) -> (PathBuf, bool, u64, String) {
    let t0 = Instant::now();
    let result = super::resolve_icon(&path.to_string_lossy(), 96, true);
    let elapsed_ms = t0.elapsed().as_millis() as u64;

    let (valid, detail) = match &result.data_url {
        Some(url) => {
            // Both payload formats are valid: opaque tiles are JPEG since the
            // encoder switch, so a PNG-only probe would flag every healthy
            // thumbnail as broken and send the next investigation the wrong way.
            let (b64, magic, label): (&str, &[u8], &str) =
                if let Some(rest) = url.strip_prefix("data:image/jpeg;base64,") {
                    (rest, b"\xFF\xD8\xFF", "JPEG")
                } else if let Some(rest) = url.strip_prefix("data:image/png;base64,") {
                    (rest, b"\x89PNG\r\n\x1a\n", "PNG")
                } else {
                    ("", b"", "unknown")
                };
            use base64::Engine;
            match base64::engine::general_purpose::STANDARD.decode(b64) {
                Ok(bytes) if bytes.len() >= MIN_VALID_PAYLOAD_BYTES => {
                    if !magic.is_empty() && bytes.starts_with(magic) {
                        (true, format!("{label} {} bytes", bytes.len()))
                    } else {
                        (false, format!("missing {label} magic"))
                    }
                }
                Ok(bytes) => (false, format!("too small: {} bytes", bytes.len())),
                Err(e) => (false, format!("b64: {}", e)),
            }
        }
        None => {
            let miss = result.thumb_miss.unwrap_or("unknown");
            (false, format!("no_url, miss={}", miss))
        }
    };
    (path.to_path_buf(), valid, elapsed_ms, detail)
}

// ─── Core experiment ──────────────────────────────────────────────────────────

struct RoundResult {
    concurrency: usize,
    total: usize,
    valid: usize,
    wall_ms: u128,
    max_item_ms: u64,
    failures: Vec<(PathBuf, String)>,
}

fn run_round(files: &[PathBuf], concurrency: usize) -> RoundResult {
    // Clear memory cache so every item hits COM
    if let Ok(mut cache) = super::ICON_CACHE.lock() {
        cache.clear();
    }

    // Distribute round-robin
    let mut shards: Vec<Vec<PathBuf>> = vec![Vec::new(); concurrency];
    for (i, f) in files.iter().enumerate() {
        shards[i % concurrency].push(f.clone());
    }

    let results: Arc<Mutex<Vec<(PathBuf, bool, u64, String)>>> =
        Arc::new(Mutex::new(Vec::new()));

    let t0 = Instant::now();
    let handles: Vec<_> = shards
        .into_iter()
        .enumerate()
        .map(|(wid, shard)| {
            let results = Arc::clone(&results);
            std::thread::Builder::new()
                .name(format!("probe-w{}", wid))
                .spawn(move || {
                    // Each thread gets its own STA apartment via ensure_com_sta()
                    // called inside system_thumbnail(). Do NOT CoUninitialize.
                    for path in &shard {
                        let r = probe_one(path);
                        results.lock().unwrap().push(r);
                    }
                })
                .unwrap()
        })
        .collect();

    for h in handles {
        let _ = h.join(); // if a thread panicked, we'll see fewer results
    }
    let wall_ms = t0.elapsed().as_millis();

    let items = results.lock().unwrap();
    let valid = items.iter().filter(|(_, ok, ..)| *ok).count();
    let max_item_ms = items.iter().map(|(_, _, ms, _)| *ms).max().unwrap_or(0);
    let failures: Vec<_> = items
        .iter()
        .filter(|(_, ok, ..)| !*ok)
        .map(|(p, _, ms, d)| (p.clone(), format!("{}ms: {}", ms, d)))
        .collect();

    RoundResult {
        concurrency,
        total: items.len(),
        valid,
        wall_ms,
        max_item_ms,
        failures,
    }
}

// ─── Test entry ───────────────────────────────────────────────────────────────

#[test]
#[ignore = "requires interactive desktop + registered thumbnail handler + media files"]
fn com_sta_concurrency_probe() {
    let probe_dir = std::env::var("AFM_THUMB_PROBE_DIR").unwrap_or_else(|_| {
        eprintln!(
            "Set AFM_THUMB_PROBE_DIR to a directory with 12+ image/archive files.\n\
             Example: AFM_THUMB_PROBE_DIR=\"C:\\Users\\you\\Pictures\\mixed_media\""
        );
        panic!("AFM_THUMB_PROBE_DIR not set");
    });
    let dir = Path::new(&probe_dir);
    let files = collect_probe_files(dir, 24);
    if files.len() < 4 {
        panic!(
            "Found only {} probe files in '{}'. Need at least 4.",
            files.len(),
            probe_dir
        );
    }

    // Sanity: list handler-relevant files
    let pri_exts = third_party_handler_exts();
    let pri_count = files
        .iter()
        .filter(|f| {
            f.extension()
                .and_then(|e| e.to_str())
                .map(|e| pri_exts.contains(&e.to_lowercase().as_str()))
                .unwrap_or(false)
        })
        .count();

    println!("=== AFM STA Concurrency Probe ===");
    println!("  dir:           {}", probe_dir);
    println!("  files found:   {}", files.len());
    println!("  3rd-party ext: {} (rar/zip/7z/pdf/webp/svg/tiff/psd)", pri_count);
    println!("  disk cache:    OFF (no init in test context)");
    println!("  memory cache:  CLEARED before each round");
    println!();

    let mut verdicts = Vec::new();

    for &c in CONCURRENCY_LEVELS {
        if c > files.len() {
            continue;
        }
        // Give each round at least 8 items or all available
        let n = files.len().max(c * 4);
        let subset: Vec<PathBuf> = files.iter().take(n).cloned().collect();

        let r = run_round(&subset, c);

        let avg_item_ms = if r.total > 0 {
            r.wall_ms as f64 / r.total as f64
        } else {
            0.0
        };
        println!(
            "  c={}: wall={}ms  items={}/{}  valid={}/{}  max_single={}ms  avg={:.0}ms/item",
            c,
            r.wall_ms,
            r.total,
            subset.len(),
            r.valid,
            r.total,
            r.max_item_ms,
            avg_item_ms
        );

        if !r.failures.is_empty() {
            println!("    failures:");
            for (path, note) in r.failures.iter().take(5) {
                println!("      {} → {}", path.file_name().unwrap_or_default().to_string_lossy(), note);
            }
        }

        verdicts.push(r);
    }

    // ─── Cross-check: same file from 2 threads simultaneously ─────────────
    println!("\n  --- same-file concurrent x2 ---");
    if let Ok(mut cache) = super::ICON_CACHE.lock() {
        cache.clear();
    }
    let target = files[0].clone();
    let t0 = Instant::now();
    let handles: Vec<_> = (0..2)
        .map(|i| {
            let p = target.clone();
            std::thread::spawn(move || {
                let (path, valid, ms, detail) = probe_one(&p);
                (i, path, valid, ms, detail)
            })
        })
        .collect();
    let same_results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let same_wall = t0.elapsed().as_millis();
    for (i, path, valid, ms, detail) in &same_results {
        println!(
            "    w{}: {} valid={} {}ms {}",
            i,
            path.file_name().unwrap_or_default().to_string_lossy(),
            valid,
            ms,
            detail
        );
    }
    println!("    wall={:.1}ms", same_wall as f64);
    println!();

    // ─── Verdict ─────────────────────────────────────────────────────────
    println!("=== VERDICT ===");
    let baseline_valid = verdicts
        .first()
        .map(|r| r.valid * 100 / r.total.max(1))
        .unwrap_or(0);
    if baseline_valid < 50 {
        println!(
            "  ⚠️  Baseline serial only {}% valid — environment may not have handler for these files.",
            baseline_valid
        );
        println!("     Try a different directory with files SageThumbs claims.");
        return;
    }

    let mut all_passed = true;
    for (i, r) in verdicts.iter().enumerate() {
        if i == 0 {
            continue; // skip baseline
        }
        let valid_rate = r.valid * 100 / r.total.max(1);
        let has_slow = r.max_item_ms > ITEM_TIMEOUT_HINT.as_millis() as u64;
        if valid_rate >= 90 && !has_slow {
            // Speedup estimate
            let serial_wall = verdicts[0].wall_ms as f64;
            let speedup = serial_wall / r.wall_ms as f64;
            println!(
                "  ✅ c={}: valid={}%  speedup≈{:.1}x (serial {}ms → concurrent {}ms)",
                r.concurrency,
                valid_rate,
                speedup,
                serial_wall as u64,
                r.wall_ms
            );
        } else {
            all_passed = false;
            if has_slow {
                println!(
                    "  ❌ c={}: max item {}ms > {:?} — suspected deadlock/hang",
                    r.concurrency,
                    r.max_item_ms,
                    ITEM_TIMEOUT_HINT
                );
            } else {
                println!(
                    "  ❌ c={}: valid={}% — handler may NOT be thread-safe",
                    r.concurrency,
                    valid_rate
                );
            }
        }
    }

    if all_passed {
        println!("\n  CONCLUSION: multi-STA concurrency is SAFE for this handler.");
        println!("  → F′ can use N concurrent spawn_blocking workers.");
    } else {
        println!("\n  CONCLUSION: concurrency FAILED.");
        println!("  → Must use process-level semaphore or isolate to separate process.");
    }
}
