// SPDX-License-Identifier: GPL-3.0-or-later
/** Pure Work Group Open State helpers (Navigator tab strip ↔ S6 schema). */

export type WorkGroupOpenStateTab = {
  id: string;
  name: string;
  path: string;
  type: string;
};

export type WorkGroupOpenState = {
  tabGroups: WorkGroupOpenStateTab[][];
  currentTabGroupIndex: number;
  currentTabIndex: number;
};

export type StripTab = {
  id: string;
  name: string;
  path: string;
  groupIndex: number;
};

let tabSeq = 0;

export function nextTabId(prefix = "tab"): string {
  tabSeq += 1;
  return `${prefix}-${Date.now()}-${tabSeq}`;
}

import { toNativeFsPath, normalizePathKey } from "../pathKey.ts";

/** 路径键权威实现见 `pathKey.ts`；此处再导出以保持 Open State 调用方兼容。 */
export { toNativeFsPath, normalizePathKey } from "../pathKey.ts";

export function displayNameFromPath(path: string): string {
  const native = toNativeFsPath(path);
  const lower = native.toLowerCase();
  if (lower === "afm://guide") {
    return "Guide";
  }
  if (lower === "afm://recycle-bin") {
    return "Recycle Bin";
  }
  if (lower === "awam://root" || lower === "awam://") {
    return "Providers";
  }
  if (lower.startsWith("awam://")) {
    const rest = native.slice("awam://".length);
    const parts = rest.split("/").filter(Boolean);
    return parts[parts.length - 1] || "Providers";
  }
  const parts = native.split(/[/\\]/);
  return parts[parts.length - 1] || path || "Tab";
}

export function createEmptyOpenState(): WorkGroupOpenState {
  return {
    tabGroups: [],
    currentTabGroupIndex: 0,
    currentTabIndex: 0,
  };
}

export function createDirectoryTab(path: string, id?: string): WorkGroupOpenStateTab {
  const native = toNativeFsPath(path);
  const lower = native.toLowerCase();
  let type = "directory";
  if (lower === "afm://guide") type = "guide";
  else if (lower === "afm://recycle-bin") type = "recycle";
  else if (lower.startsWith("awam://")) type = "provider";
  return {
    id: id ?? nextTabId(),
    name: displayNameFromPath(native),
    path: native,
    type,
  };
}

export function cloneOpenState(state: WorkGroupOpenState): WorkGroupOpenState {
  return {
    tabGroups: state.tabGroups.map((group) => group.map((tab) => ({ ...tab }))),
    currentTabGroupIndex: state.currentTabGroupIndex,
    currentTabIndex: state.currentTabIndex,
  };
}

/**
 * Coerce OpenState indices to a non-negative integer before range clamp.
 * AIA-245 / AIA-228: NaN/±Infinity/nullish become 0 — JSON would otherwise emit
 * `null`, which Rust `usize` rejects on silent WG switch.
 */
export function safeOpenStateIndex(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.trunc(n));
}

export function clampOpenStateIndices(state: WorkGroupOpenState): WorkGroupOpenState {
  const next = cloneOpenState(state);
  if (next.tabGroups.length === 0) {
    next.currentTabGroupIndex = 0;
    next.currentTabIndex = 0;
    return next;
  }
  // Floor at 0: pin-strip saves can briefly compute a negative index before clamp.
  next.currentTabGroupIndex = Math.min(
    safeOpenStateIndex(next.currentTabGroupIndex),
    next.tabGroups.length - 1,
  );
  const group = next.tabGroups[next.currentTabGroupIndex] ?? [];
  next.currentTabIndex =
    group.length === 0
      ? 0
      : Math.min(safeOpenStateIndex(next.currentTabIndex), group.length - 1);
  return next;
}

/** One strip tab per tab group (Day-1: no split panes in the strip). */
export function stripTabsFromOpenState(state: WorkGroupOpenState): StripTab[] {
  return state.tabGroups.map((group, groupIndex) => {
    const paneIndex =
      groupIndex === state.currentTabGroupIndex
        ? Math.min(state.currentTabIndex, Math.max(group.length - 1, 0))
        : 0;
    const tab = group[paneIndex] ?? group[0];
    return {
      id: tab?.id ?? `group-${groupIndex}`,
      name: tab?.name || displayNameFromPath(tab?.path ?? ""),
      path: tab?.path ?? "",
      groupIndex,
    };
  });
}

