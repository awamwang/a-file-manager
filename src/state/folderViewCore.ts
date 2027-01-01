// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0033 feature 1/2 — pure, dependency-free view resolution.
 *
 * No Vue / Tauri imports so the headless gate (scripts/folder-view-checks.ts) can
 * execute the resolution contract offline. The reactive wrappers + invoke calls live
 * in `folderViewMemory.ts`.
 *
 * Resolution order (ADR 0033 D2): memory > system > global. Each layer is a whole
 * FolderView; a partial layer merges over the winning lower layer so a source that
 * only supplies view mode (e.g. feature 2 day-1) never blanks the sort.
 */

import { readShowHidden } from "./showHidden/flag.ts";

export type FolderViewMode =
  | "iconsExtraLarge"
  | "iconsLarge"
  | "iconsMedium"
  | "iconsSmall"
  | "list"
  | "details"
  | "tiles"
  | "content";

export type FolderSortColumn = "name" | "size" | "modified" | "type";
export type FolderSortDirection = "asc" | "desc";
export type FolderGroupField = "none" | "name" | "size" | "modified" | "type";
export type FolderGroupDirection = "asc" | "desc";
/** Details column ids (the set the navigator can render). */
export type FolderColumnId = "name" | "type" | "size" | "modified";

/** What AFM persists per folder (feature 1) and what feature 2 can yield. */
export interface FolderView {
  viewMode?: FolderViewMode;
  sortColumn?: FolderSortColumn;
  sortDirection?: FolderSortDirection;
  /** "none" is a real, saved value (explicitly un-group this folder). */
  groupBy?: FolderGroupField;
  groupDirection?: FolderGroupDirection;
  /**
   * Saved type-filter selection (major categories). An EMPTY array is a real
   * saved value ("this folder shows everything") — the field being ABSENT is what
   * means "this entry predates the filter / does not own it", so applying such an
   * entry leaves the live selection alone instead of silently unfiltering.
   */
  filterCategories?: string[];
  /** Saved specific-extension refinements (lowercase, no leading dot). */
  filterExtensions?: string[];
  /**
   * Icon edge length in pixels. Undefined = follow the view mode's own size.
   * The OS view layer reports the Explorer preset (16/32/48/96/256).
   */
  iconSize?: number;
  /**
   * Visible Details columns. Undefined = the default column set; the list is
   * normalized to AFM's canonical order (name/type/size/modified) because the
   * listing grid is laid out in that order — the OS column ORDER is not
   * mirrored, only the visible SET.
   */
  columns?: FolderColumnId[];
  /** Per-column width in pixels, keyed by column id. */
  columnWidths?: Record<string, number>;
  /**
   * Whether hidden items are listed in this folder. Undefined = the entry does
   * not own the flag (falls back to the global `core.showHidden` default).
   */
  showHidden?: boolean;
}

/**
 * The scalar view fields (the layers) — everything that always resolves to a
 * concrete value. The type filter is deliberately NOT part of it: "no saved
 * filter" must stay distinguishable from "saved: no filter" (see FolderView).
 */
export type ScalarFolderView = Required<
  Pick<
    FolderView,
    "viewMode" | "sortColumn" | "sortDirection" | "groupBy" | "groupDirection" | "showHidden"
  >
>;

/** A resolved type-filter selection (mirrors the navigator's live refs). */
export interface SavedTypeFilter {
  categories: string[];
  extensions: string[];
}

export type ViewSource = "default" | "system" | "memory";

/**
 * Optional per-folder refinements that are NOT part of the always-resolved
 * scalar view: an absent field means "this layer says nothing about it".
 */
export interface FolderViewExtras {
  iconSize?: number;
  columns?: FolderColumnId[];
  columnWidths?: Record<string, number>;
}

export interface ResolvedView extends ScalarFolderView, FolderViewExtras {
  source: ViewSource;
}

export interface ResolveInput {
  /** Global default from settings.json (always complete for the v1 fields). */
  global: ScalarFolderView;
  system?: FolderView | null;
  memory?: FolderView | null;
  /** feature 1 toggle: power.perPathOverridesEnabled. */
  applyMemory: boolean;
  /** feature 2 toggle: power.navigatorLoadSystemView. */
  applySystem: boolean;
}

/**
 * Major categories a saved filter may name, in display order. Mirrors
 * `TYPE_FILTER_CATEGORY_ORDER` in `navigatorTypeFilter.ts` (which pulls in Vue and
 * therefore cannot be imported here) — the folder-view gate asserts both agree.
 */
export const SAVED_TYPE_FILTER_CATEGORIES: readonly string[] = [
  "folder",
  "image",
  "video",
  "audio",
  "document",
  "archive",
  "code",
  "other",
];

