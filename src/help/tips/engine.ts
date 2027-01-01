// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * One-time operation teaching tips: pure decision engine + tip catalog.
 *
 * No Vue / DOM imports here so `scripts/teaching-tips-checks.ts` can execute
 * the real state machine headlessly with a fake clock. The reactive/DOM glue
 * lives in `index.ts`; the visible bubble lives in `TeachingTipHost.vue`.
 *
 * Design rules encoded here (docs/a-file-manager-teaching-tips-design.md):
 *  - never pre-empt a gesture: only completed standard actions produce a tip;
 *  - learned beats seen: performing the advanced action ends its tip forever;
 *  - pull beats push: seeing an inline gesture label in a menu suppresses the bubble;
 *  - quiet gate: a tip fires only after the user has been idle for the delay;
 *  - budget: one visible tip, one shown tip per lifetime, session/region caps,
 *    minimum gap between tips, and auto-mute after repeated quick dismissals.
 */

export type TipRegion = "tabstrip" | "workgroups" | "list" | "navigator";

export type TipId =
  | "tab.reorder"
  | "tab.pin"
  | "tab.closeMiddle"
  | "tabstrip.wheel"
  | "wg.tabReorder"
  | "wg.tabToMembers"
  | "list.reorder"
  | "navigator.dragFiles"
  | "navigator.marquee";

export type CapabilityId =
  | "tab.reorder"
  | "tab.pin.dblclick"
  | "tab.close.middle"
  | "tabstrip.wheel"
  | "tab.duplicate.altClick"
  | "wgTab.reorder"
  | "wgTab.dropToMembers"
  | "list.reorder"
  | "list.rename.dblclick"
  | "file.dragDrop"
  | "list.marquee"
  | "col.resize";

export type PullCapabilityId =
  | "tab.pin"
  | "tab.close.middle"
  | "tab.duplicate.altClick"
  | "list.rename";

export type TipDef = {
  id: TipId;
  region: TipRegion;
  /** i18n key under help.tips.* */
  key: string;
  /** Quiet-gate delay after the triggering standard action completed. */
  delayMs: number;
  /** Higher wins when one event yields several candidates. */
  priority: number;
  /** Performing this capability ends the tip permanently. */
  capability: CapabilityId;
  /** Seeing this inline menu label suppresses the bubble. */
  pull?: PullCapabilityId;
};

export const TIP_DEFS: Readonly<Record<TipId, TipDef>> = {
  "tab.reorder": {
    id: "tab.reorder",
    region: "tabstrip",
    key: "help.tips.tabReorder",
    delayMs: 700,
    priority: 30,
    capability: "tab.reorder",
  },
  "tab.pin": {
    id: "tab.pin",
    region: "tabstrip",
    key: "help.tips.tabPin",
    delayMs: 800,
    priority: 10,
    capability: "tab.pin.dblclick",
    pull: "tab.pin",
  },
  "tab.closeMiddle": {
    id: "tab.closeMiddle",
    region: "tabstrip",
    key: "help.tips.tabCloseMiddle",
    delayMs: 700,
    priority: 35,
    capability: "tab.close.middle",
    pull: "tab.close.middle",
  },
  "tabstrip.wheel": {
    id: "tabstrip.wheel",
    region: "tabstrip",
    key: "help.tips.tabWheel",
    delayMs: 700,
    priority: 50,
    capability: "tabstrip.wheel",
  },
  "wg.tabReorder": {
    id: "wg.tabReorder",
    region: "workgroups",
    key: "help.tips.wgTabReorder",
    delayMs: 700,
    priority: 30,
    capability: "wgTab.reorder",
  },
  "wg.tabToMembers": {
    id: "wg.tabToMembers",
    region: "workgroups",
    key: "help.tips.wgTabToMembers",
    delayMs: 700,
    priority: 45,
    capability: "wgTab.dropToMembers",
  },
  "list.reorder": {
    id: "list.reorder",
    region: "list",
    key: "help.tips.listReorder",
    delayMs: 700,
    priority: 30,
    capability: "list.reorder",
  },
  "navigator.dragFiles": {
    id: "navigator.dragFiles",
    region: "navigator",
    key: "help.tips.navigatorDragFiles",
    delayMs: 800,
    priority: 40,
    capability: "file.dragDrop",
  },
  "navigator.marquee": {
    id: "navigator.marquee",
    region: "navigator",
    key: "help.tips.navigatorMarquee",
    delayMs: 800,
    priority: 40,
    capability: "list.marquee",
  },
};

