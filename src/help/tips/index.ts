// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reactive/DOM glue for one-time operation teaching tips.
 *
 * All policy lives in `engine.ts` (pure, headless-testable). This module owns
 * the singleton engine, global input listeners (quiet gate + dismissal),
 * hard blockers (tours, menus, dialogs, inputs, modifiers, focus loss) and the
 * reactive bubble payload rendered by `TeachingTipHost.vue`.
 */

import { ref } from "vue";
import { activeTour } from "../tourState.ts";
import {
  bumpCount,
  getCount,
  hasAnyProgress,
  isLearned,
  isPullExposed,
  isTipShown,
  markLearned,
  markPullExposed,
  markTipShown,
} from "../progress.ts";
import {
  createTipEngine,
  TIP_DEFS,
  type CapabilityId,
  type TipAction,
  type TipId,
} from "./engine.ts";

export type ActiveTeachingTip = {
  id: TipId;
  left: number;
  top: number;
};

export type TipPresenter = (
  id: TipId,
) => { left: number; top: number } | null;

export const activeTeachingTip = ref<ActiveTeachingTip | null>(null);

let presenter: TipPresenter = () => null;
let installed = false;
let pointerDown = false;
let lastPointer: { x: number; y: number } | null = null;
const heldModifiers = new Set<string>();

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

function hasBlockingLayer(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState === "hidden") return true;
  if (!document.hasFocus()) return true;
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    const tag = active.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || active.isContentEditable) return true;
  }
  if (
    document.querySelector(
      '.hint-bubble, [role="menu"], [role="dialog"], [role="alertdialog"]',
    )
  ) {
    return true;
  }
  return false;
}

function isBlocked(): boolean {
  if (activeTour.value) return true;
  if (pointerDown) return true;
  return hasBlockingLayer();
}

/** Held modifiers only defer a pending tip until released (Ctrl/Shift multi-select). */
function isTransientBlocked(): boolean {
  return heldModifiers.size > 0;
}

const firstRunSession = !hasAnyProgress();

const engine = createTipEngine({
  progress: {
    isTipShown,
    markTipShown,
    isLearned,
    markLearned,
    isPullExposed,
    markPullExposed,
    getCount,
    bumpCount,
  },
  isBlocked,
  isTransientBlocked,
  isFirstRun: () => firstRunSession,
  present: (id) => {
    const pos = presenter(id);
    if (!pos) return false;
    activeTeachingTip.value = { id, left: pos.left, top: pos.top };
    return true;
  },
  hide: () => {
    activeTeachingTip.value = null;
  },
});

/** The host registers the DOM measuring/placement presenter once on mount. */
export function registerTeachingTipPresenter(fn: TipPresenter): void {
  presenter = fn;
}

/** Last pointer position (viewport coords), or null before the first move. */
export function getLastTeachingTipPointer(): { x: number; y: number } | null {
  return lastPointer;
}

export function getTipMessageKey(id: TipId): string {
  return TIP_DEFS[id].key;
}

function record(action: TipAction | TipAction[]): void {
  engine.record(action);
}

/* --------------------------- global listeners ---------------------------- */

