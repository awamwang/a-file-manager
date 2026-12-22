// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 本机会话内 Navigator 目录 listing LRU（FIL-58）。
 * 切标签/回访同路径时先粉缓存，避免大目录重复 IPC + hydrate 卡顿。
 */

import { normalizePathKey } from "./pathKey.ts";

/** 热路径条数上限；超出按插入序淘汰最旧项。 */
export const LISTING_CACHE_MAX_ENTRIES = 12;
/** 缓存命中且未过期时可跳过后台 re-list（毫秒）。 */
export const LISTING_CACHE_FRESH_MS = 45_000;

type CacheEntry = {
  listing: unknown;
  cachedAt: number;
};

const cache = new Map<string, CacheEntry>();

export function listingCacheKey(path: string, showHidden: boolean): string {
  return `${normalizePathKey(path)}|h=${showHidden ? 1 : 0}`;
}

export function getCachedListing<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  // LRU：再插入到末尾。
  cache.delete(key);
  cache.set(key, hit);
  return hit.listing as T;
}

export function isListingCacheFresh(key: string, now = Date.now()): boolean {
  const hit = cache.get(key);
  if (!hit) return false;
  return now - hit.cachedAt <= LISTING_CACHE_FRESH_MS;
}

export function putCachedListing(key: string, listing: unknown, now = Date.now()): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { listing, cachedAt: now });
  while (cache.size > LISTING_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** 外部变更只把缓存标脏，条目仍可先画，避免切回目录时闪空。 */
export function markListingDirty(path: string): void {
  const needle = `${normalizePathKey(path)}|h=`;
  if (needle === "|h=") return;
  for (const [key, entry] of cache) {
    if (key.startsWith(needle)) entry.cachedAt = 0;
  }
}

/** 穿透或目录内搜索打开时，可见目录的变更通知要包含子树。 */
export function listingWatchNeedsSubtree(
  drillEnabled: boolean,
  secondaryDrillEnabled: boolean,
  filterQuery: string,
): boolean {
  return drillEnabled || secondaryDrillEnabled || filterQuery.trim().length > 0;
}

/** 当前可见窗格里可以交给目录监视的路径：盘符、UNC 和 `\\?\` 长路径。 */
export function visibleWatchPaths(...paths: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const path = raw?.trim() ?? "";
    if (!/^(?:[a-zA-Z]:[\\/]|\\\\[^\\/?]|\\\\\?\\)/.test(path)) continue;
    const key = normalizePathKey(path);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(path);
    if (out.length === 2) break;
  }
  return out;
}

type ListingSnapshot = {
  path: string;
  dirCount: number;
  fileCount: number;
  error?: string | null;
  entries: Array<{
    path: string;
    name: string;
    kind: string;
    size: number;
    modifiedMs?: number | null;
  }>;
};

/** 重列结果与当前画面一致时不替换 listing，避免滚动和选择被重排。 */
export function sameLocalListing(
  left: ListingSnapshot | null | undefined,
  right: ListingSnapshot | null | undefined,
): boolean {
  if (!left || !right) return false;
  if (
    normalizePathKey(left.path) !== normalizePathKey(right.path) ||
    left.dirCount !== right.dirCount ||
    left.fileCount !== right.fileCount ||
    (left.error ?? "") !== (right.error ?? "") ||
    left.entries.length !== right.entries.length
  ) {
    return false;
  }
  return left.entries.every((entry, index) => {
    const other = right.entries[index];
    return (
      !!other &&
      entry.path === other.path &&
      entry.name === other.name &&
      entry.kind === other.kind &&
      entry.size === other.size &&
      (entry.modifiedMs ?? null) === (other.modifiedMs ?? null)
    );
  });
}

/** 删改/刷新后作废；不传 path 则清空。 */
export function invalidateListingCache(path?: string): void {
  if (path == null || !path.trim()) {
    cache.clear();
    return;
  }
  const needle = `${normalizePathKey(path)}|h=`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(needle)) {
      cache.delete(key);
    }
  }
}

export function clearListingCache(): void {
  cache.clear();
}

/** 测试用：当前条目数。 */
export function listingCacheSize(): number {
  return cache.size;
}
