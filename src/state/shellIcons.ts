// SPDX-License-Identifier: GPL-3.0-or-later
/** Lazy shell icon / thumbnail data URLs (AIA-65 · AIA-278 · AIA-279).
 *  Size-aware cache with hard entry + byte budgets and LRU eviction. */

import { reactive } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { perfSpan, perfMark, perfEnabled } from "./perfProbe.ts";
import { shouldCacheThumbMiss } from "./thumbMissPolicy.ts";

export type ShellIconResult = {
  path: string;
  dataUrl: string | null;
  kind: string;
  /**
   * 空 dataUrl 的归因（后端 `shell_icons/mod.rs::classify_thumb_miss`）：
   * `"none"` = 明确没有内容缩略图；`"unavailable"` = 这次取不到（COM 超时 / 占用 / 慢盘）。
   * 有图或快通道为 null/缺失。
   */
  thumbMiss?: "none" | "unavailable" | null;
};

type QueueItem = {
  path: string;
  size: number;
  preferThumbnail: boolean;
  /** Monotonic attempt id; stale in-flight results are dropped after leave/reenter. */
  attempt: number;
};

export type RequestShellIconsOptions = {
  /** Push to the front so the current viewport wins over stale scroll leftovers. */
  priority?: boolean;
};

/** 单条壳图标请求；可按条目关闭缩略图（目录/公共壳图标走快通道）。 */
export type ShellIconRequest = {
  path: string;
  preferThumbnail?: boolean;
};

/**
 * Hard caps — extreme folders must not retain every decoded bitmap (AIA-279).
 * `SHELL_ICON_MAX_BYTES` (below) is the real memory governor. At 96px a
 * thumbnail is only ~17 KB, so the old 512-entry cap bound at ~8.5 MB — under
 * 18% of the 48 MB byte budget — evicting ~3 screens in and forcing cold IPC
 * re-requests when scrolling back (the "row-by-row reload" symptom).
 *
 * 8196 条配 128 MB（2026-12-03）：8192 × ~17 KB ≈ 139 MB > 128 MB，字节闸仍是
 * 主控（约 7490 条 96px 小图时开始淘汰）；照片目录单张 ~60 KB 时字节闸在
 * ~2200 条触顶——任何图尺寸的最坏内存都由字节闸封顶，与条目数无关。
 */
export const SHELL_ICON_MAX_ENTRIES = 8192;
/** Approximate UTF-16 / string weight of cached data URLs. */
export const SHELL_ICON_MAX_BYTES = 128 * 1024 * 1024;

/** `${size}|${path}` → data URL (or blob: URL). */
export const iconByPath = reactive<Record<string, string>>({});

type CacheMeta = {
  bytes: number;
  /** Left viewport / previous folder — prefer for eviction. */
  soft: boolean;
};

/** Insertion order = LRU (oldest = first key). */
const lruOrder = new Map<string, true>();
const cacheMeta = new Map<string, CacheMeta>();
let liveBytes = 0;

/** Queued or in-flight keys. Cleared on settle, cancel, or full clear. */
const pending = new Set<string>();
/** Latest attempt id per cache key — leave/reenter bumps this so old IPC cannot stick. */
const attemptByKey = new Map<string, number>();
let nextAttempt = 1;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const queue: QueueItem[] = [];
/** Bumped on folder change / full cancel so in-flight IPC results are dropped. */
let generation = 0;
/** F′: number of flushWorker instances currently in-flight (replaces old `flushing` boolean lock). */
let activeCount = 0;
/** F′: max concurrent IPC batches for cold thumbnail generation. */
const MAX_CONCURRENT_BATCHES = 3;
let applyTimer: ReturnType<typeof requestAnimationFrame> | null = null;
const pendingApplies: Array<{ key: string; dataUrl: string }> = [];

