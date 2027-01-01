// SPDX-License-Identifier: GPL-3.0-or-later
// Behavioral unit for one-time operation teaching tips:
//  - src/help/tips/engine.ts (pure decision engine, fake clock)
//  - src/help/progress.ts v1 -> v2 migration + single-key reset (fake localStorage)
// Pinned by scripts/check-teaching-tips.mjs.

import assert from "node:assert/strict";
import {
  createTipEngine,
  positionTip,
  SESSION_LIMITS,
  TIP_DEFS,
  type TipId,
  type TipProgressView,
} from "../src/help/tips/engine.ts";

/* ------------------------------ fake clock ------------------------------- */

function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    cancelSchedule: (handle: unknown) => {
      timers.delete(handle as number);
    },
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let nextId: number | null = null;
        let nextAt = Number.POSITIVE_INFINITY;
        for (const [id, timer] of timers) {
          if (timer.at <= target && timer.at < nextAt) {
            nextAt = timer.at;
            nextId = id;
          }
        }
        if (nextId == null) break;
        const timer = timers.get(nextId)!;
        timers.delete(nextId);
        now = timer.at;
        timer.fn();
      }
      now = target;
    },
    pendingTimers: () => timers.size,
  };
}

function makeProgress(): TipProgressView & {
  shown: Set<string>;
  learned: Set<string>;
  pull: Set<string>;
  counts: Map<string, number>;
} {
  const shown = new Set<string>();
  const learned = new Set<string>();
  const pull = new Set<string>();
  const counts = new Map<string, number>();
  return {
    shown,
    learned,
    pull,
    counts,
    isTipShown: (id) => shown.has(id),
    markTipShown: (id) => {
      shown.add(id);
    },
    isLearned: (cap) => learned.has(cap),
    markLearned: (cap) => {
      learned.add(cap);
    },
    isPullExposed: (cap) => pull.has(cap),
    markPullExposed: (cap) => {
      pull.add(cap);
    },
    getCount: (key) => counts.get(key) ?? 0,
    bumpCount: (key) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
  };
}

type EngineOptions = {
  blocked?: boolean;
  transient?: boolean;
  firstRun?: boolean;
};

function makeEngine(options: EngineOptions = {}) {
  const clock = makeClock();
  const progress = makeProgress();
  let blocked = options.blocked ?? false;
  let transient = options.transient ?? false;
  let firstRun = options.firstRun ?? false;
  let presentOk = true;
  const presented: TipId[] = [];
  let hiddenCount = 0;

  const engine = createTipEngine({
    progress,
    now: clock.now,
    schedule: clock.schedule,
    cancelSchedule: clock.cancelSchedule,
    isBlocked: () => blocked,
    isTransientBlocked: () => transient,
    isFirstRun: () => firstRun,
    present: (id) => {
      if (!presentOk) return false;
      presented.push(id);
      return true;
    },
    hide: () => {
      hiddenCount += 1;
    },
  });

  return {
    engine,
    clock,
    progress,
    presented,
    get hiddenCount() {
      return hiddenCount;
    },
    setBlocked(value: boolean) {
      blocked = value;
    },
    setTransient(value: boolean) {
      transient = value;
    },
    setFirstRun(value: boolean) {
      firstRun = value;
    },
    setPresentOk(value: boolean) {
      presentOk = value;
    },
  };
}

const tabSwitch = (
  fromId: string,
  toId: string,
  tabCount: number,
  extra: { clippedTab?: boolean; overflow?: boolean } = {},
) => ({
  kind: "tabSwitch" as const,
  fromId,
  toId,
  existingBoth: true,
  tabCount,
  ...extra,
});

/* ----------------------------- catalog sanity ---------------------------- */

assert.equal(Object.keys(TIP_DEFS).length, 9, "nine one-time tip definitions");
for (const [id, def] of Object.entries(TIP_DEFS)) {
  assert.equal(def.id, id);
  assert.ok(def.key.startsWith("help.tips."), `${id} uses a help.tips.* i18n key`);
  assert.ok(def.delayMs >= 600 && def.delayMs <= 900, `${id} delay stays in the quiet-gate range`);
}

