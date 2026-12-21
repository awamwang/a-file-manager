// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { createNavigationSequence, selectionInPane } from "../src/state/dualPane/session.ts";
import { enterActivatePath } from "../src/state/navigatorKeyboardNav.ts";
import {
  DEFAULT_WINDOW_MIN_WIDTH_PX,
  DUAL_PANE_GAP_PX,
  DUAL_PANE_MIN_PANE_PX,
  DUAL_PANE_WINDOW_MIN_WIDTH_PX,
  dualPaneFitsInnerWidth,
  windowMinWidthForDualPane,
} from "../src/state/dualPane/layout.ts";

assert.equal(DEFAULT_WINDOW_MIN_WIDTH_PX, 330);
assert.equal(DUAL_PANE_MIN_PANE_PX, 240);
assert.equal(DUAL_PANE_GAP_PX, 8);
assert.equal(
  DUAL_PANE_WINDOW_MIN_WIDTH_PX,
  DUAL_PANE_MIN_PANE_PX * 2 + DUAL_PANE_GAP_PX + 232,
);
assert.equal(windowMinWidthForDualPane(false), DEFAULT_WINDOW_MIN_WIDTH_PX);
assert.equal(windowMinWidthForDualPane(true), DUAL_PANE_WINDOW_MIN_WIDTH_PX);
assert.equal(dualPaneFitsInnerWidth(DUAL_PANE_WINDOW_MIN_WIDTH_PX - 1), false);
assert.equal(dualPaneFitsInnerWidth(DUAL_PANE_WINDOW_MIN_WIDTH_PX), true);
assert.equal(dualPaneFitsInnerWidth(Number.NaN), false);

const right = ["D:\\other\\a", "D:\\other\\b"];
const selected = selectionInPane(right, ["C:\\old", right[1]!, right[0]!]);
assert.deepEqual(selected, [right[1], right[0]]);
assert.equal(enterActivatePath(right, selected, null), right[0]);
assert.deepEqual(selectionInPane(right, ["C:\\old"]), []);
assert.deepEqual(selectionInPane([], right), []);
const begin = createNavigationSequence();
const first = begin();
const second = begin();
assert.equal(first(), false);
assert.equal(second(), true);
const blocked = begin();
assert.equal(first(), false);
assert.equal(second(), false);
assert.equal(blocked(), true);

console.log("dual-pane runtime checks OK (AIA-252).");