/** 诊断（仅 afm.perfProbe=1 时写）：连续拿不到 dataUrl 的路径计数，定位坏图 / 慢缩略图 handler（常见于视频）。 */
const diagThumbFailCounts = new Map<string, number>();

/**
 * G：内容缩略图负缓存——`size|path` → 拉黑截止时间(ms)。
 *
 * 后端明确回答「该路径没有内容缩略图」（结果里有该项但 dataUrl 为空）时记下，TTL 内不再
 * 排队。否则取不到图的条目会在**每次视口同步**（滚动中每帧）重新入队、重新发 IPC：
 * flush worker 的并发名额有限（F′: MAX_CONCURRENT_BATCHES），这些注定失败的请求长期霸占名额，
 * 把可见行的补齐往后推，表现为「停滞很久后突然出来一批」。
 *
 * 只缓存「明确无缩略图」这一确定结论；整批 IPC 异常 / 返回里缺该路径属瞬时失败，
 * 不拉黑（下一次同步照常重试）。目录内容变化由 TTL 兜底。
 */
const THUMB_MISS_TTL_MS = 120_000;
const THUMB_MISS_MAX_ENTRIES = 4096;
const thumblessUntil = new Map<string, number>();

function noteThumbless(key: string): void {
  if (thumblessUntil.size >= THUMB_MISS_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, expiresAt] of thumblessUntil) {
      if (expiresAt <= now) thumblessUntil.delete(k);
    }
    if (thumblessUntil.size >= THUMB_MISS_MAX_ENTRIES) {
      const oldest = thumblessUntil.keys().next();
      if (!oldest.done) thumblessUntil.delete(oldest.value);
    }
  }
  thumblessUntil.set(key, Date.now() + THUMB_MISS_TTL_MS);
}

function isThumblessCached(key: string): boolean {
  const expiresAt = thumblessUntil.get(key);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    thumblessUntil.delete(key);
    return false;
  }
  return true;
}

/** Thumbnail IPC is expensive (Shell handlers); keep batches small so cancel can bite. */
const BATCH_ICON = 40;
const BATCH_THUMB = 8;
const FLUSH_DELAY_MS = 40;

function cacheKey(path: string, size: number): string {
  return `${size}|${path}`;
}

function estimateBytes(dataUrl: string): number {
  return dataUrl.length;
}

function dropEntry(key: string): void {
  const meta = cacheMeta.get(key);
  if (meta) liveBytes = Math.max(0, liveBytes - meta.bytes);
  cacheMeta.delete(key);
  lruOrder.delete(key);
  // Drop decoded / encoded bitmap payload (data URLs today; revoke blob: if introduced).
  const url = iconByPath[key];
  if (url && typeof URL !== "undefined" && url.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore revoke races
    }
  }
  delete iconByPath[key];
}

function touchKey(key: string): void {
  if (!lruOrder.has(key)) return;
  lruOrder.delete(key);
  lruOrder.set(key, true);
  const meta = cacheMeta.get(key);
  if (meta) meta.soft = false;
}

function markSoftKey(key: string): void {
  const meta = cacheMeta.get(key);
  if (meta) meta.soft = true;
}

/** 当前视口请求窗路径（主+副栏）。FIL-68：这些条目淘汰时最后考虑。 */
const pinnedPaths = new Set<string>();

function keyPathOf(key: string): string {
  return key.slice(key.indexOf("|") + 1);
}

function isPinnedKey(key: string): boolean {
  return pinnedPaths.has(keyPathOf(key));
}

/**
 * 淘汰优先级（FIL-68）：
 * 1. 软标记且未固定（上一屏 / 上一目录残留）
 * 2. 未固定的 LRU 最旧
 * 3. 固定但被标软
 * 4. 固定的 LRU 最旧（真超预算时的最后手段）
 * 固定 = 当前视口：普通压力下绝不能淘汰，否则可见缩略图会回落成
 * 半透明占位图，并在占位/缩略图之间反复震荡。
 */