/* ------------------------------ never pre-empt --------------------------- */

{
  const { engine, clock, presented } = makeEngine();
  // No completed standard action — just time passing must never show anything.
  clock.advance(10_000);
  assert.equal(presented.length, 0);
  assert.equal(engine.pendingTipId(), null);
  assert.equal(engine.visibleTipId(), null);
}

/* --------------------- A1: second existing-tab switch -------------------- */

{
  const { engine, clock, progress, presented } = makeEngine();
  // First switch is exploratory: nothing is pending, nothing shown.
  engine.record(tabSwitch("a", "b", 3));
  assert.equal(engine.pendingTipId(), null);
  clock.advance(5_000);
  assert.equal(presented.length, 0);

  // Second switch between two existing tabs with >=3 tabs arms a 700ms gate.
  engine.record(tabSwitch("b", "a", 3));
  assert.equal(engine.pendingTipId(), "tab.reorder");
  clock.advance(699);
  assert.equal(presented.length, 0);
  clock.advance(1);
  assert.deepEqual(presented, ["tab.reorder"]);
  assert.equal(engine.visibleTipId(), "tab.reorder");
  assert.ok(progress.isTipShown("tab.reorder"));

  // Auto-hide after 8s without counting as a user dismissal.
  clock.advance(SESSION_LIMITS.visibleMs - 1);
  assert.equal(engine.visibleTipId(), "tab.reorder");
  clock.advance(1);
  assert.equal(engine.visibleTipId(), null);
}

/* ----------------------- quiet gate is cancelled by input ---------------- */

{
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 3));
  engine.record(tabSwitch("b", "c", 3));
  assert.equal(engine.pendingTipId(), "tab.reorder");
  engine.noteInput(); // any press / key / wheel / menu / drag
  assert.equal(engine.pendingTipId(), null);
  clock.advance(5_000);
  assert.equal(presented.length, 0);
}

{
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 3));
  engine.record(tabSwitch("b", "c", 3));
  clock.advance(400);
  engine.notePointerMove(5, 0); // > 4px resets the gate from now
  assert.equal(engine.pendingTipId(), "tab.reorder");
  clock.advance(699);
  assert.equal(presented.length, 0);
  clock.advance(1);
  assert.deepEqual(presented, ["tab.reorder"]);
}

/* ------------------- learned ends a tip forever (会了就不教) -------------- */

{
  const { engine, clock, progress, presented } = makeEngine();
  // Natural drag reorder happens first: learned is permanent.
  engine.record({ kind: "learned", capability: "tab.reorder" });
  assert.ok(progress.isLearned("tab.reorder"));
  for (let i = 0; i < 10; i += 1) {
    engine.record(tabSwitch("a", i % 2 === 0 ? "b" : "a", 3));
  }
  clock.advance(5_000);
  assert.equal(presented.length, 0);
  assert.equal(engine.pendingTipId(), null);
}

{
  const h = makeEngine();
  h.engine.record(tabSwitch("a", "b", 3));
  h.engine.record(tabSwitch("b", "a", 3));
  h.clock.advance(700);
  assert.deepEqual(h.presented, ["tab.reorder"]);
  h.engine.record({ kind: "learned", capability: "tab.reorder" });
  assert.equal(h.engine.visibleTipId(), null);
  assert.ok(h.hiddenCount >= 1);
  // Learned cancels a pending gate too.
  const other = makeEngine();
  other.engine.record(tabSwitch("a", "b", 3));
  other.engine.record(tabSwitch("b", "a", 3));
  assert.equal(other.engine.pendingTipId(), "tab.reorder");
  other.engine.record({ kind: "learned", capability: "tab.reorder" });
  assert.equal(other.engine.pendingTipId(), null);
  other.clock.advance(2_000);
  assert.equal(other.presented.length, 0);
}

/* ------------------- pull beats push (菜单标注过就不再弹) ---------------- */

{
  const { engine, clock, progress, presented } = makeEngine();
  engine.record({ kind: "pullExposed", capability: "tab.pin" });
  assert.ok(progress.isPullExposed("tab.pin"));
  engine.record({ kind: "tabOpened", tabCount: 4 });
  assert.equal(engine.pendingTipId(), null);
  clock.advance(2_000);
  assert.equal(presented.length, 0);
}

