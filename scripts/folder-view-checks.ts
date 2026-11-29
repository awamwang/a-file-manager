// SPDX-License-Identifier: GPL-3.0-or-later
// ADR 0033 behavioral unit: per-folder view resolution (memory > system > global) and
// coercion. Pure / headless — imported by scripts/check-folder-view.mjs. Guards the
// external chain: opening a folder must apply the winning view layer, and a partial
// source must never blank a field the lower layer set.
import assert from "node:assert/strict";
import {
  resolveFolderView,
  normalizeFolderView,
  globalViewFromValues,
  type ResolvedView,
} from "../src/state/folderViewCore.ts";

const global = {
  viewMode: "details",
  sortColumn: "name",
  sortDirection: "asc",
  groupBy: "none",
  groupDirection: "asc",
} as const;

// --- precedence: memory wins over system wins over global (both toggles on) ---
const mem = { viewMode: "iconsLarge", sortColumn: "modified", sortDirection: "desc" };
const sys = { viewMode: "list" };
const r = resolveFolderView({
  global: { ...global },
  memory: mem,
  system: sys,
  applyMemory: true,
  applySystem: true,
});
assert.equal(r.source, "memory");
assert.equal(r.viewMode, "iconsLarge");
assert.equal(r.sortColumn, "modified");

// --- feature 1 off: falls to system layer ---
const noMem = resolveFolderView({
  global: { ...global },
  memory: mem,
  system: { ...sys, sortColumn: "size" },
  applyMemory: false,
  applySystem: true,
});
assert.equal(noMem.source, "system");
assert.equal(noMem.viewMode, "list");
assert.equal(noMem.sortColumn, "size");

// --- feature 2 off: system layer ignored, memory still wins ---
const noSys = resolveFolderView({
  global: { ...global },
  memory: { viewMode: "tiles" },
  system: sys,
  applyMemory: true,
  applySystem: false,
});
assert.equal(noSys.source, "memory");
assert.equal(noSys.viewMode, "tiles");

// --- both off (or nothing recorded): global default passes through untouched ---
const bothOff = resolveFolderView({
  global: { ...global },
  memory: mem,
  system: sys,
  applyMemory: false,
  applySystem: false,
});
assert.deepEqual<ResolvedView>(bothOff, { ...global, source: "default" });

// --- partial upper layer merges over the lower (feature 2 day-1 = mode only) ---
const partialSystem = resolveFolderView({
  global: { ...global },
  system: { viewMode: "content" },
  applySystem: true,
  applyMemory: false,
});
assert.equal(partialSystem.viewMode, "content", "system mode applies");
assert.equal(partialSystem.sortColumn, "name", "unspecified sort falls back to global");
assert.equal(partialSystem.sortDirection, "asc");

// --- coercion drops unknown / malformed fields ---
assert.deepEqual(normalizeFolderView({ viewMode: "banana", sortColumn: "size" }), {
  sortColumn: "size",
});
assert.deepEqual(normalizeFolderView(null), {});
assert.equal(normalizeFolderView({ sortDirection: "sideways" }).sortDirection, undefined);
assert.deepEqual(normalizeFolderView({ viewMode: "iconsMedium", sortDirection: "desc" }), {
  viewMode: "iconsMedium",
  sortDirection: "desc",
});

// --- grouping: "none" is a real saved value, bad fields are dropped ---
assert.deepEqual(normalizeFolderView({ groupBy: "none" }), { groupBy: "none" });
assert.deepEqual(normalizeFolderView({ groupBy: "banana" }), {});
assert.deepEqual(normalizeFolderView({ groupDirection: "sideways" }), {});
assert.deepEqual(normalizeFolderView({ groupBy: "size", groupDirection: "desc" }), {
  groupBy: "size",
  groupDirection: "desc",
});

// --- grouping participates in the precedence chain (memory wins) ---
const grouped = resolveFolderView({
  global: { ...global },
  memory: { groupBy: "type", groupDirection: "desc" },
  system: { groupBy: "modified" },
  applyMemory: true,
  applySystem: true,
});
assert.equal(grouped.source, "memory");
assert.equal(grouped.groupBy, "type");
assert.equal(grouped.groupDirection, "desc");

// --- a partial upper layer never blanks the lower layer's grouping ---
const partialGroup = resolveFolderView({
  global: { ...global },
  system: { viewMode: "content" },
  applySystem: true,
  applyMemory: false,
});
assert.equal(partialGroup.groupBy, "none", "unspecified group falls back to global");
assert.equal(partialGroup.groupDirection, "asc");

// --- global layer built from hydrated settings keys (with defaults) ---
const fromValues = globalViewFromValues({
  "core.navigatorViewMode": "list",
  "core.navigatorSortColumn": "type",
  "core.navigatorSortDirection": "desc",
  "core.navigatorGroupBy": "size",
  "core.navigatorGroupDirection": "desc",
});
assert.deepEqual(fromValues, {
  viewMode: "list",
  sortColumn: "type",
  sortDirection: "desc",
  groupBy: "size",
  groupDirection: "desc",
});
const fromEmpty = globalViewFromValues({});
assert.deepEqual(fromEmpty, {
  viewMode: "details",
  sortColumn: "name",
  sortDirection: "asc",
  groupBy: "none",
  groupDirection: "asc",
});

console.log(
  "folder-view resolution OK (memory>system>global; partial merge; coercion; defaults; grouping).",
);
