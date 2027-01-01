// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 标签固定（允许多个）：
 *  - 固定标签占标签带最左的一段连续区，内部按固定顺序排列；
 *  - 其余已打开的普通标签保持原有相对顺序，紧跟在固定块之后；
 *  - 固定标签会话内跨工作组保留，按路径与顺序持久化到 work-groups.json 顶层 `pinnedTabs`。
 */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  clampOpenStateIndices,
  createDirectoryTab,
  ensurePinnedAtStripStart,
  normalizePathKey,
  toNativeFsPath,
  type WorkGroupOpenState,
  type WorkGroupOpenStateTab,
} from "./openState/model.ts";

/** 已固定的标签 id，数组顺序即固定块内的标签带顺序。 */
export const pinnedTabIds = ref<string[]>([]);

/** 固定标签的可持久化身份（tab id 会随会话重建，不能跨重启）。 */
export type PinnedTabSnapshot = {
  path: string;
  type: string;
  name: string;
  stripIndex: number;
};

/** work-groups.json 顶层 `pinnedTabs` 元素的 wire 形状（camelCase）。 */
export type PinnedTabWire = {
  path: string;
  name: string;
  type: string;
  stripIndex: number;
};

/** 旧存储键（localStorage）：仅用于一次性迁移到 work-groups.json。 */
const LEGACY_STORAGE_KEY = "afm.pinnedTabs.v1";

/** 内存中的持久化快照（顺序即固定顺序）：启动时由 work-groups.json 种入，写入时同步更新。 */
let persistedPins: PinnedTabSnapshot[] = [];
/** 种子完成前禁止清空持久化 pin，避免 bootstrap 失败回退路径误抹已有固定标签。 */
let pinSeedReady = false;
/** 串行化后端写请求，保证 pin 写与 openState 写的落盘顺序。 */
let pinWriteChain: Promise<unknown> = Promise.resolve();
/** 上一次已排队的 wire 值，跳过无变化写入。 */
let lastQueuedWire: PinnedTabWire[] = [];

/** 去空、去重，保留首次出现顺序。 */
function cleanIdList(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 当前全部固定标签 id 集合。 */
export function pinnedIdSet(): Set<string> {
  return new Set(pinnedTabIds.value);
}

/** 固定标签 id 的有序副本（固定块顺序）。 */
export function pinnedIdOrder(): string[] {
  return cleanIdList(pinnedTabIds.value);
}

/** 重排固定块（例如在固定块内拖动）后回写固定顺序。 */
export function setPinnedTabOrder(ids: readonly string[]): void {
  pinnedTabIds.value = cleanIdList(ids);
}

export function isTabPinned(id: string): boolean {
  if (!id) return false;
  return pinnedTabIds.value.includes(id);
}

/**
 * 双击切换固定：未固定 → 追加到固定块末尾；已固定 → 取消固定。
 * 取消固定后标签留在原位，自然成为普通标签块的首个。
 * 固定状态变化后由调用方带 Open State 调 commitPinnedPersistence 落盘。
 */
export function togglePinnedTab(id: string): void {
  if (!id) return;
  pinnedTabIds.value = isTabPinned(id)
    ? pinnedTabIds.value.filter((item) => item !== id)
    : [...pinnedTabIds.value, id];
}

export function forgetPinnedTabs(ids: string[]): void {
  if (!ids.length) return;
  const drop = new Set(ids);
  const next = pinnedTabIds.value.filter((id) => id && !drop.has(id));
  if (next.length === pinnedTabIds.value.length) return;
  pinnedTabIds.value = next;
  if (!next.length) writePinnedSnapshots([]);
}

/** 持久化 stripIndex 恒为 0（字段保留以兼容旧 wire；固定块位置由数组顺序决定）。 */
const PIN_STRIP_INDEX = 0;

function snapshotFromTab(tab: WorkGroupOpenStateTab): PinnedTabSnapshot {
  return {
    path: toNativeFsPath(tab.path),
    type: tab.type || "directory",
    name: tab.name || tab.path,
    stripIndex: PIN_STRIP_INDEX,
  };
}

function normalizeWirePinnedTab(raw: unknown): PinnedTabSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const path = typeof row.path === "string" ? toNativeFsPath(row.path) : "";
  if (!path) return null;
  return {
    path,
    type: typeof row.type === "string" && row.type ? row.type : "directory",
    name: typeof row.name === "string" && row.name ? row.name : path,
    stripIndex: PIN_STRIP_INDEX,
  };
}