{
  const { engine, clock, progress, presented } = makeEngine();
  // Pending A1 is cancelled by opening the tab menu; menu marks all gestures pulled.
  engine.record(tabSwitch("a", "b", 3));
  engine.record(tabSwitch("b", "a", 3));
  assert.equal(engine.pendingTipId(), "tab.reorder");
  engine.record({ kind: "tabMenuOpen" });
  assert.equal(engine.pendingTipId(), null);
  assert.ok(progress.isPullExposed("tab.pin"));
  assert.ok(progress.isPullExposed("tab.close.middle"));
  assert.ok(progress.isPullExposed("tab.duplicate.altClick"));
  clock.advance(2_000);
  assert.equal(presented.length, 0);
  engine.record({ kind: "tabOpened", tabCount: 5 });
  clock.advance(2_000);
  assert.equal(presented.length, 0);
}

/* ------------------------- A2: fourth tab opened -------------------------- */

{
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "tabOpened", tabCount: 3 });
  clock.advance(2_000);
  assert.equal(presented.length, 0);
  engine.record({ kind: "tabOpened", tabCount: 4 });
  assert.equal(engine.pendingTipId(), "tab.pin");
  clock.advance(799);
  assert.equal(presented.length, 0);
  clock.advance(1);
  assert.deepEqual(presented, ["tab.pin"]);
}

{
  // Same event yields A1 + A2: A1 (more specific) wins; A2 is dropped, not queued.
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 4));
  assert.equal(engine.pendingTipId(), "tab.pin");
  engine.noteInput();
  engine.record(tabSwitch("b", "a", 4));
  assert.equal(engine.pendingTipId(), "tab.reorder");
  clock.advance(700);
  assert.deepEqual(presented, ["tab.reorder"]);
  assert.equal(engine.pendingTipId(), null);
}

/* --------------------- A3: third close via the × button ------------------- */

{
  const { engine, clock, presented, progress } = makeEngine();
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  clock.advance(2_000);
  assert.equal(engine.pendingTipId(), null);
  assert.equal(presented.length, 0);
  assert.equal(progress.getCount("closeX"), 2);
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  assert.equal(engine.pendingTipId(), "tab.closeMiddle");
  clock.advance(700);
  assert.deepEqual(presented, ["tab.closeMiddle"]);
}

{
  // Third × but only one tab left: no benefit in teaching middle-click close.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  engine.record({ kind: "tabCloseX", remainingTabs: 3 });
  engine.record({ kind: "tabCloseX", remainingTabs: 1 });
  assert.equal(engine.pendingTipId(), null);
  clock.advance(2_000);
  assert.equal(presented.length, 0);
}

/* ------------------- A4: clipped tab / overflow edge dwell --------------- */

{
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 2, { clippedTab: true, overflow: true }));
  assert.equal(engine.pendingTipId(), "tabstrip.wheel");
  clock.advance(700);
  assert.deepEqual(presented, ["tabstrip.wheel"]);
}

{
  // Clipped click on the second existing-tab switch: A4 wins, A1 is dropped.
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 3, { clippedTab: true, overflow: true }));
  assert.equal(engine.pendingTipId(), "tabstrip.wheel");
  clock.advance(50);
  engine.noteInput();
  engine.record(tabSwitch("b", "a", 3, { clippedTab: true, overflow: true }));
  assert.equal(engine.pendingTipId(), "tabstrip.wheel");
  clock.advance(700);
  assert.deepEqual(presented, ["tabstrip.wheel"]);
  // A1 from the same event is discarded, never queued for later.
  assert.equal(engine.pendingTipId(), null);
}

{
  // Overflow-edge dwell already waited: only a short gate remains.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "tabWheelEdgeDwell", overflow: true });
  assert.equal(engine.pendingTipId(), "tabstrip.wheel");
  clock.advance(150);
  assert.deepEqual(presented, ["tabstrip.wheel"]);
}

/* --------------------- B1 / B2 / C1 / D1 / D2 candidates ------------------ */