export const SESSION_LIMITS = {
  maxPerSession: 2,
  firstRunMaxPerSession: 1,
  maxPerRegionPerSession: 1,
  gapMs: 90_000,
  visibleMs: 8_000,
  ignoreWindowMs: 1_500,
  maxIgnored: 2,
  /** Pointer travel (px) that resets the quiet gate. */
  quietResetPx: 4,
  /** Standard actions required before the first-ever session may show a tip. */
  firstRunMinActions: 3,
} as const;

/** Shortquiet gate used after an overflow-edge dwell already waited. */
export const WHEEL_DWELL_QUIET_MS = 150;

/** Re-check interval while a transient blocker (held modifier) is active. */
export const MODIFIER_POLL_MS = 120;

export type TipProgressView = {
  isTipShown(id: string): boolean;
  markTipShown(id: string): void;
  isLearned(cap: string): boolean;
  markLearned(cap: string): void;
  isPullExposed(cap: string): boolean;
  markPullExposed(cap: string): void;
  getCount(key: string): number;
  bumpCount(key: string): number;
};

export type TipEngineDeps = {
  progress: TipProgressView;
  now?: () => number;
  isBlocked?: () => boolean;
  /** Transient blocker (held modifier keys): delaying display is enough. */
  isTransientBlocked?: () => boolean;
  isFirstRun?: () => boolean;
  /** Position + render the bubble; return false to abort without consuming the tip. */
  present?: (id: TipId) => boolean;
  hide?: () => void;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
};

export type TipAction =
  | {
      kind: "tabSwitch";
      fromId: string;
      toId: string;
      existingBoth: boolean;
      tabCount: number;
      clippedTab?: boolean;
      overflow?: boolean;
    }
  | { kind: "tabOpened"; tabCount: number }
  | { kind: "tabCloseX"; remainingTabs: number }
  | { kind: "tabClippedClick"; overflow: boolean }
  | { kind: "tabWheelEdgeDwell"; overflow: boolean }
  | { kind: "tabMenuOpen" }
  | { kind: "wgSwitch"; liveTabs: number }
  | { kind: "wgCopyPath"; liveTabs: number }
  | { kind: "wgAddTabToMembers"; liveTabs: number }
  | { kind: "wgSaveMembers"; liveTabs: number }
  | { kind: "listActivate"; listKey: string; itemId: string; itemCount: number }
  | { kind: "pasteDone" }
  | { kind: "multiSelectCombo"; selectedCount: number }
  | { kind: "learned"; capability: CapabilityId }
  | { kind: "pullExposed"; capability: PullCapabilityId };

export type TipSessionSnapshot = {
  standardActions: number;
  tabSwitchCount: number;
  listActivateCount: number;
  multiSelectCount: number;
  shownCount: number;
  shownByRegion: Readonly<Record<string, number>>;
  muted: boolean;
};

type PendingTip = {
  id: TipId;
  delayMs: number;
  dueAt: number;
  handle: unknown;
};

