// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * AIA-256: resizable Details / Preview side panes (persisted, like sidenav).
 * Min floor aligns with dual-pane 15rem spirit (AIA-252 / DUAL_PANE_MIN_PANE_PX).
 */

import { ref } from "vue";

/** ≈15rem @ 16px — same floor spirit as dual-pane panes. */
export const SIDE_PANE_MIN_WIDTH = 240;
export const SIDE_PANE_MAX_WIDTH = 560;
/** Leave at least this much for the browse list while dragging. */
export const SIDE_PANE_MIN_WORKSPACE = 280;
/**
 * Preview pane share cap: draggable up to half the browse area (the window
 * minus the left sidenav), Windows-Explorer style. When the browse width is
 * unknown the fixed SIDE_PANE_MAX_WIDTH stays the fallback cap.
 */
export const PREVIEW_PANE_MAX_SHARE = 0.5;

/** Matches prior CSS `width: min(22rem, …)` default. */
export const DEFAULT_PREVIEW_PANE_WIDTH = 352;
/** Matches prior CSS `width: min(20rem, …)` default. */
export const DEFAULT_DETAILS_PANE_WIDTH = 320;
/** ADR 0033: prior properties drawer `width: min(24rem, …)` default. */
export const DEFAULT_PROPERTIES_PANE_WIDTH = 384;

const PREVIEW_STORAGE_KEY = "afm.previewPaneWidth";
const DETAILS_STORAGE_KEY = "afm.detailsPaneWidth";
const PROPERTIES_STORAGE_KEY = "afm.propertiesPaneWidth";

export const previewPaneWidth = ref(DEFAULT_PREVIEW_PANE_WIDTH);
export const detailsPaneWidth = ref(DEFAULT_DETAILS_PANE_WIDTH);
/** ADR 0033: properties panel is left-drag resizable (right edge pinned). */
export const propertiesPaneWidth = ref(DEFAULT_PROPERTIES_PANE_WIDTH);

export function clampSidePaneWidth(
  width: number,
  defaultWidth: number,
  viewportWidth?: number,
): number {
  if (!Number.isFinite(width)) return defaultWidth;
  let max = SIDE_PANE_MAX_WIDTH;
  if (viewportWidth != null && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    max = Math.min(
      max,
      Math.max(SIDE_PANE_MIN_WIDTH, viewportWidth - SIDE_PANE_MIN_WORKSPACE),
    );
  }
  return Math.min(max, Math.max(SIDE_PANE_MIN_WIDTH, Math.round(width)));
}

/** Preview pane cap: half the browse area, floored at the pane minimum. */
export function previewPaneMaxWidth(browseWidth?: number): number {
  if (
    browseWidth == null ||
    !Number.isFinite(browseWidth) ||
    browseWidth <= 0
  ) {
    return SIDE_PANE_MAX_WIDTH;
  }
  return Math.max(
    SIDE_PANE_MIN_WIDTH,
    Math.round(browseWidth * PREVIEW_PANE_MAX_SHARE),
  );
}

/** Clamp for the preview pane: pane floor + half-browse-area share cap. */
export function clampPreviewPaneWidth(width: number, browseWidth?: number): number {
  if (!Number.isFinite(width)) return DEFAULT_PREVIEW_PANE_WIDTH;
  return Math.min(
    previewPaneMaxWidth(browseWidth),
    Math.max(SIDE_PANE_MIN_WIDTH, Math.round(width)),
  );
}

function readStored(key: string, defaultWidth: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return defaultWidth;
    return clampSidePaneWidth(Number(raw), defaultWidth);
  } catch {
    return defaultWidth;
  }
}

function writeStored(key: string, width: number, defaultWidth: number): void {
  const next = clampSidePaneWidth(width, defaultWidth);
  try {
    if (next === defaultWidth) localStorage.removeItem(key);
    else localStorage.setItem(key, String(next));
  } catch {
    /* quota / private mode */
  }
}

export function loadPreviewPaneWidth(browseWidth?: number): number {
  let next = DEFAULT_PREVIEW_PANE_WIDTH;
  try {
    const raw = localStorage.getItem(PREVIEW_STORAGE_KEY);
    if (raw != null) next = clampPreviewPaneWidth(Number(raw), browseWidth);
  } catch {
    /* keep default */
  }
  previewPaneWidth.value = next;
  return next;
}

export function loadDetailsPaneWidth(): number {
  const next = readStored(DETAILS_STORAGE_KEY, DEFAULT_DETAILS_PANE_WIDTH);
  detailsPaneWidth.value = next;
  return next;
}

/** Live width while dragging; does not touch storage. */
export function applyPreviewPaneWidth(width: number, browseWidth?: number): number {
  const next = clampPreviewPaneWidth(width, browseWidth);
  previewPaneWidth.value = next;
  return next;
}

export function applyDetailsPaneWidth(width: number, viewportWidth?: number): number {
  const next = clampSidePaneWidth(width, DEFAULT_DETAILS_PANE_WIDTH, viewportWidth);
  detailsPaneWidth.value = next;
  return next;
}

/** Clamp, apply, and persist (drag end / keyboard). */
export function setPreviewPaneWidth(width: number, browseWidth?: number): number {
  const next = applyPreviewPaneWidth(width, browseWidth);
  try {
    if (next === DEFAULT_PREVIEW_PANE_WIDTH) localStorage.removeItem(PREVIEW_STORAGE_KEY);
    else localStorage.setItem(PREVIEW_STORAGE_KEY, String(next));
  } catch {
    /* quota / private mode */
  }
  return next;
}

export function setDetailsPaneWidth(width: number, viewportWidth?: number): number {
  const next = applyDetailsPaneWidth(width, viewportWidth);
  writeStored(DETAILS_STORAGE_KEY, next, DEFAULT_DETAILS_PANE_WIDTH);
  return next;
}

export function loadPropertiesPaneWidth(): number {
  const next = readStored(PROPERTIES_STORAGE_KEY, DEFAULT_PROPERTIES_PANE_WIDTH);
  propertiesPaneWidth.value = next;
  return next;
}

export function applyPropertiesPaneWidth(width: number, viewportWidth?: number): number {
  const next = clampSidePaneWidth(width, DEFAULT_PROPERTIES_PANE_WIDTH, viewportWidth);
  propertiesPaneWidth.value = next;
  return next;
}

export function setPropertiesPaneWidth(width: number, viewportWidth?: number): number {
  const next = applyPropertiesPaneWidth(width, viewportWidth);
  writeStored(PROPERTIES_STORAGE_KEY, next, DEFAULT_PROPERTIES_PANE_WIDTH);
  return next;
}
