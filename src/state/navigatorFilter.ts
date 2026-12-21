// SPDX-License-Identifier: GPL-3.0-or-later
/** Navigator folder search — recursive name match under the open directory. */

import { computed, ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  createFolderSearch,
  type FolderSearchResult,
  type FolderSearchState,
} from "../search/folderSearch.ts";
import { showHiddenItems } from "./showHidden/index.ts";

export type { FolderSearchResult } from "../search/folderSearch.ts";

export const navigatorFilterQuery = ref("");

function createPaneSearch() {
  const state = shallowRef<FolderSearchState>({ status: "idle" });
  const schedule = createFolderSearch(
    () => navigatorFilterQuery.value,
    (path, query) => invoke<FolderSearchResult>("navigator_search", {
      path,
      query,
      showHidden: showHiddenItems.value,
    }),
    (next) => { state.value = next; },
  );
  return {
    state,
    schedule,
    hits: computed(() => state.value.status === "ready" ? state.value.result : null),
    loading: computed(() => state.value.status === "loading"),
  };
}

const panes = { primary: createPaneSearch(), secondary: createPaneSearch() };
export const primarySearchState = panes.primary.state;
export const secondarySearchState = panes.secondary.state;
export const primarySearch = panes.primary.hits;
export const secondarySearch = panes.secondary.hits;
export const primarySearchLoading = panes.primary.loading;
export const secondarySearchLoading = panes.secondary.loading;

const FILTER_INPUT_ID = "navigator-folder-filter";

/** Focus the always-visible toolbar search input (Ctrl+E / F3). */
export function focusNavigatorFilter(seed = ""): void {
  if (seed) navigatorFilterQuery.value = seed;
  requestAnimationFrame(() => {
    document.getElementById(FILTER_INPUT_ID)?.focus();
  });
}

/** Clear the in-folder search query (Escape / clear control / folder change). */
export function clearNavigatorFilter(): void {
  navigatorFilterQuery.value = "";
  panes.primary.schedule("");
  panes.secondary.schedule("");
}

/** Debounced recursive search of `path`. Empty query clears that pane's hits. */
export function scheduleFolderSearch(
  pane: "primary" | "secondary",
  path: string,
): void {
  panes[pane].schedule(path);
}

/** Alias used by shell shortcuts — focuses the toolbar input. */
export function openNavigatorFilter(seed = ""): void {
  focusNavigatorFilter(seed);
}

/** Alias used when leaving Navigator — clears the query. */
export function closeNavigatorFilter(): void {
  clearNavigatorFilter();
}
