// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Quick Tools persisted preferences (ADR 0046, settings schema v23):
 * - `core.flattenWithParentPrefix` — Flatten "拼原路径" (default off)
 * - `core.flattenDepthLimit`        — Flatten depth limit, 0 = unlimited (default 0)
 * - `core.mergeStripPrefix`         — Merge "剥离前缀" (default on)
 *
 * Remembered from the last confirmed Flatten / Merge dialog.
 */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  getCachedSettingsValues,
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "../settingsHydrate.ts";
import { clampFlattenDepth } from "./flatten.ts";

export const SETTINGS_KEY_FLATTEN_PREFIX_PARENT = "core.flattenWithParentPrefix";
export const SETTINGS_KEY_FLATTEN_DEPTH_LIMIT = "core.flattenDepthLimit";
export const SETTINGS_KEY_MERGE_STRIP_PREFIX = "core.mergeStripPrefix";

export const flattenPrefixParent = ref(false);
export const flattenDepthLimit = ref(0);
export const mergeStripPrefix = ref(true);

export function applyQuickToolPrefsFromValues(values: Record<string, unknown>): void {
  const prefixParent = values[SETTINGS_KEY_FLATTEN_PREFIX_PARENT];
  flattenPrefixParent.value = prefixParent === true;
  const strip = values[SETTINGS_KEY_MERGE_STRIP_PREFIX];
  mergeStripPrefix.value = strip !== false;
  flattenDepthLimit.value = clampFlattenDepth(values[SETTINGS_KEY_FLATTEN_DEPTH_LIMIT] ?? 0);
}

let prefsLoaded = false;

/** Make sure the refs reflect the persisted document before a dialog opens. */
export async function ensureQuickToolPrefsLoaded(): Promise<void> {
  if (prefsLoaded) return;
  const cached = getCachedSettingsValues();
  if (cached) {
    applyQuickToolPrefsFromValues(cached);
    prefsLoaded = true;
    return;
  }
  try {
    const doc = await hydrateSettings();
    applyQuickToolPrefsFromValues(doc.values ?? {});
    prefsLoaded = true;
  } catch {
    // Settings unavailable → keep defaults; the dialog still works.
  }
}

/** Persist the dialog's confirmed choices; failures keep the local values. */
export async function persistQuickToolPrefs(patch: {
  flattenPrefixParent?: boolean;
  flattenDepthLimit?: number;
  mergeStripPrefix?: boolean;
}): Promise<void> {
  const settings: Record<string, unknown> = {};
  if (patch.flattenPrefixParent !== undefined) {
    settings[SETTINGS_KEY_FLATTEN_PREFIX_PARENT] = patch.flattenPrefixParent;
  }
  if (patch.flattenDepthLimit !== undefined) {
    settings[SETTINGS_KEY_FLATTEN_DEPTH_LIMIT] = clampFlattenDepth(patch.flattenDepthLimit);
  }
  if (patch.mergeStripPrefix !== undefined) {
    settings[SETTINGS_KEY_MERGE_STRIP_PREFIX] = patch.mergeStripPrefix;
  }
  if (!Object.keys(settings).length) return;
  try {
    const doc = await invoke<SettingsDocument>("settings_set", { patch: settings });
    rememberSettingsDocument(doc);
    applyQuickToolPrefsFromValues(doc.values ?? {});
  } catch {
    // Keep the in-memory choice even when persisting fails.
    if (patch.flattenPrefixParent !== undefined) {
      flattenPrefixParent.value = patch.flattenPrefixParent;
    }
    if (patch.flattenDepthLimit !== undefined) {
      flattenDepthLimit.value = clampFlattenDepth(patch.flattenDepthLimit);
    }
    if (patch.mergeStripPrefix !== undefined) {
      mergeStripPrefix.value = patch.mergeStripPrefix;
    }
  }
}