const VALID_MODES: readonly string[] = [
  "iconsExtraLarge",
  "iconsLarge",
  "iconsMedium",
  "iconsSmall",
  "list",
  "details",
  "tiles",
  "content",
];
const VALID_COLUMNS: readonly string[] = ["name", "size", "modified", "type"];
/** Details columns AFM can show, in the order the listing grid lays them out. */
export const FOLDER_COLUMN_ORDER: readonly FolderColumnId[] = [
  "name",
  "type",
  "size",
  "modified",
];
const VALID_FOLDER_COLUMNS: readonly string[] = FOLDER_COLUMN_ORDER;
const VALID_GROUP_FIELDS: readonly string[] = [
  "none",
  "name",
  "size",
  "modified",
  "type",
];
/** Icon sizes the OS may report (Explorer presets) and AFM may store. */
export const MIN_FOLDER_ICON_SIZE = 16;
export const MAX_FOLDER_ICON_SIZE = 512;

/** Trim, lowercase, strip a leading dot, drop empties and duplicates. */
function normalizeExtensionList(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw) {
    const ext = token.trim().toLowerCase().replace(/^\.+/, "");
    if (!ext || seen.has(ext)) continue;
    seen.add(ext);
    out.push(ext);
  }
  return out;
}

/** Keep only string members of a persisted array (anything else is dropped). */
function stringMembers(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.filter((item): item is string => typeof item === "string");
}

/**
 * Coerce a persisted filter selection.
 *
 * `null` means the entry carries no filter at all (absent fields) — the caller
 * must then leave the live selection alone. An empty category list is a real
 * value: "saved with everything visible", which clears the live filter.
 */
export function normalizeSavedTypeFilter(
  view: FolderView | null | undefined,
): SavedTypeFilter | null {
  if (!view) return null;
  const rawCategories = stringMembers(view.filterCategories);
  const rawExtensions = stringMembers(view.filterExtensions);
  if (!rawCategories && !rawExtensions) return null;
  const picked = new Set(rawCategories ?? []);
  return {
    categories: SAVED_TYPE_FILTER_CATEGORIES.filter((key) => picked.has(key)),
    extensions: normalizeExtensionList(rawExtensions ?? []),
  };
}

/**
 * Coerce anything from disk / OS into a typed FolderView, dropping bad fields.
 */
export function normalizeFolderView(input: unknown): FolderView {
  if (!input || typeof input !== "object") return {};
  const rec = input as Record<string, unknown>;
  const view: FolderView = {};
  if (typeof rec.viewMode === "string" && VALID_MODES.includes(rec.viewMode)) {
    view.viewMode = rec.viewMode as FolderViewMode;
  }
  if (
    typeof rec.sortColumn === "string" &&
    VALID_COLUMNS.includes(rec.sortColumn)
  ) {
    view.sortColumn = rec.sortColumn as FolderSortColumn;
  }
  if (rec.sortDirection === "asc" || rec.sortDirection === "desc") {
    view.sortDirection = rec.sortDirection;
  }
  if (typeof rec.groupBy === "string" && VALID_GROUP_FIELDS.includes(rec.groupBy)) {
    view.groupBy = rec.groupBy as FolderGroupField;
  }
  if (rec.groupDirection === "asc" || rec.groupDirection === "desc") {
    view.groupDirection = rec.groupDirection;
  }
  const rawCategories = stringMembers(rec.filterCategories);
  const rawExtensions = stringMembers(rec.filterExtensions);
  if (rawCategories || rawExtensions) {
    const picked = new Set(rawCategories ?? []);
    view.filterCategories = SAVED_TYPE_FILTER_CATEGORIES.filter((key) =>
      picked.has(key),
    );
    view.filterExtensions = normalizeExtensionList(rawExtensions ?? []);
  }
  // Icon size: a positive pixel count within the sane range.
  if (typeof rec.iconSize === "number" && Number.isFinite(rec.iconSize)) {
    const size = Math.round(rec.iconSize);
    if (size >= MIN_FOLDER_ICON_SIZE && size <= MAX_FOLDER_ICON_SIZE) {
      view.iconSize = size;
    }
  }
  // Visible columns: keep the known ids, dedupe, restore AFM's canonical order.
  const rawColumns = stringMembers(rec.columns);
  if (rawColumns) {
    const picked = new Set(rawColumns);
    const ordered = FOLDER_COLUMN_ORDER.filter((id) => picked.has(id));
    // A column set without the name column would hide the file itself.
    if (ordered.length && ordered.includes("name")) {
      view.columns = ordered;
    }
  }
  // Hidden-item visibility: only a real boolean is accepted.
  if (typeof rec.showHidden === "boolean") {
    view.showHidden = rec.showHidden;
  }
  // Column widths: known ids with a sane pixel count.
  const rawWidths = rec.columnWidths;
  if (rawWidths && typeof rawWidths === "object") {
    const widths: Record<string, number> = {};
    for (const [id, value] of Object.entries(rawWidths as Record<string, unknown>)) {
      if (!VALID_FOLDER_COLUMNS.includes(id)) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const width = Math.round(value);
      if (width >= 24 && width <= 2000) {
        widths[id] = width;
      }
    }
    if (Object.keys(widths).length) {
      view.columnWidths = widths;
    }
  }
  return view;
}