{
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "wgSwitch", liveTabs: 2 });
  clock.advance(2_000);
  assert.equal(presented.length, 0);
  engine.record({ kind: "wgCopyPath", liveTabs: 3 });
  assert.equal(engine.pendingTipId(), "wg.tabReorder");
  clock.advance(700);
  assert.deepEqual(presented, ["wg.tabReorder"]);
}

{
  // add-to-members bubble (B2) outranks tab-reorder (B1) on the same event.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "wgAddTabToMembers", liveTabs: 5 });
  assert.equal(engine.pendingTipId(), "wg.tabToMembers");
  clock.advance(700);
  assert.deepEqual(presented, ["wg.tabToMembers"]);
}

{
  // C1: second distinct activation with >=3 items arms list.reorder.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "listActivate", listKey: "workgroups", itemId: "g1", itemCount: 3 });
  engine.record({ kind: "listActivate", listKey: "workgroups", itemId: "g1", itemCount: 3 });
  assert.equal(engine.pendingTipId(), null, "re-activating the same item is not a switch");
  engine.record({ kind: "listActivate", listKey: "workgroups", itemId: "g2", itemCount: 3 });
  assert.equal(engine.pendingTipId(), "list.reorder");
  clock.advance(700);
  assert.deepEqual(presented, ["list.reorder"]);
}

{
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), "navigator.dragFiles");
  clock.advance(799);
  assert.equal(presented.length, 0);
  clock.advance(1);
  assert.deepEqual(presented, ["navigator.dragFiles"]);
}

/* ------------------- D2: modifier release starts the 800ms gate ----------- */

{
  const { engine, clock, presented, setTransient } = makeEngine({ transient: true });
  engine.record({ kind: "multiSelectCombo", selectedCount: 2 });
  assert.equal(engine.pendingTipId(), null);
  engine.record({ kind: "multiSelectCombo", selectedCount: 2 });
  assert.equal(engine.pendingTipId(), "navigator.marquee");
  // Held Ctrl/Shift: even after 800ms nothing shows — the tip keeps waiting.
  clock.advance(800);
  assert.equal(presented.length, 0);
  clock.advance(500);
  assert.equal(presented.length, 0);
  assert.equal(engine.pendingTipId(), "navigator.marquee");
  // Modifier released: the full 800ms gate starts from the release.
  setTransient(false);
  engine.noteBlockerCleared();
  clock.advance(799);
  assert.equal(presented.length, 0);
  clock.advance(1);
  assert.deepEqual(presented, ["navigator.marquee"]);
}

/* --------------------------- budget & spacing ---------------------------- */

{
  // Gap: 90s between visible tips.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "pasteDone" });
  clock.advance(800);
  assert.deepEqual(presented, ["navigator.dragFiles"]);
  clock.advance(8_000); // auto-hide
  clock.advance(50_000);
  engine.record({ kind: "listActivate", listKey: "projects", itemId: "p1", itemCount: 3 });
  engine.record({ kind: "listActivate", listKey: "projects", itemId: "p2", itemCount: 3 });
  assert.equal(engine.pendingTipId(), null, "gap < 90s suppresses the next tip");
  clock.advance(40_000);
  engine.record({ kind: "listActivate", listKey: "projects", itemId: "p3", itemCount: 3 });
  assert.equal(engine.pendingTipId(), "list.reorder");
  clock.advance(700);
  assert.deepEqual(presented, ["navigator.dragFiles", "list.reorder"]);
}

{
  // Region cap (one per region per session) + session cap (two per session).
  const { engine, clock, presented } = makeEngine();
  engine.record(tabSwitch("a", "b", 3));
  engine.record(tabSwitch("b", "a", 3));
  clock.advance(700);
  assert.deepEqual(presented, ["tab.reorder"]);
  clock.advance(100_000);
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  engine.record({ kind: "tabCloseX", remainingTabs: 4 });
  assert.equal(engine.pendingTipId(), null, "same region already used its quota");
  engine.record({ kind: "wgSwitch", liveTabs: 3 });
  assert.equal(engine.pendingTipId(), "wg.tabReorder");
  clock.advance(700);
  assert.deepEqual(presented, ["tab.reorder", "wg.tabReorder"]);
  clock.advance(100_000);
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), null, "session cap of two tips reached");
}