export function createTipEngine(deps: TipEngineDeps) {
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelSchedule =
    deps.cancelSchedule ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const progress = deps.progress;
  const isBlocked = deps.isBlocked ?? (() => false);
  const isTransientBlocked = deps.isTransientBlocked ?? (() => false);
  const isFirstRun = deps.isFirstRun ?? (() => false);
  const present = deps.present ?? (() => true);
  const hide = deps.hide ?? (() => undefined);

  const session = {
    standardActions: 0,
    tabSwitchCount: 0,
    listActivateCount: 0,
    lastActivateKey: "",
    multiSelectCount: 0,
    shownCount: 0,
    shownByRegion: {} as Record<string, number>,
    lastShownAt: Number.NEGATIVE_INFINITY,
    ignoredCount: 0,
    muted: false,
  };

  let pending: PendingTip | null = null;
  let visible: { id: TipId; shownAt: number; hideHandle: unknown } | null = null;
  let moveAccumX = 0;
  let moveAccumY = 0;

  function sessionCap(): number {
    return isFirstRun()
      ? SESSION_LIMITS.firstRunMaxPerSession
      : SESSION_LIMITS.maxPerSession;
  }

  function isEligible(id: TipId): boolean {
    const def = TIP_DEFS[id];
    if (!def) return false;
    if (progress.isTipShown(id)) return false;
    if (progress.isLearned(def.capability)) return false;
    if (def.pull && progress.isPullExposed(def.pull)) return false;
    if (session.muted) return false;
    if (visible) return false;
    if (session.shownCount >= sessionCap()) return false;
    if ((session.shownByRegion[def.region] ?? 0) >= SESSION_LIMITS.maxPerRegionPerSession) {
      return false;
    }
    if (now() - session.lastShownAt < SESSION_LIMITS.gapMs) return false;
    if (isFirstRun() && session.standardActions < SESSION_LIMITS.firstRunMinActions) {
      return false;
    }
    if (isBlocked()) return false;
    return true;
  }

  function clearPending(): void {
    if (!pending) return;
    cancelSchedule(pending.handle);
    pending = null;
  }

  function armPendingTimer(p: PendingTip): void {
    p.handle = schedule(() => {
      if (pending !== p) return;
      firePending();
    }, Math.max(0, p.dueAt - now()));
  }

  function offer(id: TipId, delayOverride?: number): void {
    const def = TIP_DEFS[id];
    if (!def) return;
    if (!isEligible(id)) return;
    clearPending();
    const delayMs = delayOverride ?? def.delayMs;
    const p: PendingTip = {
      id,
      delayMs,
      dueAt: now() + delayMs,
      handle: null,
    };
    pending = p;
    armPendingTimer(p);
  }

  function firePending(): void {
    const p = pending;
    if (!p) return;
    // A held modifier (Ctrl/Shift multi-select) blocks display until released;
    // keep the pending tip alive and re-check instead of dropping it.
    if (isBlocked() || isTransientBlocked()) {
      p.dueAt = now() + MODIFIER_POLL_MS;
      armPendingTimer(p);
      return;
    }
    pending = null;
    if (!isEligible(p.id)) return;
    if (!present(p.id)) return;
    progress.markTipShown(p.id);
    const def = TIP_DEFS[p.id];
    session.shownCount += 1;
    session.shownByRegion[def.region] = (session.shownByRegion[def.region] ?? 0) + 1;
    session.lastShownAt = now();
    const entry = {
      id: p.id,
      shownAt: now(),
      hideHandle: null as unknown,
    };
    entry.hideHandle = schedule(() => {
      if (visible !== entry) return;
      hideVisible(false);
    }, SESSION_LIMITS.visibleMs);
    visible = entry;
  }

  function hideVisible(byUser: boolean): void {
    if (!visible) return;
    const current = visible;
    visible = null;
    cancelSchedule(current.hideHandle);
    hide();
    if (byUser && now() - current.shownAt < SESSION_LIMITS.ignoreWindowMs) {
      session.ignoredCount += 1;
      if (session.ignoredCount >= SESSION_LIMITS.maxIgnored) {
        session.muted = true;
      }
    }
  }

  function endCapability(capability: CapabilityId): void {
    if (pending && TIP_DEFS[pending.id].capability === capability) clearPending();
    if (visible && TIP_DEFS[visible.id].capability === capability) hideVisible(false);
    progress.markLearned(capability);
  }

  function recordOne(action: TipAction, candidates: Array<{ id: TipId; delayMs?: number }>): void {
    switch (action.kind) {
      case "learned":
        endCapability(action.capability);
        return;
      case "pullExposed":
        progress.markPullExposed(action.capability);
        if (pending && TIP_DEFS[pending.id].pull === action.capability) clearPending();
        return;
      case "tabMenuOpen":
        progress.markPullExposed("tab.pin");
        progress.markPullExposed("tab.close.middle");
        progress.markPullExposed("tab.duplicate.altClick");
        clearPending();
        hideVisible(false);
        return;
      default:
        break;
    }

    session.standardActions += 1;

    switch (action.kind) {
      case "tabSwitch": {
        if (action.clippedTab && action.overflow) {
          candidates.push({ id: "tabstrip.wheel" });
        }
        if (
          action.existingBoth &&
          action.fromId &&
          action.toId &&
          action.fromId !== action.toId &&
          action.tabCount >= 3
        ) {
          session.tabSwitchCount += 1;
          if (session.tabSwitchCount >= 2) candidates.push({ id: "tab.reorder" });
        }
        if (action.tabCount >= 4) candidates.push({ id: "tab.pin" });
        break;
      }
      case "tabOpened": {
        if (action.tabCount >= 4) candidates.push({ id: "tab.pin" });
        break;
      }
      case "tabCloseX": {
        const count = progress.bumpCount("closeX");
        if (count >= 3 && action.remainingTabs >= 2) {
          candidates.push({ id: "tab.closeMiddle" });
        }
        break;
      }
      case "tabClippedClick": {
        if (action.overflow) candidates.push({ id: "tabstrip.wheel" });
        break;
      }
      case "tabWheelEdgeDwell": {
        if (action.overflow) {
          candidates.push({ id: "tabstrip.wheel", delayMs: WHEEL_DWELL_QUIET_MS });
        }
        break;
      }
      case "wgSwitch":
      case "wgCopyPath": {
        if (action.liveTabs >= 3) candidates.push({ id: "wg.tabReorder" });
        break;
      }
      case "wgAddTabToMembers":
      case "wgSaveMembers": {
        candidates.push({ id: "wg.tabToMembers" });
        if (action.liveTabs >= 3) candidates.push({ id: "wg.tabReorder" });
        break;
      }
      case "listActivate": {
        const key = `${action.listKey}:${action.itemId}`;
        if (action.itemId && key !== session.lastActivateKey) {
          session.lastActivateKey = key;
          session.listActivateCount += 1;
          if (action.itemCount >= 3 && session.listActivateCount >= 2) {
            candidates.push({ id: "list.reorder" });
          }
        }
        break;
      }
      case "pasteDone":
        candidates.push({ id: "navigator.dragFiles" });
        break;
      case "multiSelectCombo": {
        if (action.selectedCount >= 2) {
          session.multiSelectCount += 1;
          if (session.multiSelectCount >= 2) candidates.push({ id: "navigator.marquee" });
        }
        break;
      }
      default:
        break;
    }
  }

  function record(input: TipAction | TipAction[]): void {
    const actions = Array.isArray(input) ? input : [input];
    const candidates: Array<{ id: TipId; delayMs?: number }> = [];
    for (const action of actions) recordOne(action, candidates);
    if (!candidates.length) return;
    // One tip per event: highest priority eligible candidate wins; the rest
    // are dropped for this event (never queued late).
    const ranked = [...candidates].sort(
      (a, b) => TIP_DEFS[b.id].priority - TIP_DEFS[a.id].priority,
    );
    for (const candidate of ranked) {
      if (isEligible(candidate.id)) {
        offer(candidate.id, candidate.delayMs);
        return;
      }
    }
  }

  /** Any new press / key / wheel / menu / drag cancels the pending tip. */
  function noteInput(): void {
    clearPending();
  }

  /** Pointer travel of 4px or more resets the quiet gate from now. */
  function notePointerMove(dx: number, dy: number): void {
    moveAccumX += dx;
    moveAccumY += dy;
    if (Math.hypot(moveAccumX, moveAccumY) < SESSION_LIMITS.quietResetPx) return;
    moveAccumX = 0;
    moveAccumY = 0;
    if (!pending) return;
    cancelSchedule(pending.handle);
    pending.dueAt = now() + pending.delayMs;
    armPendingTimer(pending);
  }

  function noteRouteChange(): void {
    clearPending();
    hideVisible(false);
  }

  /**
   * Modifiers were released (e.g. after Ctrl/Shift+click multi-select): the
   * quiet gate only starts counting from the release, per the design.
   */
  function noteBlockerCleared(): void {
    if (!pending) return;
    if (isBlocked() || isTransientBlocked()) return;
    cancelSchedule(pending.handle);
    pending.dueAt = now() + pending.delayMs;
    armPendingTimer(pending);
  }

  /** A user press dismisses the visible bubble (counts as ignored if too quick). */
  function dismissVisible(byUser: boolean): void {
    hideVisible(byUser);
  }

  function snapshot(): TipSessionSnapshot {
    return {
      standardActions: session.standardActions,
      tabSwitchCount: session.tabSwitchCount,
      listActivateCount: session.listActivateCount,
      multiSelectCount: session.multiSelectCount,
      shownCount: session.shownCount,
      shownByRegion: { ...session.shownByRegion },
      muted: session.muted,
    };
  }

  return {
    record,
    noteInput,
    notePointerMove,
    noteRouteChange,
    noteBlockerCleared,
    dismissVisible,
    snapshot,
    pendingTipId: (): TipId | null => pending?.id ?? null,
    visibleTipId: (): TipId | null => visible?.id ?? null,
    isMuted: (): boolean => session.muted,
  };
}