export function activeStripTab(state: WorkGroupOpenState): StripTab | null {
  const tabs = stripTabsFromOpenState(state);
  if (!tabs.length) return null;
  const index = Math.min(state.currentTabGroupIndex, tabs.length - 1);
  return tabs[index] ?? null;
}

export function openStateWithNewTab(
  state: WorkGroupOpenState,
  path: string,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  next.tabGroups.push([createDirectoryTab(path)]);
  next.currentTabGroupIndex = next.tabGroups.length - 1;
  next.currentTabIndex = 0;
  return next;
}

export function openStateAfterCloseGroup(
  state: WorkGroupOpenState,
  groupIndex: number,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  if (groupIndex < 0 || groupIndex >= next.tabGroups.length) {
    return clampOpenStateIndices(next);
  }
  next.tabGroups.splice(groupIndex, 1);
  if (next.tabGroups.length === 0) {
    next.currentTabGroupIndex = 0;
    next.currentTabIndex = 0;
    return next;
  }
  if (groupIndex < next.currentTabGroupIndex) {
    next.currentTabGroupIndex -= 1;
  } else if (groupIndex === next.currentTabGroupIndex) {
    next.currentTabGroupIndex = Math.min(groupIndex, next.tabGroups.length - 1);
  }
  next.currentTabIndex = 0;
  return clampOpenStateIndices(next);
}

/** 仅保留指定页组，关闭其余标签。 */
export function openStateAfterCloseOtherGroups(
  state: WorkGroupOpenState,
  keepIndex: number,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  if (keepIndex < 0 || keepIndex >= next.tabGroups.length) {
    return clampOpenStateIndices(next);
  }
  const kept = next.tabGroups[keepIndex];
  if (!kept) {
    return clampOpenStateIndices(next);
  }
  next.tabGroups = [kept];
  next.currentTabGroupIndex = 0;
  next.currentTabIndex = 0;
  return clampOpenStateIndices(next);
}

/** 关闭指定页组右侧的全部标签。 */
export function openStateAfterCloseGroupsToRight(
  state: WorkGroupOpenState,
  groupIndex: number,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  if (groupIndex < 0 || groupIndex >= next.tabGroups.length) {
    return clampOpenStateIndices(next);
  }
  next.tabGroups = next.tabGroups.slice(0, groupIndex + 1);
  if (next.currentTabGroupIndex > groupIndex) {
    next.currentTabGroupIndex = groupIndex;
  }
  next.currentTabIndex = 0;
  return clampOpenStateIndices(next);
}

/** 关闭全部页组（空条由上层补默认路径）。 */
export function openStateAfterCloseAllGroups(
  state: WorkGroupOpenState,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  next.tabGroups = [];
  next.currentTabGroupIndex = 0;
  next.currentTabIndex = 0;
  return next;
}

export function openStateAfterSwitchGroup(
  state: WorkGroupOpenState,
  groupIndex: number,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  if (groupIndex < 0 || groupIndex >= next.tabGroups.length) {
    return clampOpenStateIndices(next);
  }
  next.currentTabGroupIndex = groupIndex;
  // Preserve currentTabIndex like Sigma; clamp bounds it to the target group.
  return clampOpenStateIndices(next);
}

/**
 * Reorder page groups (Navigator strip tabs). Moves `fromIndex` to `toIndex`
 * and keeps the previously active group focused after the move.
 */
export function openStateAfterReorderGroups(
  state: WorkGroupOpenState,
  fromIndex: number,
  toIndex: number,
): WorkGroupOpenState {
  const next = cloneOpenState(state);
  const total = next.tabGroups.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= total ||
    toIndex >= total ||
    fromIndex === toIndex
  ) {
    return clampOpenStateIndices(next);
  }
  const moved = next.tabGroups.splice(fromIndex, 1)[0];
  // Guard: never insert `undefined` (would densify into empty groups / later reseed tabs).
  if (!moved || !Array.isArray(moved)) {
    return clampOpenStateIndices(state);
  }
  next.tabGroups.splice(toIndex, 0, moved);

  const active = state.currentTabGroupIndex;
  if (active === fromIndex) {
    next.currentTabGroupIndex = toIndex;
  } else if (fromIndex < active && toIndex >= active) {
    next.currentTabGroupIndex = active - 1;
  } else if (fromIndex > active && toIndex <= active) {
    next.currentTabGroupIndex = active + 1;
  }
  return clampOpenStateIndices(next);
}

