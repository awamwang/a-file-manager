// SPDX-License-Identifier: GPL-3.0-or-later
/** FIL-58 unit checks for navigator listing LRU. */
import assert from "node:assert/strict";
import {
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

clearListingCache();
console.log("navigator-listing-cache-checks OK");