/* ----------------------------- placement -------------------------------- */

export type TipRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type TipSize = { width: number; height: number };
export type TipViewport = { width: number; height: number };
export type TipPoint = { x: number; y: number };

export type TipPlacementPreference = "below-start" | "below-end" | "inside-auto";

const PLACEMENT_MARGIN = 8;
const POINTER_GUARD = 48;
const ANCHOR_GAP = 8;
const INSIDE_INSET = 12;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function fits(
  pos: { left: number; top: number },
  size: TipSize,
  viewport: TipViewport,
): boolean {
  return (
    pos.left >= PLACEMENT_MARGIN &&
    pos.top >= PLACEMENT_MARGIN &&
    pos.left + size.width <= viewport.width - PLACEMENT_MARGIN &&
    pos.top + size.height <= viewport.height - PLACEMENT_MARGIN
  );
}

function overlapsPointer(
  pos: { left: number; top: number },
  size: TipSize,
  pointer: TipPoint | null,
): boolean {
  if (!pointer) return false;
  return (
    pointer.x >= pos.left - POINTER_GUARD &&
    pointer.x <= pos.left + size.width + POINTER_GUARD &&
    pointer.y >= pos.top - POINTER_GUARD &&
    pointer.y <= pos.top + size.height + POINTER_GUARD
  );
}