function pickVictim(): string | null {
  let softPinned: string | null = null;
  let pinned: string | null = null;
  for (const [key] of lruOrder) {
    if (!isPinnedKey(key)) {
      if (cacheMeta.get(key)?.soft) return key;
      continue;
    }
    if (cacheMeta.get(key)?.soft) {
      if (softPinned == null) softPinned = key;
    } else if (pinned == null) {
      pinned = key;
    }
  }
  for (const [key] of lruOrder) {
    if (!isPinnedKey(key)) return key;
  }
  return softPinned ?? pinned;
}

function trimToBudget(): void {
  while (
    lruOrder.size > SHELL_ICON_MAX_ENTRIES ||
    liveBytes > SHELL_ICON_MAX_BYTES
  ) {
    const victim = pickVictim();
    if (!victim) break;
    dropEntry(victim);
  }
}

function putCache(key: string, dataUrl: string): void {
  if (cacheMeta.has(key)) dropEntry(key);
  const bytes = estimateBytes(dataUrl);
  // Keep data URLs (no sync atob on rAF). img decoding="async" stays off the paint path.
  iconByPath[key] = dataUrl;
  cacheMeta.set(key, { bytes, soft: false });
  lruOrder.set(key, true);
  liveBytes += bytes;
  trimToBudget();
}

function queueIndex(key: string): number {
  return queue.findIndex((item) => cacheKey(item.path, item.size) === key);
}

function enqueue(item: QueueItem, priority: boolean): void {
  const key = cacheKey(item.path, item.size);
  const existing = queueIndex(key);
  if (existing >= 0) {
    const row = queue[existing]!;
    row.attempt = item.attempt;
    row.preferThumbnail = item.preferThumbnail;
    // 已在队列中：不因 priority 反复 unshift，避免视口同步把顺序打成扫描推进感。
    return;
  }
  if (priority) queue.unshift(item);
  else queue.push(item);
}

/**
 * 将当前视口请求整块放到队头，并保持传入顺序（上→下）。
 * 避免逐条 unshift 把第一屏倒成最后加载。
 */
function promotePriorityWindow(items: QueueItem[]): void {
  if (!items.length) return;
  const keys = new Set(items.map((item) => cacheKey(item.path, item.size)));
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const row = queue[i]!;
    if (keys.has(cacheKey(row.path, row.size))) queue.splice(i, 1);
  }
  queue.unshift(...items);
}

/** 优先抽出非缩略图（壳图标）项，让同屏目录先稳定展示。 */
function takeNextBatch(): QueueItem[] {
  const iconIndices: number[] = [];
  for (let i = 0; i < queue.length; i += 1) {
    if (queue[i]!.preferThumbnail !== true) iconIndices.push(i);
  }
  if (iconIndices.length) {
    const take = Math.min(BATCH_ICON, iconIndices.length);
    const batch: QueueItem[] = [];
    for (let i = take - 1; i >= 0; i -= 1) {
      batch.unshift(queue.splice(iconIndices[i]!, 1)[0]!);
    }
    return batch;
  }
  return queue.splice(0, BATCH_THUMB);
}

function settleKey(key: string): void {
  pending.delete(key);
  attemptByKey.delete(key);
}

function scheduleApply(): void {
  if (applyTimer != null) return;
  applyTimer = requestAnimationFrame(() => {
    applyTimer = null;
    const batch = pendingApplies.splice(0, pendingApplies.length);
    for (const { key, dataUrl } of batch) {
      putCache(key, dataUrl);
    }
  });
}

function applyResult(
  path: string,
  size: number,
  dataUrl: string,
  gen: number,
  attempt: number,
): void {
  if (gen !== generation) return;
  const key = cacheKey(path, size);
  if (attemptByKey.get(key) !== attempt) return;
  pendingApplies.push({ key, dataUrl });
  scheduleApply();
}

