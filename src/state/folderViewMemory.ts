// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0033 — reactive wrappers over the per-folder view store + platform read.
 *
 * Pure resolution lives in `folderViewCore.ts` (gate-tested). This file owns the
 * Tauri invoke calls and the direct (non-persisting) application to the current
 * view refs. Applying writes the refs WITHOUT calling `settings_set`, so a per-folder
 * view never mutates the global default — that is the whole point of the feature.
 */

import { invoke } from "@tauri-apps/api/core";
import { toastSuccess } from "./toast.ts";
import {
  navigatorViewMode,
  navigatorGroupBy,
  navigatorGroupDirection,
  navigatorIconSize,
} from "./navigatorViewMode.ts";
import {
  visibleDetailsColumns,
  detailsColumnWidthOverrides,
  applyDetailsColumns,
} from "./navigatorColumns.ts";
import { sortColumn, sortDirection } from "./navigatorSort.ts";
import { getCachedSettingsValues } from "./settingsHydrate.ts";
import { applyShowHiddenLive, showHiddenItems } from "./showHidden/index.ts";
import {
  setTypeFilterSelection,
  typeFilterCategories,
  typeFilterExtensions,
} from "./navigatorTypeFilter.ts";
import {
  resolveFolderView,
  resolveSavedTypeFilter,
  globalViewFromValues,
  type FolderView,
  type ResolvedView,
} from "./folderViewCore.ts";

interface ViewToggles {
  applyMemory: boolean;
  applySystem: boolean;
}

function readToggles(values: Record<string, unknown>): ViewToggles {
  return {
    applyMemory: values["power.perPathOverridesEnabled"] === true,
    applySystem: values["power.navigatorLoadSystemView"] === true,
  };
}

async function loadFolderView(path: string): Promise<FolderView | null> {
  try {
    return (await invoke<FolderView | null>("folder_view_load", { path })) ?? null;
  } catch {
    return null;
  }
}

/** Public: read a folder's stored memory entry (panel dirty/clear state). */
export async function loadFolderViewMemory(path: string): Promise<FolderView | null> {
  return await loadFolderView(path);
}

async function readSystemView(path: string): Promise<FolderView | null> {
  try {
    return (await invoke<FolderView | null>("folder_view_read_system", { path })) ?? null;
  } catch {
    return null;
  }
}

/** Persist an explicit view for `path` (the panel Save / Reset actions). */
export async function saveFolderView(path: string, view: FolderView): Promise<void> {
  await invoke("folder_view_save", { path, view });
}

/**
 * Persist the CURRENT on-screen view for `path` (the panel / menu Save action).
 * The saved payload is what every save entry point captures: view mode, sort,
 * grouping AND the type-filter selection — so a filter saved here comes back
 * when the folder is reopened.
 */
export async function saveCurrentFolderView(path: string): Promise<void> {
  await saveFolderView(path, {
    viewMode: navigatorViewMode.value,
    sortColumn: sortColumn.value,
    sortDirection: sortDirection.value,
    groupBy: navigatorGroupBy.value,
    groupDirection: navigatorGroupDirection.value,
    filterCategories: [...typeFilterCategories.value],
    filterExtensions: [...typeFilterExtensions.value],
    iconSize: navigatorIconSize.value ?? undefined,
    columns: visibleDetailsColumns.value ?? undefined,
    columnWidths: detailsColumnWidthOverrides.value ?? undefined,
    showHidden: showHiddenItems.value,
  });
}

/**
 * Save the current view for `path` and confirm it.
 *
 * The single write path behind every "save current folder view" entry point —
 * the properties panel button AND the toolbar dropdown items — so they all
 * capture the same live refs (view mode / sort / grouping).
 */
export async function saveCurrentFolderViewNow(
  path: string,
  successMessage: string,
): Promise<void> {
  await saveCurrentFolderView(path);
  toastSuccess(successMessage);
}

/** Drop one folder's memory, or all of it when `path` is omitted. */
export async function clearFolderView(path?: string): Promise<number> {
  return await invoke<number>("folder_view_clear", { path: path ?? null });
}

/** How many folders are remembered (the "clear all" affordance). Fails open to 0. */
export async function countFolderViewMemory(): Promise<number> {
  try {
    return await invoke<number>("folder_view_count", {});
  } catch {
    return 0;
  }
}

/**
 * Forget `path` and immediately re-resolve what the folder should look like without
 * its memory entry (system → global). Used by the panel's per-folder clear action so
 * the effect is visible instead of leaving a now-stale view on screen.
 */
export async function clearFolderViewForPath(path: string): Promise<void> {
  await clearFolderView(path);
  await applyFolderViewOnOpen(path);
}

/**
 * ADR 0033 feature 2 — DEV/diagnostic fixture capture. Not used on the navigation path.
 * Run from the dev console against a folder whose view you configured in Finder/Explorer
 * to record the raw `.DS_Store` / `desktop.ini` bytes. macOS `.DS_Store` decoding is
 * already fixture-validated; Windows Shell Bags are still deferred.
 */
export async function probeSystemView(path: string): Promise<unknown> {
  return await invoke("folder_view_probe_system", { path });
}

/** Push a resolved view into the live refs. Non-persisting by design. */
export function applyResolvedView(resolved: ResolvedView): void {
  navigatorViewMode.value = resolved.viewMode;
  sortColumn.value = resolved.sortColumn;
  sortDirection.value = resolved.sortDirection;
  navigatorGroupBy.value = resolved.groupBy;
  navigatorGroupDirection.value = resolved.groupDirection;
  // Icon size + column layout are optional refinements: absent means "follow the
  // view mode / the default column set".
  navigatorIconSize.value = resolved.iconSize ?? null;
  applyDetailsColumns(resolved.columns, resolved.columnWidths);
  // Hidden-item visibility rides along with the folder view. Live-only: the
  // global `core.showHidden` default stays untouched; the navigator watcher
  // re-lists when the flag actually flips.
  applyShowHiddenLive(resolved.showHidden);
}

/**
 * Resolve the winning view for `path`, or `null` when neither toggle is on
 * (caller then leaves the global refs untouched). `isActive` guards against a
 * fast re-navigation applying a now-stale folder's view after an await.
 */
export async function applyFolderViewOnOpen(
  path: string,
  isActive: () => boolean = () => true,
): Promise<ResolvedView | null> {
  const values = getCachedSettingsValues() ?? {};
  const { applyMemory, applySystem } = readToggles(values);
  if (!applyMemory && !applySystem) return null;

  const memory = applyMemory ? await loadFolderView(path) : null;
  const system = applySystem && !memory ? await readSystemView(path) : null;
  if (!isActive()) return null;

  const resolved = resolveFolderView({
    global: globalViewFromValues(values),
    memory,
    system,
    applyMemory,
    applySystem,
  });
  applyResolvedView(resolved);
  // The saved type filter is a separate layer: only a folder whose winning entry
  // actually saved a selection touches the live filter (an entry that predates the
  // filter must not unfilter the view).
  const savedFilter = resolveSavedTypeFilter({
    memory,
    system,
    applyMemory,
    applySystem,
  });
  if (savedFilter) {
    setTypeFilterSelection(savedFilter.categories, savedFilter.extensions);
  }
  return resolved;
}