/**
 * Pick a position that stays inside the viewport and keeps a 48px guard around
 * the pointer / just-operated target. Returns null when nothing fits — the
 * caller must skip the tip rather than push it to the screen center.
 */
export function positionTip(
  anchor: TipRect,
  size: TipSize,
  viewport: TipViewport,
  pointer: TipPoint | null,
  prefer: TipPlacementPreference = "inside-auto",
): { left: number; top: number } | null {
  const maxLeft = viewport.width - size.width - PLACEMENT_MARGIN;
  const maxTop = viewport.height - size.height - PLACEMENT_MARGIN;
  const belowTop = anchor.bottom + ANCHOR_GAP;
  const aboveTop = anchor.top - size.height - ANCHOR_GAP;
  const belowStart = {
    left: clamp(anchor.left + ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: belowTop,
  };
  const belowEnd = {
    left: clamp(anchor.right - size.width - ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: belowTop,
  };
  const belowStartClamped = {
    left: clamp(anchor.left + ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: clamp(belowTop, PLACEMENT_MARGIN, maxTop),
  };
  const belowEndClamped = {
    left: clamp(anchor.right - size.width - ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: clamp(belowTop, PLACEMENT_MARGIN, maxTop),
  };
  const aboveStart = {
    left: clamp(anchor.left + ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: aboveTop,
  };
  const aboveEnd = {
    left: clamp(anchor.right - size.width - ANCHOR_GAP, PLACEMENT_MARGIN, maxLeft),
    top: aboveTop,
  };
  const insideBottomStart = {
    left: clamp(anchor.left + INSIDE_INSET, PLACEMENT_MARGIN, maxLeft),
    top: clamp(anchor.bottom - size.height - INSIDE_INSET, PLACEMENT_MARGIN, maxTop),
  };
  const insideTopEnd = {
    left: clamp(anchor.right - size.width - INSIDE_INSET, PLACEMENT_MARGIN, maxLeft),
    top: clamp(anchor.top + INSIDE_INSET, PLACEMENT_MARGIN, maxTop),
  };
  const insideTopStart = {
    left: clamp(anchor.left + INSIDE_INSET, PLACEMENT_MARGIN, maxLeft),
    top: clamp(anchor.top + INSIDE_INSET, PLACEMENT_MARGIN, maxTop),
  };

  const candidates =
    prefer === "below-end"
      ? [belowEnd, aboveEnd, belowEndClamped, insideTopEnd, insideBottomStart]
      : prefer === "below-start"
        ? [belowStart, aboveStart, belowStartClamped, insideTopStart, insideBottomStart]
        : [
            belowStartClamped,
            aboveStart,
            insideBottomStart,
            insideTopEnd,
            insideTopStart,
          ];

  for (const pos of candidates) {
    if (!fits(pos, size, viewport)) continue;
    if (overlapsPointer(pos, size, pointer)) continue;
    return pos;
  }
  return null;
}