/** Case-insensitive path key for tab-group identity (Sigma openOrFocus / dedupe). Aligns with Rust `normalize_path_for_comparison`. */
/** Index of the first tab group that already shows `path`, or -1. */
export function findTabGroupIndexByPath(
  state: WorkGroupOpenState,
  path: string,
): number {
  const key = normalizePathKey(path);
  if (!key) return -1;
  return state.tabGroups.findIndex((group) =>
    group.some((tab) => normalizePathKey(tab.path ?? "") === key),
  );
}

export type SwitchAdjacentDirection = "next" | "previous";

/** Cycle `currentTabGroupIndex` (wrap). No-op when fewer than 2 groups. */
export function openStateAfterSwitchAdjacent(
  state: WorkGroupOpenState,
  direction: SwitchAdjacentDirection,
): WorkGroupOpenState {
  const total = state.tabGroups.length;
  if (total < 2) return clampOpenStateIndices(state);
  const current = Math.min(Math.max(state.currentTabGroupIndex, 0), total - 1);
  const offset = direction === "next" ? 1 : -1;
  const nextIndex = (current + offset + total) % total;
  return openStateAfterSwitchGroup(state, nextIndex);
}

export type OpenOrFocusResult = {
  state: WorkGroupOpenState;
  /** True when an existing page group was selected; false when a new group was appended. */
  focusedExisting: boolean;
  groupIndex: number;
};

/**
 * Select an existing page group (tab group) that already shows `path`, or append a new group.
 * Mirrors Sigma `workspaces.openOrFocusTabGroup`.
 */
export function openStateOpenOrFocusPath(
  state: WorkGroupOpenState,
  path: string,
): OpenOrFocusResult {
  const trimmed = path.trim();
  const existing = findTabGroupIndexByPath(state, trimmed);
  if (existing >= 0) {
    return {
      state: openStateAfterSwitchGroup(state, existing),
      focusedExisting: true,
      groupIndex: existing,
    };
  }
  const next = openStateWithNewTab(state, trimmed);
  return {
    state: next,
    focusedExisting: false,
    groupIndex: next.currentTabGroupIndex,
  };
}

/** Update the active pane path/name after address-bar / folder navigation. */
export function openStateAfterNavigate(
  state: WorkGroupOpenState,
  path: string,
): WorkGroupOpenState {
  const native = toNativeFsPath(path);
  if (!native) return clampOpenStateIndices(state);

  if (state.tabGroups.length === 0) {
    return openStateWithNewTab(state, native);
  }

  const next = clampOpenStateIndices(cloneOpenState(state));
  const group = next.tabGroups[next.currentTabGroupIndex];
  if (!group || group.length === 0) {
    next.tabGroups[next.currentTabGroupIndex] = [createDirectoryTab(native)];
    next.currentTabIndex = 0;
    return next;
  }
  const pane = group[next.currentTabIndex] ?? group[0];
  pane.path = native;
  pane.name = displayNameFromPath(native);
  const lower = native.toLowerCase();
  if (lower === "afm://guide") pane.type = "guide";
  else if (lower === "afm://recycle-bin") pane.type = "recycle";
  else if (lower.startsWith("awam://")) pane.type = "provider";
  else pane.type = "directory";
  return next;
}

/** Replace strip with one tab-group per path (Projects open-all → tabs only). */
export function openStateFromPaths(paths: string[]): WorkGroupOpenState {
  const cleaned = paths.map((p) => p.trim()).filter(Boolean);
  if (!cleaned.length) return createEmptyOpenState();
  return {
    tabGroups: cleaned.map((path) => [createDirectoryTab(path)]),
    currentTabGroupIndex: 0,
    currentTabIndex: 0,
  };
}

export type EnsureMemberTabsResult = {
  state: WorkGroupOpenState;
  /** Member paths that were newly appended as tab groups. */
  opened: string[];
};

/**
 * Hard members → runtime Open State (Sigma soft sync):
 * append a directory tab group for each missing member path; never close extras.
 */
export function openStateEnsureMemberPaths(
  state: WorkGroupOpenState,
  memberPaths: string[],
): EnsureMemberTabsResult {
  const next = cloneOpenState(state);
  const opened: string[] = [];
  const seenKeys = new Set<string>();

  for (const raw of memberPaths) {
    const native = toNativeFsPath(raw);
    if (!native) continue;
    const key = normalizePathKey(native);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (findTabGroupIndexByPath(next, native) >= 0) continue;
    next.tabGroups.push([createDirectoryTab(native)]);
    opened.push(native);
  }

  return { state: clampOpenStateIndices(next), opened };
}