/** 兼容数组（pinnedTabs）与单个对象（旧版 pinnedTab）。 */
function normalizeWirePinnedTabs(raw: unknown): PinnedTabSnapshot[] {
  if (raw == null) return [];
  const rows = Array.isArray(raw) ? raw : [raw];
  const out: PinnedTabSnapshot[] = [];
  for (const row of rows) {
    const snap = normalizeWirePinnedTab(row);
    if (snap) out.push(snap);
  }
  return out;
}

function wireFromSnapshot(snap: PinnedTabSnapshot): PinnedTabWire | null {
  if (!snap?.path) return null;
  return {
    path: toNativeFsPath(snap.path),
    type: snap.type || "directory",
    name: snap.name || snap.path,
    stripIndex: PIN_STRIP_INDEX,
  };
}

function wiresFromSnapshots(snapshots: readonly PinnedTabSnapshot[]): PinnedTabWire[] {
  const out: PinnedTabWire[] = [];
  for (const snap of snapshots) {
    const wire = wireFromSnapshot(snap);
    if (wire) out.push(wire);
  }
  return out;
}

function wireEquals(a: readonly PinnedTabWire[], b: readonly PinnedTabWire[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    return (
      !!other &&
      item.path === other.path &&
      item.name === other.name &&
      item.type === other.type &&
      item.stripIndex === other.stripIndex
    );
  });
}

