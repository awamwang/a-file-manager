// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rust = readFileSync(join(root, "src-tauri/src/shell_icons/mod.rs"), "utf8");
const platformMod = readFileSync(join(root, "src-tauri/src/platform/mod.rs"), "utf8");
const windowsAdapter = readFileSync(join(root, "src-tauri/src/platform/windows.rs"), "utf8");
const macosAdapter = readFileSync(join(root, "src-tauri/src/platform/macos.rs"), "utf8");
const lib = readFileSync(join(root, "src-tauri/src/lib.rs"), "utf8");
const cargo = readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8");
const view = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");
const state = readFileSync(join(root, "src/state/shellIcons.ts"), "utf8");
const browse = readFileSync(join(root, "src/state/navigatorBrowse.ts"), "utf8");
const shellImg = readFileSync(
  join(root, "src/components/navigator/ShellIconImg.vue"),
  "utf8",
);

assert.ok(cargo.includes("file_icon_provider"));
assert.ok(lib.includes("shell_icons::shell_icon_get"));
// 7.23: OS image work lives in the adapters; `shell_icons` is only neutral
// RGBA → PNG encoding + cache, with zero Win32/AppKit imports.
assert.ok(
  windowsAdapter.includes("get_file_icon") && macosAdapter.includes("get_file_icon"),
  "both adapters must supply the native file-type icon",
);
assert.ok(
  windowsAdapter.includes("IShellItemImageFactory") && windowsAdapter.includes("SIIGBF_THUMBNAILONLY"),
  "AIA-143 must reuse Shell IShellItemImageFactory thumbnails in the Windows adapter",
);
assert.ok(
  windowsAdapter.includes("SIIGBF_INCACHEONLY"),
  "prefer Explorer thumbnail cache first",
);
assert.ok(
  platformMod.includes("fn system_thumbnail") && platformMod.includes("struct RgbaIcon"),
  "thumbnails/icons cross the trait as neutral RGBA",
);
assert.ok(
  !/use windows::/.test(rust) && !rust.includes("CoInitializeEx") && !rust.includes("HBITMAP"),
  "shell_icons must not contain OS image types (7.23)",
);
assert.ok(
  macosAdapter.includes("file_icon_provider") && /fn system_thumbnail[\s\S]{0,400}Err\(/.test(macosAdapter),
  "macOS must use the NSWorkspace icon and downgrade thumbnails explicitly",
);
assert.ok(
  !/Command::new\([^)]*qlmanage/.test(macosAdapter),
  "qlmanage failed sandbox initialization on the dev host; do not add it as a silent dependency",
);
assert.ok(
  !rust.includes("image_thumbnail_data_url") && !rust.includes("load_from_memory"),
  "must not self-decode images into thumbnails",
);
assert.ok(rust.includes("spawn_blocking"), "AIA-278: Shell work off async runtime");
assert.ok(
  !rust.includes("SHELL_ICON_PARALLELISM") && !rust.includes("resolve_icons_parallel"),
  "must not parallelize IShellItemImageFactory (breaks SageThumbs / shell handlers)",
);
assert.ok(rust.includes("type_icon_cache_key"), "same-extension shell icon reuse (icon-only)");
assert.ok(
  rust.includes("icon_source_path")
    && rust.includes("read_shortcut_target")
    && rust.includes("symlink_metadata"),
  "links must resolve their target so the real app/target icon is shown",
);
assert.ok(
  rust.includes("PER_FILE_EXTS") && rust.includes('"exe"') && rust.includes('"lnk"'),
  "per-application icons (exe/lnk) must not share an extension-wide glyph",
);
assert.ok(
  rust.includes("system_thumbnail_data_url")
    && /system_thumbnail_data_url[\s\S]*?\.or_else/.test(rust),
  "thumbnail path must try the platform adapter then fall back to the file icon",
);
assert.ok(state.includes("shell_icon_get_many"));
assert.ok(state.includes("clearShellIconQueue"), "cancel queue on folder change");
assert.ok(state.includes("cancelShellIconRequests"), "cancel out-of-view thumbs");
assert.ok(state.includes("BATCH_THUMB"), "small thumbnail batches");
assert.ok(state.includes("priority"), "viewport priority enqueue");
assert.ok(state.includes("SHELL_ICON_MAX_ENTRIES"), "AIA-279 entry budget");
assert.ok(state.includes("SHELL_ICON_MAX_BYTES"), "AIA-279 byte budget");
assert.ok(state.includes("trimToBudget"), "AIA-279 LRU trim");
assert.ok(rust.includes("BoundedIconCache") || rust.includes("MAX_ICON_CACHE_ENTRIES"));
assert.ok(view.includes("requestShellIcons"));
assert.ok(view.includes("ShellIconImg"), "per-row icon isolate");
assert.ok(view.includes("clearShellIconQueue"));
assert.ok(view.includes("cancelShellIconRequests"));
assert.ok(
  view.includes("preferThumbnail") && view.includes("entryWantsContentThumbnail"),
  "icon view: only media types prefer content thumbnails",
);
const thumbPolicy = readFileSync(
  join(root, "src/state/shellIconThumbPolicy.ts"),
  "utf8",
);
assert.ok(thumbPolicy.includes("entryWantsContentThumbnail"));
assert.ok(thumbPolicy.includes("mp4") && thumbPolicy.includes("png"));
assert.ok(state.includes("promotePriorityWindow"), "stable top-to-bottom priority window");
assert.ok(state.includes("takeNextBatch"), "folder/icon-first batch drain");
assert.ok(
  state.includes("suspendQueuedContentThumbnails"),
  "scroll fling can drop queued content thumbs",
);
assert.ok(
  rust.includes("thumbnail_cache_key") && rust.includes("source_stamp"),
  "thumbnail memory cache key must follow the source file fingerprint (external writes)",
);
assert.ok(
  /is_real_thumbnail[\s\S]*?disk_cache::store/.test(rust),
  "only real thumbnails may persist; a mid-write fallback type icon must not poison the disk cache",
);
const diskCache = readFileSync(join(root, "src-tauri/src/shell_icons/disk_cache.rs"), "utf8");
assert.ok(diskCache.includes("legacy_disk_key"), "pre-upgrade disk cache entries stay readable");
assert.ok(
  state.includes("invalidateShellIconPaths") && browse.includes("invalidateShellIconPaths"),
  "listing metadata changes must invalidate stale icon cache entries",
);
assert.ok(
  view.includes("allowContentThumbnails") || view.includes("contentThumbnailsAllowed"),
  "viewport/scroll gate for content thumbnails",
);
assert.ok(
  view.includes("computeThumbRequestWindow") && view.includes("syncThumbRequestsForPane"),
  "FIL-50: viewport geometry thumb window (full screen + row overscan)",
);
assert.ok(
  view.includes("scheduleViewportIconObservers") || view.includes("refreshViewportIconRequests"),
  "viewport thumb sync scheduler",
);
assert.ok(
  !/new\s+IntersectionObserver/.test(view),
  "FIL-50: must not rebind IntersectionObserver for thumbs (invalidates slow batches)",
);
assert.ok(
  !/requestIconsFor\(visibleEntries\.value\.map/.test(view),
  "must not request icons for the entire filtered listing",
);
assert.ok(shellImg.includes("decoding=\"async\"") || shellImg.includes("decoding='async'"));
assert.ok(shellImg.includes("iconUrlFor"));
assert.ok(shellImg.includes("shell-icon-slot"), "soft near-transparent placeholder before final icon");
assert.ok(!shellImg.includes("FluentIcon"), "must not show Fluent glyph then swap to shell/thumb");

console.log("Shell icons checks OK (AIA-65/182/143/278 + 7.23 platform adapters + scroll queue).");