function groupIsPinned(
  group: WorkGroupOpenStateTab[],
  pinnedIds: ReadonlySet<string>,
): boolean {
  return group.some((tab) => pinnedIds.has(tab.id));
}

function activeTabId(state: WorkGroupOpenState): string | null {
  const group = state.tabGroups[safeOpenStateIndex(state.currentTabGroupIndex)];
  if (!group?.length) return null;
  return group[safeOpenStateIndex(state.currentTabIndex)]?.id ?? group[0]?.id ?? null;
}

/** 清理固定顺序：去空、去重，保留首次出现的顺序。 */
function normalizePinnedOrder(pinnedOrder: readonly string[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const raw of pinnedOrder) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  return order;
}

/** 重新排列 tabGroups 后，让焦点继续落在原活动标签上（标签被移走才回退原下标）。 */
function withFocusOnActiveTab(
  original: WorkGroupOpenState,
  tabGroups: WorkGroupOpenStateTab[][],
): WorkGroupOpenState {
  let currentTabGroupIndex = safeOpenStateIndex(original.currentTabGroupIndex);
  let currentTabIndex = safeOpenStateIndex(original.currentTabIndex);
  const activeId = activeTabId(original);
  if (activeId) {
    const groupIndex = tabGroups.findIndex((group) =>
      group.some((tab) => tab.id === activeId),
    );
    if (groupIndex >= 0) {
      currentTabGroupIndex = groupIndex;
      currentTabIndex = Math.max(
        tabGroups[groupIndex]?.findIndex((tab) => tab.id === activeId) ?? 0,
        0,
      );
    }
  }
  return clampOpenStateIndices({ tabGroups, currentTabGroupIndex, currentTabIndex });
}

/** 当前 strip 里固定组（按其 strip 出现顺序）的标签 id 列表。 */
export function pinnedIdsInStripOrder(
  state: WorkGroupOpenState,
  pinnedIds: ReadonlySet<string>,
): string[] {
  if (pinnedIds.size === 0) return [];
  const order: string[] = [];
  for (const group of state.tabGroups) {
    const pinned = group.find((tab) => pinnedIds.has(tab.id));
    if (pinned) order.push(pinned.id);
  }
  return order;
}

/** Drop pinned groups before a Work Group save so pins are not owned by that group. */
export function openStateWithoutPinned(
  state: WorkGroupOpenState,
  pinnedIds: ReadonlySet<string>,
): WorkGroupOpenState {
  if (pinnedIds.size === 0) return clampOpenStateIndices(state);
  const tabGroups: WorkGroupOpenStateTab[][] = [];
  let removedThroughActive = 0;
  state.tabGroups.forEach((group, index) => {
    if (!groupIsPinned(group, pinnedIds)) {
      tabGroups.push(group.map((tab) => ({ ...tab })));
      return;
    }
    if (index <= state.currentTabGroupIndex) removedThroughActive += 1;
  });
  return clampOpenStateIndices({
    tabGroups,
    currentTabGroupIndex: Math.max(
      0,
      safeOpenStateIndex(state.currentTabGroupIndex) - removedThroughActive,
    ),
    currentTabIndex: safeOpenStateIndex(state.currentTabIndex),
  });
}

/**
 * 固定标签块统一排在 strip 最左：固定组按 `pinnedOrder` 的顺序排列，
 * 其余（普通已打开文件夹）组保持原有相对顺序紧随其后。焦点跟随原活动标签。
 */
export function ensurePinnedAtStripStart(
  state: WorkGroupOpenState,
  pinnedOrder: readonly string[],
): WorkGroupOpenState {
  const order = normalizePinnedOrder(pinnedOrder);
  if (order.length === 0) return clampOpenStateIndices(state);
  const pinnedSet = new Set(order);
  const pinnedById = new Map<string, WorkGroupOpenStateTab[]>();
  const unpinned: WorkGroupOpenStateTab[][] = [];
  for (const group of state.tabGroups) {
    const pinned = group.find((tab) => pinnedSet.has(tab.id));
    if (pinned && !pinnedById.has(pinned.id)) {
      pinnedById.set(pinned.id, group.map((tab) => ({ ...tab })));
    } else {
      unpinned.push(group.map((tab) => ({ ...tab })));
    }
  }
  const orderedPinned: WorkGroupOpenStateTab[][] = [];
  for (const id of order) {
    const group = pinnedById.get(id);
    if (group) orderedPinned.push(group);
  }
  if (orderedPinned.length === 0) return clampOpenStateIndices(state);
  return withFocusOnActiveTab(state, [...orderedPinned, ...unpinned]);
}