/**
 * F′: A concurrent flush worker. Multiple instances run simultaneously (up to
 * MAX_CONCURRENT_BATCHES), each independently taking batches from the shared
 * queue and issuing IPC. Since JS is single-threaded, `takeNextBatch()` is
 * naturally atomic — no race on queue mutation.
 */
async function flushWorker(): Promise<void> {
  const gen = generation;

  try {
    while (queue.length && gen === generation) {
      const batch = takeNextBatch();
      if (!batch.length) break;

      // Group by size + preferThumbnail so one IPC round-trip stays coherent.
      const groups = new Map<string, QueueItem[]>();
      for (const item of batch) {
        const gKey = `${item.size}|${item.preferThumbnail ? 1 : 0}`;
        const list = groups.get(gKey) ?? [];
        list.push(item);
        groups.set(gKey, list);
      }

      for (const [, items] of groups) {
        if (gen !== generation) return;
        const size = items[0]!.size;
        const preferThumbnail = items[0]!.preferThumbnail;
        // 离开视口或再次进入会 bump attempt：过期 batch 项直接跳过，且不得 settle 新 attempt。
        const activeItems = items.filter(
          (item) => attemptByKey.get(cacheKey(item.path, item.size)) === item.attempt,
        );
        if (!activeItems.length) continue;

        try {
          const results = await perfSpan(
            "shell_icon_batch",
            () =>
              invoke<ShellIconResult[]>("shell_icon_get_many", {
                paths: activeItems.map((i) => i.path),
                size,
                preferThumbnail,
              }),
            () => ({
              n: activeItems.length,
              size,
              thumb: preferThumbnail ? 1 : 0,
              queue: queue.length,
              inflight: activeCount,
            }),
          );
          if (gen !== generation) return;
          const byPath = new Map(results.map((item) => [item.path, item] as const));
          // 诊断：整批内有多少项没拿到 dataUrl；同一路径连续失败 → 疑似坏图 / 慢 handler。
          if (perfEnabled()) {
            let got = 0;
            const nulls: string[] = [];
            for (const item of activeItems) {
              if (byPath.get(item.path)?.dataUrl) {
                got += 1;
                diagThumbFailCounts.delete(item.path);
              } else {
                nulls.push(item.path);
                diagThumbFailCounts.set(
                  item.path,
                  (diagThumbFailCounts.get(item.path) ?? 0) + 1,
                );
              }
            }
            if (nulls.length) {
              perfMark("shell_thumb_incomplete", {
                n: activeItems.length,
                got,
                missing: nulls.length,
                size,
                thumb: preferThumbnail ? 1 : 0,
                q: queue.length,
              });
              for (const p of nulls) {
                const fails = diagThumbFailCounts.get(p) ?? 0;
                if (fails >= 2) perfMark("shell_thumb_suspect", { path: p, fails, thumb: preferThumbnail ? 1 : 0 });
              }
            }
          }
          for (const item of activeItems) {
            const key = cacheKey(item.path, item.size);
            if (attemptByKey.get(key) !== item.attempt) continue;
            const result = byPath.get(item.path);
            if (result?.dataUrl) {
              applyResult(item.path, size, result.dataUrl, gen, item.attempt);
            } else if (shouldCacheThumbMiss({ preferThumbnail, result })) {
              // G：后端就该路径给了明确答复却没有缩略图 → 确定「无缩略图」，TTL 内不再重请。
              // 判定（快通道/瞬时失败/有图 各自不拉黑）见 thumbMissPolicy.ts。
              noteThumbless(key);
            }
            // 成功写入或空结果均结束本轮 attempt，允许离开后再进入时重新排队。
            if (attemptByKey.get(key) === item.attempt) settleKey(key);
          }
        } catch {
          if (perfEnabled()) {
            perfMark("shell_thumb_batch_ipc_error", {
              n: activeItems.length,
              size,
              thumb: preferThumbnail ? 1 : 0,
            });
            for (const item of activeItems) {
              diagThumbFailCounts.set(
                item.path,
                (diagThumbFailCounts.get(item.path) ?? 0) + 1,
              );
            }
          }
          // Fallback glyphs remain visible; clear attempts so viewport reenter can retry.
          for (const item of activeItems) {
            const key = cacheKey(item.path, item.size);
            if (attemptByKey.get(key) === item.attempt) settleKey(key);
          }
        }
      }
    }
  } finally {
    activeCount--;
    // Worker exited. Even if our generation is stale (folder switched),
    // new items may be queued for the current generation — ensure they
    // get scheduled once a slot frees up.
    if (queue.length) scheduleFlush();
  }
}

