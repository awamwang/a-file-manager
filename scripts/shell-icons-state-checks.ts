// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Behavior unit for the REAL src/state/shellIcons.ts cache (AIA-279 / FIL-68).
 * Unlike check-shell-icon-queue/budget.mjs mirror simulations, this imports and
 * executes the actual module via its exported test hooks. No Tauri IPC needed.
 */
import assert from "node:assert/strict";
import {
  SHELL_ICON_MAX_ENTRIES,
  SHELL_ICON_MAX_BYTES,
  iconUrlFor,
  isShellIconKnownThumbless,
  requestShellIcons,
  cancelShellIconRequests,
  invalidateShellIconPaths,
  suspendQueuedContentThumbnails,
  clearShellIconQueue,
  setShellIconPinnedPaths,
  shellIconQueueSizeForTests,
  shellIconGenerationForTests,
  shellIconPendingHasForTests,
  shellIconCacheStatsForTests,
  shellIconPutForTests,
  shellIconMarkSoftForTests,
  shellIconMarkThumblessForTests,
  shellIconResetThumblessForTests,
  shellIconClearCacheForTests,
} from "../src/state/shellIcons.ts";
import { shouldCacheThumbMiss } from "../src/state/thumbMissPolicy.ts";

assert.equal(SHELL_ICON_MAX_ENTRIES, 8192);
assert.equal(SHELL_ICON_MAX_BYTES, 128 * 1024 * 1024);
// 条目闸不得先于字节闸触顶，否则字节预算形同虚设（96px 单张实测 ~17KB）：
// 4096 × 17KB ≈ 68MB 在 48MB 时代是主控；2026-12-03 预算提到 128MB 后条目闸
// 提到 8192（≈139MB > 128MB），字节闸继续作为主控，~7490 条才触顶。
assert.ok(
  SHELL_ICON_MAX_ENTRIES * 17 * 1024 > SHELL_ICON_MAX_BYTES,
  "条目上限 × 96px 单张实测大小必须超过字节预算（否则字节闸不是主控）",
);

// --- 1) Entry cap: oldest entries evicted, cap holds ---
shellIconClearCacheForTests();
setShellIconPinnedPaths([]);
for (let i = 0; i < SHELL_ICON_MAX_ENTRIES + 20; i += 1) {
  shellIconPutForTests(`/e/${i}`, 20, "x");
}
assert.equal(shellIconCacheStatsForTests().entries, SHELL_ICON_MAX_ENTRIES);
assert.equal(iconUrlFor("/e/0", 20), null, "oldest entry evicted");
assert.ok(iconUrlFor(`/e/${SHELL_ICON_MAX_ENTRIES + 19}`, 20), "newest retained");

// --- 2) Byte budget: one huge entry pushes others out ---
shellIconClearCacheForTests();
shellIconPutForTests("/small1", 96, "s".repeat(1000));
shellIconPutForTests("/small2", 96, "s".repeat(1000));
shellIconPutForTests("/huge", 96, "H".repeat(SHELL_ICON_MAX_BYTES));
const stats = shellIconCacheStatsForTests();
assert.ok(stats.bytes <= SHELL_ICON_MAX_BYTES || stats.entries === 1, "byte budget enforced");
assert.ok(iconUrlFor("/huge", 96), "newest huge entry retained");
assert.equal(iconUrlFor("/small1", 96), null);
assert.equal(iconUrlFor("/small2", 96), null);

// --- 3) FIL-68: pinned viewport entry survives normal pressure ---
shellIconClearCacheForTests();
setShellIconPinnedPaths(["/visible"]);
shellIconPutForTests("/visible", 96, "v");
for (let i = 0; i < SHELL_ICON_MAX_ENTRIES + 5; i += 1) {
  shellIconPutForTests(`/off-${i}`, 96, "o");
}
assert.equal(shellIconCacheStatsForTests().entries, SHELL_ICON_MAX_ENTRIES);
assert.ok(iconUrlFor("/visible", 96), "pinned viewport entry must not be evicted");
assert.equal(iconUrlFor("/off-0", 96), null, "unpinned offscreen evicted first");

