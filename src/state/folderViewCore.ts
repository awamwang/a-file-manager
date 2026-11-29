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

/** What AFM persists per folder (feature 1) and what feature 2 can yield. */
export interface FolderView {
  viewMode?: FolderViewMode;
  sortColumn?: FolderSortColumn;
  sortDirection?: FolderSortDirection;
  /** "none" is a real, saved value (explicitly un-group this folder). */
  groupBy?: FolderGroupField;
  groupDirection?: FolderGroupDirection;
}

export type ViewSource = "default" | "system" | "memory";

export interface ResolvedView extends Required<FolderView> {
  source: ViewSource;
}

export interface ResolveInput {
  /** Global default from settings.json (always complete for the v1 fields). */
  global: Required<FolderView>;
  system?: FolderView | null;
  memory?: FolderView | null;
  /** feature 1 toggle: power.perPathOverridesEnabled. */
  applyMemory: boolean;
  /** feature 2 toggle: power.navigatorLoadSystemView. */
  applySystem: boolean;
}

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
const VALID_GROUP_FIELDS: readonly string[] = [
  "none",
  "name",
  "size",
  "modified",
  "type",
];

/** Coerce anything from disk / OS into a typed FolderView, dropping bad fields. */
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
  return view;
}

function merge(upper: FolderView | null | undefined, lower: Required<FolderView>): Required<FolderView> {
  return {
    viewMode: upper?.viewMode ?? lower.viewMode,
    sortColumn: upper?.sortColumn ?? lower.sortColumn,
    sortDirection: upper?.sortDirection ?? lower.sortDirection,
    groupBy: upper?.groupBy ?? lower.groupBy,
    groupDirection: upper?.groupDirection ?? lower.groupDirection,
  };
}

/** Resolve the winning view for a folder using the locked precedence. */
export function resolveFolderView(input: ResolveInput): ResolvedView {
  if (input.applyMemory && input.memory) {
    return { ...merge(input.memory, input.global), source: "memory" };
  }
  if (input.applySystem && input.system) {
    return { ...merge(input.system, input.global), source: "system" };
  }
  return { ...input.global, source: "default" };
}

/** Build the global layer from hydrated settings values (sync path). */
export function globalViewFromValues(values: Record<string, unknown>): Required<FolderView> {
  const normalized = normalizeFolderView({
    viewMode: values["core.navigatorViewMode"],
    sortColumn: values["core.navigatorSortColumn"],
    sortDirection: values["core.navigatorSortDirection"],
    groupBy: values["core.navigatorGroupBy"],
    groupDirection: values["core.navigatorGroupDirection"],
  });
  return {
    viewMode: normalized.viewMode ?? "details",
    sortColumn: normalized.sortColumn ?? "name",
    sortDirection: normalized.sortDirection ?? "asc",
    groupBy: normalized.groupBy ?? "none",
    groupDirection: normalized.groupDirection ?? "asc",
  };
}

/**
 * Reset target for one folder.
 *
 * - `apply` — what the live refs must show right away: the global defaults for
 *   view mode and sort, grouping explicitly off.
 * - `stored` — what the folder's memory entry keeps: ONLY the grouping marker.
 *   Mode and sort are deliberately omitted so the folder falls back to the
 *   global defaults dynamically (a later global change reaches this folder).
 *   `"none"` is a real saved group value, so it must be written explicitly —
 *   omitting it would inherit the global grouping instead of turning it off.
 */
export function folderViewReset(global: Required<FolderView>): {
  apply: Required<FolderView>;
  stored: FolderView;
} {
  return {
    apply: { ...global, groupBy: "none", groupDirection: "asc" },
    stored: { groupBy: "none", groupDirection: "asc" },
  };
}