function scheduleFlush(): void {
  if (!queue.length || activeCount >= MAX_CONCURRENT_BATCHES) return;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    // Spawn workers up to the concurrency limit. Each independently drains
    // batches from the shared queue via takeNextBatch().
    while (activeCount < MAX_CONCURRENT_BATCHES && queue.length) {
      activeCount++;
      void flushWorker();
    }
  }, FLUSH_DELAY_MS);
}

/** Drop queued / in-flight work (folder change). Cache stays soft for back-navigation. */
export function clearShellIconQueue(): void {
  generation += 1;
  queue.length = 0;
  pending.clear();
  attemptByKey.clear();
  pendingApplies.length = 0;
  // 换目录/换尺寸后旧视口固定失效；下一次视口同步会重新固定（FIL-68）。
  pinnedPaths.clear();
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (applyTimer != null) {
    cancelAnimationFrame(applyTimer);
    applyTimer = null;
  }
  // Prefer eviction of previous folder under budget pressure.
  for (const key of cacheMeta.keys()) markSoftKey(key);
}

function forgetPendingKey(key: string): void {
  pending.delete(key);
  attemptByKey.delete(key);
}

/**
 * 甩动滚动时挂起未开始的内容缩略图：从队列摘掉 preferThumbnail 项并清 pending，
 * 便于停稳后按当前视口重新排队。进行中的 IPC 批仍会结束，但结果可被新 attempt 取代。
 */
export function suspendQueuedContentThumbnails(): void {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const item = queue[i]!;
    if (item.preferThumbnail !== true) continue;
    queue.splice(i, 1);
    forgetPendingKey(cacheKey(item.path, item.size));
  }
}

/** Remove paths that left the viewport so they cannot starve visible work. */
export function cancelShellIconRequests(paths: string[], size?: number): void {
  if (!paths.length) return;
  const pathSet = new Set(paths.map((p) => p.trim()).filter(Boolean));
  if (!pathSet.size) return;

  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const item = queue[i]!;
    if (!pathSet.has(item.path)) continue;
    if (size != null && item.size !== size) continue;
    queue.splice(i, 1);
    forgetPendingKey(cacheKey(item.path, item.size));
  }

  // 窗口化/observer 重绑可能丢掉 leave：即使已在 in-flight，也要清掉 pending，
  // 否则回滚视口时会被当成「已请求」而永久跳过。
  for (const path of pathSet) {
    if (size != null) {
      forgetPendingKey(cacheKey(path, size));
      markSoftKey(cacheKey(path, size));
    } else {
      for (const key of [...pending]) {
        if (key.endsWith(`|${path}`) || key.slice(key.indexOf("|") + 1) === path) {
          forgetPendingKey(key);
        }
      }
      for (const key of cacheMeta.keys()) {
        if (key.endsWith(`|${path}`) || key.slice(key.indexOf("|") + 1) === path) {
          markSoftKey(key);
        }
      }
    }
  }
}

/**
 * 源文件内容/元数据变化后丢弃该路径的全部图标状态（所有尺寸）：
 * 缓存（含兜底类型图标）、排队项、in-flight 尝试与「无缩略图」负缓存。
 *
 * 背景：外部程序写入文件时，目录监听会在写入中途触发一次重列与缩略图请求；
 * 此时取不到帧会退回类型图标并被当作成功结果缓存下来。文件写完后的那次重列
 * 若不清掉旧状态，视口同步会在 `iconByPath` 命中处直接短路，真正的缩略图
 * 永远不会再生成。清掉 `attemptByKey` 还保证在途的旧结果被丢弃。
 */