/**
 * 把 live 中的固定块整体（按 `pinnedOrder` 顺序）放到目标工作组标签之前，
 * 其余槽按目标工作组已打开标签的原顺序填入（不再沿用上一 WG 的绝对下标）。
 */
export function mergePinnedIntoOpenState(
  restored: WorkGroupOpenState,
  live: WorkGroupOpenState,
  pinnedOrder: readonly string[],
): WorkGroupOpenState {
  const order = normalizePinnedOrder(pinnedOrder);
  if (order.length === 0) return clampOpenStateIndices(restored);
  const pinnedSet = new Set(order);
  const base = openStateWithoutPinned(restored, pinnedSet);
  const pinGroups: WorkGroupOpenStateTab[][] = [];
  const pinnedIndexById = new Map<string, number>();
  for (const id of order) {
    const group = live.tabGroups.find((item) => item.some((tab) => tab.id === id));
    if (!group || pinnedIndexById.has(id)) continue;
    pinnedIndexById.set(id, pinGroups.length);
    pinGroups.push(group.map((tab) => ({ ...tab })));
  }
  if (pinGroups.length === 0) return clampOpenStateIndices(restored);
  const tabGroups: WorkGroupOpenStateTab[][] = [
    ...pinGroups,
    ...base.tabGroups.map((group) => group.map((tab) => ({ ...tab }))),
  ];
  const liveActive = live.tabGroups[safeOpenStateIndex(live.currentTabGroupIndex)];
  const liveActiveId = activeTabId(live);
  const activeIsPinned = liveActive ? groupIsPinned(liveActive, pinnedSet) : false;
  let currentTabGroupIndex =
    base.tabGroups.length > 0 ? base.currentTabGroupIndex + pinGroups.length : 0;
  let currentTabIndex = base.currentTabIndex;
  if (activeIsPinned && liveActiveId && pinnedIndexById.has(liveActiveId)) {
    currentTabGroupIndex = pinnedIndexById.get(liveActiveId) ?? 0;
    const activeGroup = live.tabGroups.find((group) =>
      group.some((tab) => tab.id === liveActiveId),
    );
    currentTabIndex = Math.max(
      activeGroup?.findIndex((tab) => tab.id === liveActiveId) ?? 0,
      0,
    );
  }
  return clampOpenStateIndices({
    tabGroups,
    currentTabGroupIndex,
    currentTabIndex,
  });
}

/**
 * 第一个「非固定标签」的页组下标。固定标签是会话级的、永远占 strip 最左的连续区，
 * 不属于任何工作组；工作组自己的第一个标签即本函数返回的下标。
 * 没有固定标签时为 0；strip 里只剩固定标签时也回落到 0。
 */
export function firstUnpinnedGroupIndex(
  state: WorkGroupOpenState,
  pinnedIds: ReadonlySet<string>,
): number {
  if (pinnedIds.size === 0) return 0;
  const index = state.tabGroups.findIndex((group) => !groupIsPinned(group, pinnedIds));
  return index >= 0 ? index : 0;
}

/**
 * AIA-260: empty / duplicate tab ids make one session pin light multiple strip
 * entries (`isTabPinned(tab.id)`). Keep first occurrence; reissue the rest.
 */
export function ensureUniqueTabIds(state: WorkGroupOpenState): WorkGroupOpenState {
  const seen = new Set<string>();
  return {
    ...state,
    tabGroups: state.tabGroups.map((group) =>
      group.map((tab) => {
        const raw = typeof tab.id === "string" ? tab.id.trim() : "";
        let id = raw;
        if (!id || seen.has(id)) {
          id = nextTabId();
        }
        seen.add(id);
        return { ...tab, id };
      }),
    ),
  };
}

export function normalizeRestoredOpenState(
  state: WorkGroupOpenState | null | undefined,
): WorkGroupOpenState {
  if (!state) return createEmptyOpenState();
  return clampOpenStateIndices(
    ensureUniqueTabIds({
      tabGroups: (state.tabGroups ?? []).map((group) =>
        (group ?? []).map((tab) => {
          const path = toNativeFsPath(tab.path ?? "");
          return {
            id: tab.id || nextTabId(),
            name: tab.name || displayNameFromPath(path),
            path,
            type: tab.type || "directory",
          };
        }),
      ),
      currentTabGroupIndex: state.currentTabGroupIndex ?? 0,
      currentTabIndex: state.currentTabIndex ?? 0,
    }),
  );
}
