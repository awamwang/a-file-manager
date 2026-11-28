// SPDX-License-Identifier: GPL-3.0-or-later
// Behavioral unit for per-tab scroll memory (navigator tab switch).
// Pinned by scripts/check-navigator-tab-scroll.mjs. Guards the external chain:
// switching navigator tabs keeps each tab's list scroll position (runtime,
// in-memory), in-tab navigation resets to top, refresh keeps the scroll.
import assert from "node:assert/strict";
import {
  clearTabScrollMemory,
  forgetTabScrolls,
  planTabScroll,
  saveTabScroll,
  tabScrollMemorySize,
  takeTabScroll,
} from "../src/state/navigatorTabScroll.ts";

clearTabScrollMemory();

// Store semantics: save → take returns it; unknown id → 0; forget removes.
saveTabScroll("tab-a", 812);
assert.equal(takeTabScroll("tab-a"), 812);
assert.equal(takeTabScroll("tab-b"), 0, "fresh tab has no memory → restore 0");
assert.equal(tabScrollMemorySize(), 1);
forgetTabScrolls(["tab-a", "tab-b"]);
assert.equal(takeTabScroll("tab-a"), 0, "forget must drop the memory");
assert.equal(tabScrollMemorySize(), 0);

// Plan: owner (active tab id) change → tabSwitch saving the old tab and
// restoring the new tab's remembered position.
saveTabScroll("tab-b", 321);
const switchPlan = planTabScroll({
  prevOwnerTabId: "tab-a",
  nextOwnerTabId: "tab-b",
  pathChanged: true,
});
assert.equal(switchPlan.kind, "tabSwitch");
assert.ok(switchPlan.kind === "tabSwitch");
assert.equal(switchPlan.saveTabId, "tab-a");
assert.equal(switchPlan.restoreTabId, "tab-b");
assert.equal(switchPlan.restoreScrollTop, 321, "switch must restore the remembered scroll");

// Plan: switching to a tab without memory restores 0 (top), not the old tab's depth.
const freshPlan = planTabScroll({
  prevOwnerTabId: "tab-a",
  nextOwnerTabId: "tab-c",
  pathChanged: true,
});
assert.ok(freshPlan.kind === "tabSwitch");
assert.equal(freshPlan.restoreScrollTop, 0, "fresh tab restores top");

// Plan: same tab, new path (in-tab navigation) → reset to top.
const navPlan = planTabScroll({
  prevOwnerTabId: "tab-a",
  nextOwnerTabId: "tab-a",
  pathChanged: true,
});
assert.deepEqual(navPlan, { kind: "navigation", resetScrollTop: 0 });

// Plan: same tab, same path (F5 refresh / re-list) → keep the scroll.
const refreshPlan = planTabScroll({
  prevOwnerTabId: "tab-a",
  nextOwnerTabId: "tab-a",
  pathChanged: false,
});
assert.equal(refreshPlan.kind, "none");

// Round trip A→B→A: A's position survives via the runtime memory.
clearTabScrollMemory();
saveTabScroll("tab-a", 555);
let toB = planTabScroll({ prevOwnerTabId: "tab-a", nextOwnerTabId: "tab-b", pathChanged: true });
assert.ok(toB.kind === "tabSwitch");
assert.equal(toB.restoreScrollTop, 0);
saveTabScroll("tab-b", 77);
let toA = planTabScroll({ prevOwnerTabId: "tab-b", nextOwnerTabId: "tab-a", pathChanged: true });
assert.ok(toA.kind === "tabSwitch");
assert.equal(toA.restoreScrollTop, 555, "returning to A must restore A's scroll");

// Non-finite scroll never lands in memory.
saveTabScroll("tab-x", Number.NaN);
assert.equal(takeTabScroll("tab-x"), 0);

clearTabScrollMemory();
console.log("navigator-tab-scroll OK (switch restores, navigation resets, refresh keeps).");