export function invalidateShellIconPaths(paths: Iterable<string>): void {
  const pathSet = new Set<string>();
  for (const raw of paths) {
    const p = raw.trim();
    if (p) pathSet.add(p);
  }
  if (!pathSet.size) return;

  const staleKeys: string[] = [];
  for (const key of lruOrder.keys()) {
    if (pathSet.has(keyPathOf(key))) staleKeys.push(key);
  }
  for (const key of staleKeys) dropEntry(key);

  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if (pathSet.has(queue[i]!.path)) queue.splice(i, 1);
  }

  for (const key of [...pending]) {
    if (pathSet.has(keyPathOf(key))) staleKeys.push(key);
  }
  for (const key of attemptByKey.keys()) {
    if (pathSet.has(keyPathOf(key))) staleKeys.push(key);
  }
  for (const key of staleKeys) settleKey(key);

  for (const key of [...thumblessUntil.keys()]) {
    if (pathSet.has(keyPathOf(key))) thumblessUntil.delete(key);
  }
  for (let i = pendingApplies.length - 1; i >= 0; i -= 1) {
    if (pathSet.has(keyPathOf(pendingApplies[i]!.key))) pendingApplies.splice(i, 1);
  }
}

export function requestShellIcon(
  path: string,
  size = 20,
  preferThumbnail = true,
  options?: RequestShellIconsOptions,
): void {
  const keyPath = path.trim();
  if (!keyPath) return;
  const key = cacheKey(keyPath, size);
  if (iconByPath[key]) {
    touchKey(key);
    return;
  }
  // G：TTL 内已知无内容缩略图，不再占用串行队列名额。
  if (preferThumbnail && isThumblessCached(key)) return;
  const priority = options?.priority === true;
  if (pending.has(key)) {
    // 仍在排队/in-flight：保留 attempt。视口几何同步会重复请求同一窗，
    // 若每次 bump，慢速外部缩略图器的整批结果都会被当成过期丢弃（FIL-50）。
    // 离开窗口由 cancel 清 pending；再次进入走下方新 attempt 分支（FIL-33）。
    const attempt = attemptByKey.get(key) ?? nextAttempt++;
    attemptByKey.set(key, attempt);
    // 单条重复请求：已在队列则保持位置；仅 in-flight（不在队列）时按 priority 补排。
    enqueue({ path: keyPath, size, preferThumbnail, attempt }, priority);
    scheduleFlush();
    return;
  }
  const attempt = nextAttempt++;
  attemptByKey.set(key, attempt);
  pending.add(key);
  enqueue({ path: keyPath, size, preferThumbnail, attempt }, priority);
  scheduleFlush();
}

/**
 * 批量请求壳图标。priority 时整窗按传入顺序置于队头（上→下），
 * 且可按条目设置 preferThumbnail（无内容缩略图/公共壳图标应关闭）。
 */
