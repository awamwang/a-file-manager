// SPDX-License-Identifier: GPL-3.0-or-later
/** `core.showHidden` — Kernel listings omit hidden items unless this is on. */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "../settingsHydrate.ts";
import { readShowHidden } from "./flag.ts";
import { clearListingCache } from "../navigatorListingCache.ts";

export { readShowHidden };

export const showHiddenItems = ref(false);

/**
 * Apply the flag to the live ref WITHOUT persisting the global setting.
 *
 * Used by the view-settings panel and by opening a folder with a saved view
 * (showHidden rides along with the per-folder view memory). Changing the flag
 * drops the listing cache; the navigator watcher re-lists the visible panes.
 */
export function applyShowHiddenLive(next: boolean): void {
  if (next === showHiddenItems.value) return;
  clearListingCache();
  showHiddenItems.value = next;
}

/** Sync apply from already-hydrated settings (cold-start critical path). */
export function applyShowHiddenFromValues(values: Record<string, unknown>): void {
  applyShowHiddenLive(readShowHidden(values));
}

export async function loadShowHidden(): Promise<boolean> {
  const doc = await hydrateSettings();
  applyShowHiddenFromValues(doc.values ?? {});
  return showHiddenItems.value;
}

export async function setShowHidden(next: boolean): Promise<void> {
  const doc = await invoke<SettingsDocument>("settings_set", {
    patch: { "core.showHidden": next },
  });
  rememberSettingsDocument(doc);
  applyShowHiddenLive(readShowHidden(doc.values));
}