function merge(upper: FolderView | null | undefined, lower: ScalarFolderView): ScalarFolderView {
  return {
    viewMode: upper?.viewMode ?? lower.viewMode,
    sortColumn: upper?.sortColumn ?? lower.sortColumn,
    sortDirection: upper?.sortDirection ?? lower.sortDirection,
    groupBy: upper?.groupBy ?? lower.groupBy,
    groupDirection: upper?.groupDirection ?? lower.groupDirection,
    showHidden: upper?.showHidden ?? lower.showHidden,
  };
}

/**
 * The refinements of the WINNING layer.
 *
 * They follow the same layer rule as the scalar fields: when the memory layer
 * is active it shadows the system layer entirely, so a folder the user saved
 * keeps the icon size / columns the user chose.
 */
function mergeExtras(upper: FolderView | null | undefined): FolderViewExtras {
  return {
    iconSize: upper?.iconSize,
    columns: upper?.columns,
    columnWidths: upper?.columnWidths,
  };
}

/** Resolve the winning view for a folder using the locked precedence. */
export function resolveFolderView(input: ResolveInput): ResolvedView {
  if (input.applyMemory && input.memory) {
    return {
      ...merge(input.memory, input.global),
      ...mergeExtras(input.memory),
      source: "memory",
    };
  }
  if (input.applySystem && input.system) {
    return {
      ...merge(input.system, input.global),
      ...mergeExtras(input.system),
      source: "system",
    };
  }
  return { ...input.global, source: "default" };
}

/**
 * Resolve the saved TYPE FILTER for a folder, or `null` when no enabled layer
 * carries one.
 *
 * The filter is not a whole-view field: an entry that never saved a filter must
 * not clear the user's live selection (the toolbar filter deliberately survives
 * navigation), while an entry saved with an empty selection must clear it. So the
 * first enabled layer that owns the field wins and `null` means "leave it alone".
 */
export function resolveSavedTypeFilter(input: {
  system?: FolderView | null;
  memory?: FolderView | null;
  applyMemory: boolean;
  applySystem: boolean;
}): SavedTypeFilter | null {
  if (input.applyMemory) {
    const fromMemory = normalizeSavedTypeFilter(input.memory);
    if (fromMemory) return fromMemory;
  }
  if (input.applySystem) {
    const fromSystem = normalizeSavedTypeFilter(input.system);
    if (fromSystem) return fromSystem;
  }
  return null;
}

/** Build the global layer from hydrated settings values (sync path). */
export function globalViewFromValues(values: Record<string, unknown>): ScalarFolderView {
  const normalized = normalizeFolderView({
    viewMode: values["core.navigatorViewMode"],
    sortColumn: values["core.navigatorSortColumn"],
    sortDirection: values["core.navigatorSortDirection"],
    groupBy: values["core.navigatorGroupBy"],
    groupDirection: values["core.navigatorGroupDirection"],
    showHidden: values["core.showHidden"],
  });
  return {
    viewMode: normalized.viewMode ?? "details",
    sortColumn: normalized.sortColumn ?? "name",
    sortDirection: normalized.sortDirection ?? "asc",
    groupBy: normalized.groupBy ?? "none",
    groupDirection: normalized.groupDirection ?? "asc",
    showHidden: normalized.showHidden ?? readShowHidden(values),
  };
}

/**
 * Reset target for one folder.
 *
 * - `apply` — what the live refs must show right away: the global defaults for
 *   view mode and sort, grouping explicitly off.
 * - `stored` — what the folder's memory entry keeps: ONLY the grouping marker
 *   plus an explicitly empty type filter. Mode, sort, icon size and hidden-item
 *   visibility are deliberately omitted so the folder falls back to the global
 *   defaults dynamically (a later global change reaches this folder). `"none"`
 *   is a real saved group value, and `[]` is a real saved filter value ("show
 *   everything"), so both must be written explicitly — omitting them would
 *   inherit the global grouping / keep the live filter instead of turning them
 *   off.
 */
export function folderViewReset(global: ScalarFolderView): {
  apply: ScalarFolderView;
  stored: FolderView;
} {
  return {
    apply: { ...global, groupBy: "none", groupDirection: "asc" },
    stored: {
      groupBy: "none",
      groupDirection: "asc",
      filterCategories: [],
      filterExtensions: [],
    },
  };
}