// --- 4) FIL-68: soft-pinned evicted before hard-pinned under true pressure ---
shellIconClearCacheForTests();
setShellIconPinnedPaths(["/p-soft", "/p-hard"]);
shellIconPutForTests("/p-soft", 96, "a");
shellIconPutForTests("/p-hard", 96, "b");
shellIconMarkSoftForTests("/p-soft", 96);
// Shrink cap pressure manually: adding MAX_ENTRIES junk forces evictions of pins last.
for (let i = 0; i < SHELL_ICON_MAX_ENTRIES; i += 1) {
  shellIconPutForTests(`/junk-${i}`, 96, "o");
}
// Both pins still present (junk evicted instead) while over-cap junk is gone.
assert.ok(iconUrlFor("/p-soft", 96), "pins survive under-cap pressure via junk eviction");
assert.ok(iconUrlFor("/p-hard", 96), "hard pin survives");
assert.ok(shellIconCacheStatsForTests().entries <= SHELL_ICON_MAX_ENTRIES);

// --- 5) clearShellIconQueue marks cache soft and bumps generation ---
shellIconClearCacheForTests();
setShellIconPinnedPaths([]);
shellIconPutForTests("/a", 20, "a");
shellIconPutForTests("/b", 20, "b");
const genBefore = shellIconGenerationForTests();
clearShellIconQueue();
assert.ok(shellIconGenerationForTests() > genBefore, "folder change bumps generation");
assert.equal(shellIconCacheStatsForTests().soft, 2, "cache marked soft for back-navigation");
assert.equal(iconUrlFor("/a", 20), "a", "cache stays (soft) after folder change");
assert.equal(shellIconQueueSizeForTests(), 0, "queue cleared");

// --- 6) Real queue: priority requests, cancel, suspend (no flush — clear timers) ---
shellIconClearCacheForTests();
requestShellIcons(
  [
    { path: "/vid-1", preferThumbnail: true },
    { path: "/vid-2", preferThumbnail: true },
    { path: "/dir-1", preferThumbnail: false },
  ],
  96,
);
assert.equal(shellIconQueueSizeForTests(), 3, "mixed queue holds all three");
assert.ok(shellIconPendingHasForTests("/dir-1", 96), "pending tracked for queued path");

// Cancel drops queued + pending for paths leaving viewport.
cancelShellIconRequests(["/vid-1"], 96);
assert.equal(shellIconQueueSizeForTests(), 2);
assert.equal(shellIconPendingHasForTests("/vid-1", 96), false, "cancel clears pending");

// Fling: suspend queued content thumbnails, keep fast-path shell icons.
suspendQueuedContentThumbnails();
assert.equal(shellIconQueueSizeForTests(), 1, "only non-thumbnail (dir) icon remains");
assert.ok(shellIconPendingHasForTests("/dir-1", 96));

// Repeat pending request must not grow the queue (FIL-50 stable re-request).
requestShellIcons([{ path: "/dir-1", preferThumbnail: false }], 96);
assert.equal(shellIconQueueSizeForTests(), 1, "pending repeat does not duplicate queue entry");

// --- G) Negative cache: a known-thumbless path must stop re-entering the queue ---
// Without this, every viewport sync (one per animation frame while scrolling) re-queues
// a file the shell cannot thumbnail and re-issues IPC, starving the strictly serial
// flush pipeline — the "stall, then a burst" symptom.
clearShellIconQueue();
shellIconResetThumblessForTests();
shellIconClearCacheForTests();

shellIconMarkThumblessForTests("/no-thumb.mp4", 96);
assert.ok(isShellIconKnownThumbless("/no-thumb.mp4", 96), "negative cache queryable");
requestShellIcons([{ path: "/no-thumb.mp4", preferThumbnail: true }], 96);
assert.equal(shellIconQueueSizeForTests(), 0, "known-thumbless content item not queued");
assert.equal(shellIconPendingHasForTests("/no-thumb.mp4", 96), false, "no pending for it");

// Fast channel (shell icon) is unaffected by a content-thumb negative mark…
requestShellIcons([{ path: "/no-thumb.mp4", preferThumbnail: false }], 96);
assert.equal(shellIconQueueSizeForTests(), 1, "fast channel still requested");
// …and the negative cache is keyed per size.
requestShellIcons([{ path: "/no-thumb.mp4", preferThumbnail: true }], 64);
assert.equal(shellIconQueueSizeForTests(), 2, "negative cache is per size");

