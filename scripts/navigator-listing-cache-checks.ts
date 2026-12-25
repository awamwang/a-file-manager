// SPDX-License-Identifier: GPL-3.0-or-later
/** FIL-58 unit checks for navigator listing LRU. */
import assert from "node:assert/strict";
import {
  changedListingPaths,
  clearListingCache,
  getCachedListing,
  isListingCacheFresh,
  LISTING_CACHE_MAX_ENTRIES,
  listingCacheKey,
  listingCacheSize,
  listingWatchNeedsSubtree,
  markListingDirty,
  sameLocalListing,
  visibleWatchPaths,
  putCachedListing,
} from "../src/state/navigatorListingCache.ts";

type SampleListing = {
  path: string;
  dirCount: number;
  fileCount: number;
  entries: Array<{ name: string; kind: string; size: number; path: string }>;
};

function sample(path: string, n: number): SampleListing {
  return {
    path,
    dirCount: 0,
    fileCount: n,
    entries: Array.from({ length: n }, (_, i) => ({
      name: `f${i}.txt`,
      kind: "file",
      size: i,
      path: `${path}\\f${i}.txt`,
    })),
  };
}

clearListingCache();
assert.equal(listingCacheSize(), 0);

const keyA = listingCacheKey("G:\\Projects\\Tools\\a-file-manager\\.perf-fixtures\\large", false);
const keyB = listingCacheKey("G:\\Projects\\Tools\\a-file-manager\\.perf-fixtures\\med", false);
putCachedListing(keyA, sample("G:\\large", 5000));
assert.ok(getCachedListing<SampleListing>(keyA));
assert.ok(isListingCacheFresh(keyA));
assert.equal(getCachedListing(keyB), null);

for (let i = 0; i < LISTING_CACHE_MAX_ENTRIES + 3; i += 1) {
  putCachedListing(listingCacheKey(`G:\\tmp\\dir${i}`, false), sample(`G:\\tmp\\dir${i}`, 10));
}
assert.ok(listingCacheSize() <= LISTING_CACHE_MAX_ENTRIES);
assert.equal(getCachedListing(keyA), null, "oldest entries must evict under max");

const staleKey = listingCacheKey("G:\\stale", true);
putCachedListing(staleKey, sample("G:\\stale", 3), Date.now() - 120_000);
assert.ok(getCachedListing(staleKey));
assert.equal(isListingCacheFresh(staleKey), false);

const large = sample("D:\\left", 100);
const shown = listingCacheKey(large.path, true);
const hidden = listingCacheKey(large.path, false);
const other = listingCacheKey("D:\\leftover", false);
for (const key of [shown, hidden, other]) putCachedListing(key, large);
markListingDirty("d:/left/");
assert.equal(getCachedListing(shown), large);
assert.equal(isListingCacheFresh(shown), false);
assert.equal(isListingCacheFresh(hidden), false);
assert.equal(isListingCacheFresh(other), true);
putCachedListing(shown, large);
assert.ok(isListingCacheFresh(shown));
assert.deepEqual(visibleWatchPaths("D:\\left", "d:/left/"), ["D:\\left"]);
assert.deepEqual(visibleWatchPaths("D:\\left", "C:\\right"), ["D:\\left", "C:\\right"]);
assert.deepEqual(visibleWatchPaths("awam://remote", "\\\\server\\share"), ["\\\\server\\share"]);
assert.deepEqual(visibleWatchPaths("\\\\?\\C:\\long"), ["\\\\?\\C:\\long"]);
assert.deepEqual(visibleWatchPaths("afm://guide", "D:relative"), []);
assert.deepEqual(visibleWatchPaths("", "C:\\"), ["C:\\"]);
assert.equal(listingWatchNeedsSubtree(false, false, ""), false);
assert.equal(listingWatchNeedsSubtree(true, false, ""), true);
assert.equal(listingWatchNeedsSubtree(false, true, ""), true);
assert.equal(listingWatchNeedsSubtree(false, false, "  pdf "), true);
assert.ok(sameLocalListing(large, sample(large.path, 100)));
assert.ok(!sameLocalListing(large, sample(large.path, 99)));
const updated = sample(large.path, 100);
updated.entries[99]!.size++;
assert.ok(!sameLocalListing(large, updated));
assert.ok(!sameLocalListing(null, updated));

// --- 外部变更后需要失效的条目：同目录新增 / 大小或 mtime 变化 ---
type StampedListing = {
  path: string;
  entries: Array<{ path: string; kind: string; size: number; modifiedMs?: number | null }>;
};
const media = (): StampedListing => ({
  path: "D:\\media",
  entries: [
    { path: "D:\\media\\old.mp4", kind: "file", size: 100, modifiedMs: 1_000 },
    { path: "D:\\media\\clip.mp4", kind: "file", size: 10, modifiedMs: 2_000 },
  ],
});
assert.deepEqual(changedListingPaths(null, media()), [], "首次加载不清缓存");
assert.deepEqual(
  changedListingPaths(media(), { path: "D:\\other", entries: media().entries }),
  [],
  "切目录不清另一目录的软缓存",
);
assert.deepEqual(changedListingPaths(media(), media()), [], "元数据未变不清缓存");
const grown = media();
grown.entries[1]!.size = 20;
grown.entries.push({ path: "D:\\media\\added.mp4", kind: "file", size: 30, modifiedMs: 3_000 });
assert.deepEqual(
  changedListingPaths(media(), grown),
  ["D:\\media\\clip.mp4", "D:\\media\\added.mp4"],
  "外部写完后大小变化与新增条目都要失效（新增含删除后重建）",
);
const retouched = media();
retouched.entries[0]!.modifiedMs = 9_999;
assert.deepEqual(
  changedListingPaths(media(), retouched),
  ["D:\\media\\old.mp4"],
  "mtime 变化也要失效",
);

clearListingCache();
console.log("navigator-listing-cache-checks OK");
