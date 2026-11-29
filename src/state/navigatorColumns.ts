// SPDX-License-Identifier: GPL-3.0-or-later
/** Resizable Details columns for Navigator + the per-folder column layout. */

import { ref } from "vue";

export type DetailsColumnId = "name" | "type" | "size" | "modified";

export type DetailsColumnWidths = Record<DetailsColumnId, number>;

/** The columns AFM lays out, in display order (also the OS-free canonical order). */
export const DETAILS_COLUMN_ORDER: readonly DetailsColumnId[] = [
  "name",
  "type",
  "size",
  "modified",
];

export const DEFAULT_DETAILS_COLUMN_WIDTHS: DetailsColumnWidths = {
  name: 280,
  type: 120,
  size: 88,
  modified: 152,
};

export const MIN_DETAILS_COLUMN_WIDTH = 56;

/**
 * Per-folder visible columns (ADR 0033). `null` = the default set; the list
 * always contains "name" (the file itself must stay visible).
 */
export const visibleDetailsColumns = ref<DetailsColumnId[] | null>(null);

/** Per-folder column widths (ADR 0033). `null` = the default widths. */
export const detailsColumnWidthOverrides = ref<DetailsColumnWidths | null>(null);

/** Normalize an incoming column list: known ids only, deduped, name required. */
export function normalizeDetailsColumns(
  columns: readonly string[] | null | undefined,
): DetailsColumnId[] | null {
  if (!columns || !columns.length) return null;
  const picked = new Set(columns);
  const ordered = DETAILS_COLUMN_ORDER.filter((id) => picked.has(id));
  if (!ordered.length || !ordered.includes("name")) return null;
  return ordered;
}

/** Is a Details column shown in the current layout? */
export function detailsColumnVisible(
  id: DetailsColumnId,
  visible: readonly DetailsColumnId[] | null = visibleDetailsColumns.value,
): boolean {
  if (!visible) return true;
  return visible.includes(id);
}

/**
 * Grid column index (1-based) of a Details column.
 *
 * Track 1 is the icon gutter, track 2 the name column; the optional columns
 * follow in display order, so hiding one shifts the rest.
 */
export function detailsColumnGridIndex(
  id: DetailsColumnId,
  visible: readonly DetailsColumnId[] | null = visibleDetailsColumns.value,
): number {
  const order = visible ?? DETAILS_COLUMN_ORDER;
  const index = order.indexOf(id);
  return index < 0 ? 0 : index + 2;
}

/** Apply a per-folder column layout (null = fall back to the defaults). */
export function applyDetailsColumns(
  visible: readonly string[] | null | undefined,
  widths: Record<string, number> | null | undefined,
): void {
  const columns = normalizeDetailsColumns(visible);
  visibleDetailsColumns.value = columns;
  if (!widths || !Object.keys(widths).length) {
    detailsColumnWidthOverrides.value = null;
    return;
  }
  const next = { ...DEFAULT_DETAILS_COLUMN_WIDTHS };
  for (const id of DETAILS_COLUMN_ORDER) {
    const value = widths[id];
    if (typeof value === "number" && Number.isFinite(value)) {
      next[id] = clampColumnWidth(value);
    }
  }
  detailsColumnWidthOverrides.value = next;
}

/** Drop the per-folder column layout (back to the defaults). */
export function clearDetailsColumns(): void {
  visibleDetailsColumns.value = null;
  detailsColumnWidthOverrides.value = null;
}

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return MIN_DETAILS_COLUMN_WIDTH;
  return Math.max(MIN_DETAILS_COLUMN_WIDTH, Math.round(width));
}

export function resizeColumnWidth(
  widths: DetailsColumnWidths,
  column: DetailsColumnId,
  deltaPx: number,
): DetailsColumnWidths {
  return {
    ...widths,
    [column]: clampColumnWidth(widths[column] + deltaPx),
  };
}

export function detailsGridTemplate(
  widths: DetailsColumnWidths,
  visible: readonly DetailsColumnId[] | null = visibleDetailsColumns.value,
): string {
  // icon gutter + the visible columns, in display order
  const order = visible ?? DETAILS_COLUMN_ORDER;
  const tracks = order.map((id) => `${widths[id] ?? DEFAULT_DETAILS_COLUMN_WIDTHS[id]}px`);
  return ["2rem", ...tracks].join(" ");
}
