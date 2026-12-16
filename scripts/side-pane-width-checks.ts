// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  DEFAULT_DETAILS_PANE_WIDTH,
  DEFAULT_PREVIEW_PANE_WIDTH,
  PREVIEW_PANE_MAX_SHARE,
  SIDE_PANE_MAX_WIDTH,
  SIDE_PANE_MIN_WIDTH,
  SIDE_PANE_MIN_WORKSPACE,
  clampPreviewPaneWidth,
  clampSidePaneWidth,
  previewPaneMaxWidth,
} from "../src/state/sidePaneWidth.ts";
import { DUAL_PANE_MIN_PANE_PX } from "../src/state/dualPane/layout.ts";

assert.equal(SIDE_PANE_MIN_WIDTH, 240);
assert.equal(SIDE_PANE_MIN_WIDTH, DUAL_PANE_MIN_PANE_PX, "align with AIA-252 dual-pane floor");
assert.equal(SIDE_PANE_MAX_WIDTH, 560);
assert.equal(DEFAULT_PREVIEW_PANE_WIDTH, 352);
assert.equal(DEFAULT_DETAILS_PANE_WIDTH, 320);

assert.equal(
  clampSidePaneWidth(DEFAULT_PREVIEW_PANE_WIDTH, DEFAULT_PREVIEW_PANE_WIDTH),
  DEFAULT_PREVIEW_PANE_WIDTH,
);
assert.equal(clampSidePaneWidth(100, DEFAULT_PREVIEW_PANE_WIDTH), SIDE_PANE_MIN_WIDTH);
assert.equal(clampSidePaneWidth(900, DEFAULT_DETAILS_PANE_WIDTH), SIDE_PANE_MAX_WIDTH);
assert.equal(clampSidePaneWidth(Number.NaN, DEFAULT_PREVIEW_PANE_WIDTH), DEFAULT_PREVIEW_PANE_WIDTH);
assert.equal(clampSidePaneWidth(321.6, DEFAULT_DETAILS_PANE_WIDTH), 322);

// Preview pane share cap: draggable up to half the browse area (the window
// minus the left sidenav); the fixed 560 cap remains the no-measure fallback
// and the details/properties panes keep it as their hard cap.
assert.equal(PREVIEW_PANE_MAX_SHARE, 0.5);
assert.equal(previewPaneMaxWidth(), SIDE_PANE_MAX_WIDTH, "unknown browse width → fixed fallback cap");
assert.equal(previewPaneMaxWidth(1600), 800, "half the browse area");
assert.equal(previewPaneMaxWidth(481), 241);
assert.equal(previewPaneMaxWidth(400), SIDE_PANE_MIN_WIDTH, "share floor is the pane minimum");
assert.equal(previewPaneMaxWidth(Number.NaN), SIDE_PANE_MAX_WIDTH);
assert.equal(clampPreviewPaneWidth(900, 1600), 800, "preview passes the 560 cap up to half");
assert.equal(clampPreviewPaneWidth(900, 1000), 500);
assert.equal(clampPreviewPaneWidth(200, 1600), SIDE_PANE_MIN_WIDTH);
assert.equal(clampPreviewPaneWidth(Number.NaN, 1600), DEFAULT_PREVIEW_PANE_WIDTH);
assert.equal(clampPreviewPaneWidth(900), SIDE_PANE_MAX_WIDTH, "unknown browse width → fixed cap");
assert.equal(clampPreviewPaneWidth(321.6, 1600), 322);

// Narrow viewport: workspace reserve can sit below the pane floor → floor wins.
assert.equal(
  clampSidePaneWidth(560, DEFAULT_PREVIEW_PANE_WIDTH, 500),
  SIDE_PANE_MIN_WIDTH,
);
assert.ok(500 - SIDE_PANE_MIN_WORKSPACE < SIDE_PANE_MIN_WIDTH);
// Wider viewport still honors workspace reserve.
assert.equal(
  clampSidePaneWidth(560, DEFAULT_PREVIEW_PANE_WIDTH, 900),
  SIDE_PANE_MAX_WIDTH,
);
assert.equal(
  clampSidePaneWidth(560, DEFAULT_PREVIEW_PANE_WIDTH, 700),
  700 - SIDE_PANE_MIN_WORKSPACE,
);
assert.equal(clampSidePaneWidth(100, DEFAULT_PREVIEW_PANE_WIDTH, 500), SIDE_PANE_MIN_WIDTH);

console.log("side-pane-width checks OK.");