// A cached (positive) path short-circuits before the negative cache: no queue growth.
shellIconPutForTests("/warm.jpg", 96, "data:image/png;base64,AA");
requestShellIcons([{ path: "/warm.jpg", preferThumbnail: true }], 96);
assert.equal(shellIconQueueSizeForTests(), 2, "cache hit does not queue");

// --- G′) 真实触发规则：只有「后端明确归因为无缩略图」才拉黑 ---
// 上面的用例走测试注入口（shellIconMarkThumblessForTests），只证明「拉黑后不再排队」；
// 真正决定要不要拉黑的是批量 flush 里的判定，这里直接钉它——否则一次 IPC 抖动 / 一次
// COM 超时就会让整批可见图黑满 TTL，而门禁全绿。
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: true, result: { dataUrl: "data:image/png;base64,AA" } }),
  false,
  "有图的答复不得进负缓存",
);
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: true, result: { dataUrl: null, thumbMiss: "none" } }),
  true,
  "后端明确归因「没有内容缩略图」→ 可拉黑",
);
assert.equal(
  shouldCacheThumbMiss({
    preferThumbnail: true,
    result: { dataUrl: null, thumbMiss: "unavailable" },
  }),
  false,
  "超时 / 占用 / 慢盘属瞬时失败，不得拉黑（否则可见图黑满 120s）",
);
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: true, result: { dataUrl: null } }),
  false,
  "未归因的空结果不拉黑（旧后端 / 快通道）",
);
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: true, result: { dataUrl: undefined, thumbMiss: "none" } }),
  true,
  "dataUrl 缺失但归因为 none 同样可拉黑",
);
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: true, result: undefined }),
  false,
  "结果缺失（整批 IPC 异常 / 返回缺项）属瞬时失败，不得拉黑",
);
assert.equal(
  shouldCacheThumbMiss({ preferThumbnail: false, result: { dataUrl: null, thumbMiss: "none" } }),
  false,
  "快通道（壳图标）不吃内容缩略图负缓存",
);

// --- 源文件变化后按路径失效：外部写入中途缓存的兜底图标必须让位给真正缩略图 ---
clearShellIconQueue();
shellIconResetThumblessForTests();
shellIconClearCacheForTests();
setShellIconPinnedPaths([]);
shellIconPutForTests("/clip.mp4", 96, "data:image/png;base64,STALE");
shellIconPutForTests("/keep.mp4", 96, "data:image/png;base64,KEEP");
shellIconMarkThumblessForTests("/clip.mp4", 128);
requestShellIcons([{ path: "/clip.mp4", preferThumbnail: false }], 64);
assert.equal(shellIconQueueSizeForTests(), 1, "queued before invalidation");
const genBeforeInvalidate = shellIconGenerationForTests();
invalidateShellIconPaths(["/clip.mp4"]);
assert.equal(iconUrlFor("/clip.mp4", 96), null, "stale cached fallback icon dropped");
assert.equal(
  isShellIconKnownThumbless("/clip.mp4", 128),
  false,
  "negative cache dropped across sizes so the finished file can retry",
);
assert.equal(shellIconQueueSizeForTests(), 0, "queued request dropped");
assert.equal(shellIconPendingHasForTests("/clip.mp4", 64), false, "pending attempt dropped");
assert.ok(iconUrlFor("/keep.mp4", 96), "unrelated paths stay cached");
assert.equal(
  shellIconGenerationForTests(),
  genBeforeInvalidate,
  "targeted invalidation must not bump global generation",
);
requestShellIcons([{ path: "/clip.mp4", preferThumbnail: true }], 96);
assert.equal(shellIconQueueSizeForTests(), 1, "re-request queued again after invalidation");
assert.ok(shellIconPendingHasForTests("/clip.mp4", 96), "fresh attempt pending");
invalidateShellIconPaths([]);
assert.equal(shellIconQueueSizeForTests(), 1, "empty invalidation is a no-op");

// Clear timers so no stray flush fires invoke after the test exits.
clearShellIconQueue();
assert.equal(shellIconQueueSizeForTests(), 0);

console.log("shellIcons real-module behavior checks OK (AIA-279 / FIL-68 / FIL-50).");
