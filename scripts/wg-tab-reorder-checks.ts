// SPDX-License-Identifier: GPL-3.0-or-later
// Behavioral unit for Work Groups "currently open tabs" drag ordering and
// drag-to-member eligibility (src/state/workGroupTabOrder.ts).
// Pinned by scripts/check-wg-tab-reorder.mjs.
import assert from "node:assert/strict";
import {
  canDropTabToMembers,
  groupIndexForTabId,
  isDirectoryTab,
  reorderTabGroupIndices,
} from "../src/state/workGroupTabOrder.ts";

const groups = [
  [{ id: "pinned", path: "C:/pinned", type: "directory" }],
  [{ id: "t-a", path: "C:/a", type: "directory" }],
  [{ id: "t-b", path: "C:/b", type: "guide" }],
  [
    { id: "t-c", path: "C:/c", type: "directory" },
    { id: "t-c2", path: "C:/c2", type: "directory" },
  ],
];

// tab id -> containing page-group index (multiple panes in a group share one index).
assert.equal(groupIndexForTabId(groups, "t-a"), 1);
assert.equal(groupIndexForTabId(groups, "t-c2"), 3);
assert.equal(groupIndexForTabId(groups, "missing"), -1);
assert.equal(groupIndexForTabId(groups, ""), -1);

// Dragging a tab onto another tab maps to Navigator page-group reorder indices.
assert.deepEqual(reorderTabGroupIndices(groups, "t-a", "t-c"), { from: 1, to: 3 });
// Same group (even different pane) or self drop is a no-op.
assert.equal(reorderTabGroupIndices(groups, "t-a", "t-a"), null);
assert.equal(reorderTabGroupIndices(groups, "t-c", "t-c2"), null);
assert.equal(reorderTabGroupIndices(groups, "t-a", "ghost"), null);
assert.equal(reorderTabGroupIndices(groups, "ghost", "t-a"), null);

// Only plain folder tabs can become hard members.
assert.equal(isDirectoryTab({ type: "directory" }), true);
assert.equal(isDirectoryTab({}), true);
assert.equal(isDirectoryTab({ type: "guide" }), false);
assert.equal(isDirectoryTab({ type: "recycle" }), false);
assert.equal(isDirectoryTab({ type: "provider" }), false);
assert.equal(isDirectoryTab(null), false);

const memberSet = new Set(["c:/already"]);
const isMember = (path: string) => memberSet.has(path.toLowerCase());

// Folder tab not yet a member -> droppable onto the members area.
assert.equal(
  canDropTabToMembers({ id: "t-a", path: "C:/a", type: "directory" }, isMember),
  true,
);
// Already a member -> not droppable (same as the disabled ↑ button).
assert.equal(
  canDropTabToMembers({ id: "t-x", path: "C:/ALREADY", type: "directory" }, isMember),
  false,
);
// Non-folder tabs / missing path / missing tab -> not droppable.
assert.equal(
  canDropTabToMembers({ id: "t-b", path: "C:/b", type: "guide" }, isMember),
  false,
);
assert.equal(
  canDropTabToMembers({ id: "t-e", path: "   ", type: "directory" }, isMember),
  false,
);
assert.equal(canDropTabToMembers(null, isMember), false);

console.log("workGroupTabOrder OK (ids -> group indices; member-drop eligibility).");