{
  // Lifetime cap: a tip already shown is never shown again (even in a new session).
  const first = makeEngine();
  first.engine.record({ kind: "pasteDone" });
  first.clock.advance(800);
  assert.deepEqual(first.presented, ["navigator.dragFiles"]);

  const second = makeEngine();
  second.progress.markTipShown("navigator.dragFiles");
  second.engine.record({ kind: "pasteDone" });
  assert.equal(second.engine.pendingTipId(), null);
  second.clock.advance(2_000);
  assert.equal(second.presented.length, 0);
}

/* ----------------------- first-run protection guard ----------------------- */

{
  const { engine, clock, presented } = makeEngine({ firstRun: true });
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), null, "action 1 is not enough on first run");
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), null, "action 2 is not enough on first run");
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), "navigator.dragFiles");
  clock.advance(800);
  assert.deepEqual(presented, ["navigator.dragFiles"]);
  // First-run session allows only one tip even after the gap and with budget.
  clock.advance(100_000);
  engine.record({ kind: "multiSelectCombo", selectedCount: 2 });
  engine.record({ kind: "multiSelectCombo", selectedCount: 2 });
  assert.equal(engine.pendingTipId(), null);
}

/* ------------------ repeated quick dismissal mutes the session ------------ */

{
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "pasteDone" });
  clock.advance(800);
  assert.deepEqual(presented, ["navigator.dragFiles"]);
  // User presses within 1.5s: counts as one ignored tip.
  engine.dismissVisible(true);
  assert.equal(engine.snapshot().muted, false);
  clock.advance(90_000);
  engine.record({ kind: "wgSwitch", liveTabs: 3 });
  clock.advance(700);
  assert.deepEqual(presented, ["navigator.dragFiles", "wg.tabReorder"]);
  engine.dismissVisible(true);
  assert.equal(engine.isMuted(), true);
  assert.equal(engine.snapshot().muted, true);
  clock.advance(100_000);
  engine.record({ kind: "listActivate", listKey: "workgroups", itemId: "g1", itemCount: 3 });
  engine.record({ kind: "listActivate", listKey: "workgroups", itemId: "g2", itemCount: 3 });
  assert.equal(engine.pendingTipId(), null, "muted session shows nothing new");
}

{
  // Auto-hide / programmatic hide is never counted as "ignored".
  const { engine, clock } = makeEngine();
  engine.record({ kind: "pasteDone" });
  clock.advance(800);
  clock.advance(1_000);
  engine.dismissVisible(false);
  assert.equal(engine.snapshot().muted, false);
}

/* ----------------------- blockers and failed presentation ----------------- */

{
  const { engine, clock, presented, setBlocked } = makeEngine({ blocked: true });
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), null, "blocked layer suppresses the candidate");
  setBlocked(false);
  clock.advance(2_000);
  assert.equal(presented.length, 0);
}

{
  // Presenter failure (no fitting anchor) does not consume the lifetime slot.
  const { engine, clock, progress, presented, setPresentOk } = makeEngine();
  setPresentOk(false);
  engine.record({ kind: "pasteDone" });
  clock.advance(800);
  assert.equal(presented.length, 0);
  assert.equal(progress.isTipShown("navigator.dragFiles"), false);
  assert.equal(engine.visibleTipId(), null);
  assert.equal(engine.pendingTipId(), null);
  setPresentOk(true);
  engine.record({ kind: "pasteDone" });
  assert.equal(engine.pendingTipId(), "navigator.dragFiles");
  clock.advance(800);
  assert.deepEqual(presented, ["navigator.dragFiles"]);
  assert.equal(progress.isTipShown("navigator.dragFiles"), true);
}

{
  // Route change clears pending and visible tips.
  const { engine, clock, presented } = makeEngine();
  engine.record({ kind: "pasteDone" });
  engine.noteRouteChange();
  assert.equal(engine.pendingTipId(), null);
  clock.advance(2_000);
  assert.equal(presented.length, 0);
}

/* ------------------------------ positionTip ------------------------------ */