export function requestShellIcons(
  paths: string[] | ShellIconRequest[],
  size = 20,
  preferThumbnail = true,
  options?: RequestShellIconsOptions,
): void {
  const priority = options?.priority === true;
  const requests: ShellIconRequest[] = paths.map((item) =>
    typeof item === "string" ? { path: item, preferThumbnail } : item,
  );
  if (!priority) {
    for (const req of requests) {
      requestShellIcon(
        req.path,
        size,
        req.preferThumbnail ?? preferThumbnail,
        options,
      );
    }
    return;
  }

  const windowItems: QueueItem[] = [];
  for (const req of requests) {
    const keyPath = req.path.trim();
    if (!keyPath) continue;
    const wantThumb = req.preferThumbnail ?? preferThumbnail;
    const key = cacheKey(keyPath, size);
    if (iconByPath[key]) {
      touchKey(key);
      continue;
    }
    // G：同 requestShellIcon——已知无内容缩略图的项不进优先窗，不抢串行 IPC 名额。
    if (wantThumb && isThumblessCached(key)) continue;
    let attempt: number;
    if (pending.has(key)) {
      attempt = attemptByKey.get(key) ?? nextAttempt++;
      attemptByKey.set(key, attempt);
    } else {
      attempt = nextAttempt++;
      attemptByKey.set(key, attempt);
      pending.add(key);
    }
    windowItems.push({
      path: keyPath,
      size,
      preferThumbnail: wantThumb,
      attempt,
    });
  }
  promotePriorityWindow(windowItems);
  if (windowItems.length) scheduleFlush();
}

export function iconUrlFor(path: string, size = 20): string | null {
  const key = cacheKey(path, size);
  const url = iconByPath[key] || null;
  if (url) touchKey(key);
  return url;
}

/**
 * 无副作用的缓存命中查询（不像 iconUrlFor 那样 touch LRU 顺序）。
 * 供视口同步判断「当前屏内容缩略图是否已缓存」以决定冷/warm 请求超扫，
 * 探针本身不得改变淘汰顺序。
 */
export function hasShellIconCached(path: string, size = 20): boolean {
  return Boolean(iconByPath[cacheKey(path.trim(), size)]);
}

/**
 * G：该路径是否已被判定「无内容缩略图」（TTL 内）。供视口同步把这类项视为已结算，
 * 否则 C′ 的冷判定会被一个永远取不到图的文件永久卡在 cold，预取再也恢复不了。
 */
export function isShellIconKnownThumbless(path: string, size = 20): boolean {
  return isThumblessCached(cacheKey(path.trim(), size));
}

/**
 * 整体替换「当前视口」固定路径集合（FIL-68）。固定路径的缓存条目在
 * LRU / 字节预算淘汰时最后考虑，避免可见缩略图被挤掉后回落成占位图。
 */
export function setShellIconPinnedPaths(paths: Iterable<string>): void {
  pinnedPaths.clear();
  for (const raw of paths) {
    const p = raw.trim();
    if (p) pinnedPaths.add(p);
  }
}

/** Test/debug helpers. */
export function shellIconQueueSizeForTests(): number {
  return queue.length;
}

export function shellIconActiveCountForTests(): number {
  return activeCount;
}

export function shellIconGenerationForTests(): number {
  return generation;
}

export function shellIconPendingHasForTests(path: string, size: number): boolean {
  return pending.has(cacheKey(path, size));
}

export function shellIconCacheStatsForTests(): {
  entries: number;
  bytes: number;
  soft: number;
} {
  let soft = 0;
  for (const meta of cacheMeta.values()) {
    if (meta.soft) soft += 1;
  }
  return { entries: lruOrder.size, bytes: liveBytes, soft };
}

/** Inject a cache entry without IPC (unit tests / debug). */
export function shellIconPutForTests(path: string, size: number, dataUrl: string): void {
  putCache(cacheKey(path, size), dataUrl);
}

/** Mark soft without queue cancel (unit tests). */
export function shellIconMarkSoftForTests(path: string, size: number): void {
  markSoftKey(cacheKey(path, size));
}

/** Mark a path as known-thumbless without IPC (unit tests). */
export function shellIconMarkThumblessForTests(path: string, size: number): void {
  noteThumbless(cacheKey(path, size));
}

/** Clear the negative cache (unit tests). */
export function shellIconResetThumblessForTests(): void {
  thumblessUntil.clear();
}

/** Drop all cache entries (unit tests). */
export function shellIconClearCacheForTests(): void {
  const keys = [...lruOrder.keys()];
  for (const key of keys) dropEntry(key);
  liveBytes = 0;
}
