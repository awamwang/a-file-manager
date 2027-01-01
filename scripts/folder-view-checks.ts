// SPDX-License-Identifier: GPL-3.0-or-later
// ADR 0033 behavioral unit: per-folder view resolution (memory > system > global) and
// coercion. Pure / headless — imported by scripts/check-folder-view.mjs. Guards the
// external chain: opening a folder must apply the winning view layer, and a partial
// source must never blank a field the lower layer set.
import assert from "node:assert/strict";
import {
  resolveFolderView,
  resolveSavedTypeFilter,
  normalizeFolderView,
  normalizeSavedTypeFilter,
  globalViewFromValues,
  folderViewReset,
  type ResolvedView,
} from "../src/state/folderViewCore.ts";
import {
  FOLDER_ICON_SIZE_CHOICES,
  folderIconSizeFromIndex,
  folderIconSizeIndex,
  nearestFolderIconSize,
} from "../src/state/folderIconSize.ts";

const global = {
  viewMode: "details",
  sortColumn: "name",
  sortDirection: "asc",
  groupBy: "none",
  groupDirection: "asc",
  showHidden: false,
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

// --- macOS .DS_Store decoder output vocabulary must survive FE coercion ---
// The Rust decoder in folder_view/system.rs emits exactly these values for the
// six captured Finder fixtures; a rename on either side breaks the system layer.
const decodedFromFixtures = [
  { viewMode: "iconsLarge", sortColumn: "name" },
  { viewMode: "list", sortColumn: "name", sortDirection: "asc" },
  { viewMode: "list", sortColumn: "modified", sortDirection: "desc" },
  { viewMode: "list", sortColumn: "size", sortDirection: "desc" },
  { viewMode: "details", sortColumn: "size", sortDirection: "desc" },
  { viewMode: "content", sortColumn: "name", sortDirection: "asc" },
];
for (const decoded of decodedFromFixtures) {
  assert.deepEqual(normalizeFolderView(decoded), decoded, "decoder vocabulary must be accepted by FE");
}

// --- global layer built from hydrated settings keys (with defaults) ---
const fromValues = globalViewFromValues({
  "core.navigatorViewMode": "list",
  "core.navigatorSortColumn": "type",
  "core.navigatorSortDirection": "desc",
  "core.navigatorGroupBy": "size",
  "core.navigatorGroupDirection": "desc",
  "core.showHidden": true,
});
assert.deepEqual(fromValues, {
  viewMode: "list",
  sortColumn: "type",
  sortDirection: "desc",
  groupBy: "size",
  groupDirection: "desc",
  showHidden: true,
});
const fromEmpty = globalViewFromValues({});
assert.deepEqual(fromEmpty, {
  viewMode: "details",
  sortColumn: "name",
  sortDirection: "asc",
  groupBy: "none",
  groupDirection: "asc",
  showHidden: false,
});

// --- reset: global defaults for mode/sort, grouping explicitly off ---
const reset = folderViewReset({
  viewMode: "tiles",
  sortColumn: "modified",
  sortDirection: "desc",
  groupBy: "type",
  groupDirection: "desc",
  showHidden: true,
});
assert.deepEqual(reset.apply, {
  viewMode: "tiles",
  sortColumn: "modified",
  sortDirection: "desc",
  groupBy: "none",
  groupDirection: "asc",
  showHidden: true,
});
// The stored entry keeps ONLY the grouping marker plus an explicitly empty
// filter, so the folder keeps following the global defaults for mode + sort.
assert.deepEqual(reset.stored, {
  groupBy: "none",
  groupDirection: "asc",
  filterCategories: [],
  filterExtensions: [],
});
assert.equal(reset.stored.viewMode, undefined);
assert.equal(reset.stored.sortColumn, undefined);
assert.equal(reset.stored.showHidden, undefined, "reset omits showHidden so the folder follows the global default");

// A reset entry resolves back to the global mode/sort with grouping off.
const afterReset = resolveFolderView({
  global: { ...global },
  memory: reset.stored,
  applyMemory: true,
  applySystem: false,
});
assert.equal(afterReset.viewMode, global.viewMode);
assert.equal(afterReset.sortColumn, global.sortColumn);
assert.equal(afterReset.sortDirection, global.sortDirection);
assert.equal(afterReset.groupBy, "none");

// --- saved type filter: "absent" and "explicitly empty" mean different things ---
// Absent = the entry does not own the filter, so the live selection is kept.
assert.equal(
  normalizeSavedTypeFilter({ viewMode: "list" }),
  null,
  "an entry without filter fields must not clear the live selection",
);
assert.equal(normalizeSavedTypeFilter(null), null);
// Explicit empty = saved with everything visible → clears the live filter.
assert.deepEqual(
  normalizeSavedTypeFilter({ filterCategories: [], filterExtensions: [] }),
  { categories: [], extensions: [] },
  "explicit empty selection is a real saved value",
);
// Unknown categories are dropped and the order is the fixed display order.
assert.deepEqual(
  normalizeFolderView({
    filterCategories: ["video", "bogus", "image", "image"],
    filterExtensions: ["MP4", ".mp4", "png", ""],
    viewMode: "tiles",
  }),
  {
    viewMode: "tiles",
    filterCategories: ["image", "video"],
    filterExtensions: ["mp4", "png"],
  },
);
assert.deepEqual(normalizeFolderView({ filterCategories: "image" }), {}, "non-array filter is dropped");

// --- filter resolution: the memory layer wins, feature toggles gate it ---
assert.deepEqual(
  resolveSavedTypeFilter({
    memory: { filterCategories: ["image"] },
    system: { filterCategories: ["video"] },
    applyMemory: true,
    applySystem: true,
  }),
  { categories: ["image"], extensions: [] },
  "memory filter wins over the system layer",
);
assert.deepEqual(
  resolveSavedTypeFilter({
    memory: { filterCategories: ["image"] },
    system: { filterCategories: ["video"] },
    applyMemory: false,
    applySystem: true,
  }),
  { categories: ["video"], extensions: [] },
  "feature 1 off → the system layer's filter applies",
);
assert.equal(
  resolveSavedTypeFilter({
    memory: { filterCategories: ["image"] },
    applyMemory: false,
    applySystem: false,
  }),
  null,
  "both toggles off → nothing touches the live filter",
);
// An entry that saved a filter wins even when it saved an empty one.
assert.deepEqual(
  resolveSavedTypeFilter({
    memory: { filterCategories: [], filterExtensions: [] },
    applyMemory: true,
    applySystem: false,
  }),
  { categories: [], extensions: [] },
);

// --- reset also clears the saved filter ---
assert.deepEqual(reset.stored.filterCategories, []);
assert.deepEqual(reset.stored.filterExtensions, []);

// --- show-hidden: boolean-only coercion + layer precedence ---
assert.equal(normalizeFolderView({ showHidden: true }).showHidden, true);
assert.equal(normalizeFolderView({ showHidden: false }).showHidden, false);
assert.equal(normalizeFolderView({ showHidden: "true" }).showHidden, undefined, "non-boolean is dropped");
assert.equal(normalizeFolderView({ showHidden: 1 }).showHidden, undefined, "number is dropped");
const showHiddenMemory = resolveFolderView({
  global: { ...global },
  memory: { showHidden: true },
  applyMemory: true,
  applySystem: true,
});
assert.equal(showHiddenMemory.showHidden, true, "memory saved showHidden wins over global");
const showHiddenFallback = resolveFolderView({
  global: { ...global, showHidden: true },
  memory: { viewMode: "list" },
  applyMemory: true,
  applySystem: true,
});
assert.equal(showHiddenFallback.showHidden, true, "entry without showHidden inherits global");
const showHiddenResetFallback = resolveFolderView({
  global: { ...global, showHidden: true },
  memory: reset.stored,
  applyMemory: true,
  applySystem: false,
});
assert.equal(showHiddenResetFallback.showHidden, true, "reset entry falls back to global showHidden");

// --- icon size + column layout: normalization ---
assert.equal(normalizeFolderView({ iconSize: 96 }).iconSize, 96);
assert.equal(normalizeFolderView({ iconSize: 4 }).iconSize, undefined, "below the floor");
assert.equal(normalizeFolderView({ iconSize: 4096 }).iconSize, undefined, "above the ceiling");
assert.equal(normalizeFolderView({ iconSize: 96.4 }).iconSize, 96, "rounded");
assert.equal(normalizeFolderView({ iconSize: "96" }).iconSize, undefined, "not a number");
// Columns are normalized to AFM's canonical order and deduped.
assert.deepEqual(normalizeFolderView({ columns: ["size", "name", "size"] }).columns, [
  "name",
  "size",
]);
assert.equal(
  normalizeFolderView({ columns: ["size"] }).columns,
  undefined,
  "a column set without the name column is dropped",
);
assert.deepEqual(normalizeFolderView({ columns: ["name", "bogus"] }).columns, ["name"]);
assert.deepEqual(normalizeFolderView({ columnWidths: { name: 200, bogus: 10 } }).columnWidths, {
  name: 200,
});
assert.equal(normalizeFolderView({ columnWidths: { name: 1 } }).columnWidths, undefined, "too narrow");

// --- the refinements follow the layer rule: memory shadows the system layer ---
const withExtras = resolveFolderView({
  global: { ...global },
  memory: { iconSize: 48 },
  system: { iconSize: 96, columns: ["name", "size"] },
  applyMemory: true,
  applySystem: true,
});
assert.equal(withExtras.iconSize, 48, "memory wins");
assert.equal(withExtras.columns, undefined, "the system layer stays shadowed");

const systemExtras = resolveFolderView({
  global: { ...global },
  system: { iconSize: 96, columns: ["name", "size"], columnWidths: { name: 300 } },
  applyMemory: false,
  applySystem: true,
});
assert.equal(systemExtras.iconSize, 96);
assert.deepEqual(systemExtras.columns, ["name", "size"]);
assert.deepEqual(systemExtras.columnWidths, { name: 300 });

// --- icon size slider steps ---
assert.deepEqual([...FOLDER_ICON_SIZE_CHOICES], [16, 24, 32, 48, 64, 96, 128, 256]);
assert.equal(nearestFolderIconSize(16), 16);
assert.equal(nearestFolderIconSize(40), 32, "tie keeps the smaller step");
assert.equal(nearestFolderIconSize(100), 96);
assert.equal(nearestFolderIconSize(Number.NaN), 16);
assert.equal(folderIconSizeIndex(48), 3);
assert.equal(folderIconSizeIndex(100), 5, "off-ladder sizes snap for the slider");
assert.equal(folderIconSizeFromIndex(0), 16);
assert.equal(folderIconSizeFromIndex(7), 256);
assert.equal(folderIconSizeFromIndex(-2), 16);
assert.equal(folderIconSizeFromIndex(99), 256);

console.log(
  "folder-view resolution OK (memory>system>global; partial merge; coercion; defaults; grouping; reset; icon size + columns).",
);