/** 一次性迁移：localStorage 旧固定标签 → work-groups.json（支持多条）。 */
function migrateLegacySnapshots(): PinnedTabSnapshot[] {
  try {
    const raw = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    return normalizeWirePinnedTabs(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

function clearLegacySnapshot(): void {
  try {
    globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    /* quota / private mode */
  }
}

/** 把 wire 值串行写入后端 work-groups.json（跳过无变化写入）。 */
function queuePinWireWrite(wire: PinnedTabWire[]): void {
  if (wireEquals(wire, lastQueuedWire)) return;
  lastQueuedWire = wire.map((item) => ({ ...item }));
  pinWriteChain = pinWriteChain
    .then(() => invoke("work_groups_set_pinned_tabs", { pinned: wire }))
    .catch(() => undefined);
}

/** 等待已排队的 pin 写全部落盘（quit/hide flush 与 openState 落盘前调用）。 */
export function flushPinnedPersistence(): Promise<unknown> {
  return pinWriteChain;
}

/**
 * 冷启动种子：把 work-groups.json 顶层 `pinnedTabs` 读入内存（兼容旧单值 `pinnedTab`）。
 * 后端没有且 localStorage 有旧数据时执行一次性迁移。
 */
export function seedPersistedPinsFromDoc(
  pinnedTabs: unknown,
  legacyPinnedTab?: unknown,
): void {
  pinSeedReady = true;
  const fromList = normalizeWirePinnedTabs(pinnedTabs);
  const fromDoc = fromList.length
    ? fromList
    : normalizeWirePinnedTabs(legacyPinnedTab);
  if (fromDoc.length) {
    persistedPins = fromDoc;
    lastQueuedWire = wiresFromSnapshots(fromDoc);
    clearLegacySnapshot();
    if (!fromList.length) {
      // 旧单值字段迁移到数组字段：立即回写一次新 wire 形状。
      queuePinWireWrite(lastQueuedWire);
    }
    return;
  }
  const legacy = migrateLegacySnapshots();
  if (legacy.length) {
    persistedPins = legacy;
    queuePinWireWrite(wiresFromSnapshots(legacy));
    void flushPinnedPersistence().then(clearLegacySnapshot);
    return;
  }
  persistedPins = [];
  lastQueuedWire = [];
}

/** 读取持久化固定标签快照（顺序即固定块顺序）。 */
export function readPinnedSnapshots(): PinnedTabSnapshot[] {
  return persistedPins.map((snap) => ({ ...snap }));
}

/** 写入或清除固定标签快照：同步更新内存，异步串行写穿 work-groups.json。 */
export function writePinnedSnapshots(snapshots: readonly PinnedTabSnapshot[]): void {
  const normalized: PinnedTabSnapshot[] = [];
  for (const snap of snapshots) {
    const path = typeof snap?.path === "string" ? toNativeFsPath(snap.path) : "";
    if (!path) continue;
    normalized.push({
      path,
      type: snap.type || "directory",
      name: snap.name || path,
      stripIndex: PIN_STRIP_INDEX,
    });
  }
  persistedPins = normalized;
  const wire = wiresFromSnapshots(normalized);
  if (!wire.length) {
    // 种子完成前不允许清空：bootstrap 失败回退不应抹掉已有固定标签。
    if (!pinSeedReady) return;
    clearLegacySnapshot();
  }
  queuePinWireWrite(wire);
}

/**
 * 根据当前 strip 与 pinnedTabIds 同步持久化内容（顺序与固定块一致）。
 * 在固定/取消固定、关闭固定标签、以及 Open State 落盘时调用。
 */
export function commitPinnedPersistence(state: WorkGroupOpenState): void {
  const ids = pinnedIdOrder();
  if (!ids.length) {
    writePinnedSnapshots([]);
    return;
  }
  const byId = new Map<string, WorkGroupOpenStateTab>();
  for (const group of state.tabGroups) {
    for (const tab of group ?? []) {
      if (tab?.id && !byId.has(tab.id)) byId.set(tab.id, tab);
    }
  }
  const snapshots: PinnedTabSnapshot[] = [];
  for (const id of ids) {
    const tab = byId.get(id);
    if (tab) snapshots.push(snapshotFromTab(tab));
  }
  if (!snapshots.length) {
    // pin id 暂时不在 strip（瞬态替换）：保留现有快照，避免固定标签被误清。
    return;
  }
  writePinnedSnapshots(snapshots);
}

/**
 * 冷启动：把持久化固定标签（按持久化顺序）合并进 Open State，并恢复 pinnedTabIds。
 * 已存在同路径标签则复用（同路径多个固定标签依次认领未占用的组）；否则新建。
 * 固定块排在最左，原工作组标签保持原顺序；不抢占非固定的当前标签焦点。
 */
export function hydratePersistedPins(state: WorkGroupOpenState): {
  state: WorkGroupOpenState;
  pinnedIds: string[];
} {
  const snaps = readPinnedSnapshots();
  if (!snaps.length) {
    pinnedTabIds.value = [];
    return { state, pinnedIds: [] };
  }
  const nextGroups = state.tabGroups.map((group) => group.map((tab) => ({ ...tab })));
  const currentTabGroupIndex = state.currentTabGroupIndex;
  const currentTabIndex = state.currentTabIndex;
  const claimedGroups = new Set<number>();
  const pinnedIds: string[] = [];

  for (const snap of snaps) {
    const key = normalizePathKey(snap.path);
    let hitIndex = -1;
    for (let gi = 0; gi < nextGroups.length; gi += 1) {
      if (claimedGroups.has(gi)) continue;
      if (nextGroups[gi]?.some((tab) => normalizePathKey(tab.path) === key)) {
        hitIndex = gi;
        break;
      }
    }
    if (hitIndex >= 0) {
      const group = nextGroups[hitIndex] ?? [];
      const hit = group.find((tab) => normalizePathKey(tab.path) === key);
      if (hit) {
        claimedGroups.add(hitIndex);
        pinnedIds.push(hit.id);
        continue;
      }
    }
    const tab = createDirectoryTab(snap.path);
    if (snap.type) tab.type = snap.type;
    if (snap.name) tab.name = snap.name;
    nextGroups.push([tab]);
    pinnedIds.push(tab.id);
  }

  pinnedTabIds.value = [...pinnedIds];
  const nextState = ensurePinnedAtStripStart(
    clampOpenStateIndices({
      tabGroups: nextGroups,
      currentTabGroupIndex,
      currentTabIndex,
    }),
    pinnedIds,
  );
  return {
    state: nextState,
    pinnedIds: [...pinnedIds],
  };
}