export function installTeachingTips(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener(
    "pointerdown",
    () => {
      pointerDown = true;
      engine.dismissVisible(true);
      engine.noteInput();
    },
    true,
  );
  const releasePointer = () => {
    pointerDown = false;
  };
  window.addEventListener("pointerup", releasePointer, true);
  window.addEventListener("pointercancel", releasePointer, true);

  window.addEventListener(
    "pointermove",
    (event) => {
      const prev = lastPointer;
      lastPointer = { x: event.clientX, y: event.clientY };
      if (!prev) return;
      engine.notePointerMove(event.clientX - prev.x, event.clientY - prev.y);
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (event) => {
      if (MODIFIER_KEYS.has(event.key)) heldModifiers.add(event.key);
      engine.noteInput();
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (event) => {
      if (!MODIFIER_KEYS.has(event.key)) return;
      heldModifiers.delete(event.key);
      if (heldModifiers.size === 0) engine.noteBlockerCleared();
    },
    true,
  );

  window.addEventListener("wheel", () => engine.noteInput(), {
    capture: true,
    passive: true,
  });
  window.addEventListener("contextmenu", () => engine.noteInput(), true);
  window.addEventListener("dragstart", () => engine.noteInput(), true);

  window.addEventListener("blur", () => {
    heldModifiers.clear();
    pointerDown = false;
    engine.noteInput();
    engine.dismissVisible(false);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      engine.noteInput();
      engine.dismissVisible(false);
    }
  });
}

/** Host calls this when the route changes: pending/visible tips never leak across pages. */
export function noteTeachingTipRouteChange(): void {
  engine.noteRouteChange();
}

/* ------------------------- action helpers for views ----------------------- */

export function recordTabSwitch(input: {
  fromId: string;
  toId: string;
  existingBoth: boolean;
  tabCount: number;
  clippedTab?: boolean;
  overflow?: boolean;
}): void {
  record({ kind: "tabSwitch", ...input });
}

export function recordTabOpened(tabCount: number): void {
  record({ kind: "tabOpened", tabCount });
}

export function recordTabCloseX(remainingTabs: number): void {
  record({ kind: "tabCloseX", remainingTabs });
}

export function recordTabWheelEdgeDwell(overflow: boolean): void {
  record({ kind: "tabWheelEdgeDwell", overflow });
}

export function recordTabMenuOpen(): void {
  record({ kind: "tabMenuOpen" });
}

export function recordWgSwitch(liveTabs: number): void {
  record({ kind: "wgSwitch", liveTabs });
}

export function recordWgCopyPath(liveTabs: number): void {
  record({ kind: "wgCopyPath", liveTabs });
}

export function recordWgAddTabToMembers(liveTabs: number): void {
  record({ kind: "wgAddTabToMembers", liveTabs });
}

export function recordWgSaveMembers(liveTabs: number): void {
  record({ kind: "wgSaveMembers", liveTabs });
}

/** Group switch inside Work Groups: list activation (C1) + live-tab area (B1). */
export function recordWorkGroupSwitch(input: {
  groupId: string;
  groupCount: number;
  liveTabs: number;
}): void {
  record([
    { kind: "listActivate", listKey: "workgroups", itemId: input.groupId, itemCount: input.groupCount },
    { kind: "wgSwitch", liveTabs: input.liveTabs },
  ]);
}

export function recordProjectActivate(input: {
  projectId: string;
  projectCount: number;
}): void {
  record({
    kind: "listActivate",
    listKey: "projects",
    itemId: input.projectId,
    itemCount: input.projectCount,
  });
}

export function recordPasteSuccess(): void {
  record({ kind: "pasteDone" });
}

export function recordMultiSelectCombo(selectedCount: number): void {
  record({ kind: "multiSelectCombo", selectedCount });
}

export function recordLearnedTipCapability(capability: CapabilityId): void {
  record({ kind: "learned", capability });
}

/** Opening a list `···` menu shows the inline "重命名 · 双击" label. */
export function recordListMenuOpen(): void {
  record({ kind: "pullExposed", capability: "list.rename" });
  engine.noteInput();
}

export function recordTabReorderDone(): void {
  recordLearnedTipCapability("tab.reorder");
}

export function recordTabPinDblclick(): void {
  recordLearnedTipCapability("tab.pin.dblclick");
}

export function recordTabCloseMiddle(): void {
  recordLearnedTipCapability("tab.close.middle");
}

export function recordTabWheelScrolled(): void {
  recordLearnedTipCapability("tabstrip.wheel");
}

export function recordTabDuplicateAltClick(): void {
  recordLearnedTipCapability("tab.duplicate.altClick");
}

export function recordWgTabReorderDone(): void {
  recordLearnedTipCapability("wgTab.reorder");
}

export function recordWgTabDropToMembersDone(): void {
  recordLearnedTipCapability("wgTab.dropToMembers");
}

export function recordListReorderDone(): void {
  recordLearnedTipCapability("list.reorder");
}

export function recordListRenameDblclick(): void {
  recordLearnedTipCapability("list.rename.dblclick");
}

export function recordNativeDropDone(): void {
  recordLearnedTipCapability("file.dragDrop");
}

export function recordMarqueeDone(): void {
  recordLearnedTipCapability("list.marquee");
}

export function recordColResizeDone(): void {
  recordLearnedTipCapability("col.resize");
}

/** Whether the user already mastered a capability (e.g. column resize tooltip). */
export function isTipCapabilityLearned(capability: CapabilityId): boolean {
  return isLearned(capability);
}