{
  const anchor = { left: 100, top: 100, right: 200, bottom: 140 };
  const size = { width: 200, height: 40 };
  const viewport = { width: 800, height: 600 };

  // Far pointer: placed below-start inside the viewport.
  const pos = positionTip(anchor, size, viewport, { x: 10, y: 500 }, "below-start");
  assert.deepEqual(pos, { left: 108, top: 148 });

  // Pointer right on the anchor: every candidate overlaps the 48px guard → null.
  const blocked = positionTip(anchor, size, viewport, { x: 150, y: 120 }, "below-start");
  assert.equal(blocked, null);

  // Anchor near the right edge clamps inside the viewport with below-end preference.
  const rightAnchor = { left: 740, top: 100, right: 790, bottom: 140 };
  const clamped = positionTip(rightAnchor, size, viewport, { x: 10, y: 500 }, "below-end");
  assert.ok(clamped);
  assert.ok(clamped.left >= 8 && clamped.left + size.width <= viewport.width - 8);
  assert.ok(clamped.top >= 8 && clamped.top + size.height <= viewport.height - 8);

  // No room at all: skip instead of forcing the bubble into the screen center.
  assert.equal(positionTip(anchor, size, { width: 120, height: 80 }, null), null);
  // Missing anchor (zero rect) near the bottom does not crash.
  const bottom = positionTip(
    { left: 100, top: 560, right: 200, bottom: 600 },
    size,
    viewport,
    { x: 10, y: 10 },
    "below-start",
  );
  assert.ok(bottom);
  assert.ok(bottom.top + size.height <= viewport.height - 8);
}

/* --------------------- progress.ts: v1 -> v2, single key ----------------- */

{
  const store = new Map<string, string>();
  store.set(
    "afm.help.progress.v1",
    JSON.stringify({ seen: ["quickstart"], done: ["quickstart"] }),
  );
  let removeCalls = 0;
  const removedKeys: string[] = [];
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        removeCalls += 1;
        removedKeys.push(key);
        store.delete(key);
      },
      clear: () => {
        throw new Error("clear() must never be called");
      },
    },
  };

  const progress = await import("../src/help/progress.ts");
  // v1 document still reads and has tips defaulted to empty.
  assert.equal(progress.isSeen("quickstart"), true);
  assert.equal(progress.isDone("quickstart"), true);
  assert.equal(progress.isTipShown("tab.reorder"), false);
  assert.equal(progress.hasAnyProgress(), true);

  progress.markTipShown("tab.reorder");
  progress.markLearned("tab.reorder");
  progress.markPullExposed("tab.pin");
  progress.bumpCount("closeX");
  assert.equal(progress.bumpCount("closeX"), 2);
  assert.equal(progress.isTipShown("tab.reorder"), true);
  assert.equal(progress.isLearned("tab.reorder"), true);
  assert.equal(progress.isPullExposed("tab.pin"), true);
  assert.equal(progress.getCount("closeX"), 2);

  // Still one single key and the v1 fields were preserved.
  assert.deepEqual([...store.keys()], ["afm.help.progress.v1"]);
  const saved = JSON.parse(store.get("afm.help.progress.v1") ?? "{}");
  assert.deepEqual(saved.seen, ["quickstart"]);
  assert.deepEqual(saved.done, ["quickstart"]);
  assert.deepEqual(saved.tips.shown, ["tab.reorder"]);
  assert.deepEqual(saved.tips.learned, ["tab.reorder"]);
  assert.deepEqual(saved.tips.pullExposed, ["tab.pin"]);
  assert.equal(saved.tips.counts.closeX, 2);

  // Reset touches this one key only (single removeItem, no clear()).
  progress.resetAllProgress();
  assert.equal(removeCalls, 1);
  assert.deepEqual(removedKeys, ["afm.help.progress.v1"]);
  assert.equal(store.size, 0);
  assert.equal(progress.isSeen("quickstart"), false);
  assert.equal(progress.isTipShown("tab.reorder"), false);
  assert.equal(progress.isLearned("tab.reorder"), false);
  assert.equal(progress.getCount("closeX"), 0);
  assert.equal(progress.hasAnyProgress(), false);
}

console.log("teaching-tips checks OK (engine state machine + placement + progress v2).");
