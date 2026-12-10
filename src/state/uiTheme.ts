// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `core.theme` quick switch for the titlebar menu (light | dark | system).
 * Settings own the value — this helper only writes it through `settings_set`
 * and re-applies the chrome tokens, so the menu and the live theme never drift.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "./settingsHydrate.ts";
import { applyUiChromeFromValues, getUiTheme, type UiTheme } from "./uiChrome.ts";

/** Menu order — mirrors Settings → Appearance (light, dark, system). */
export const UI_THEME_CHOICES: readonly UiTheme[] = ["light", "dark", "system"];

/** i18n keys for the menu rows (shared with the Settings appearance panel). */
export function uiThemeLabelKey(theme: UiTheme): string {
  return `settings.fields.core.theme.options.${theme}`;
}

/**
 * Refresh the applied theme from the cached settings document before opening
 * the menu, so a change made in Settings is reflected on the checkmark.
 */
export async function loadUiTheme(): Promise<UiTheme> {
  try {
    const doc = await hydrateSettings();
    applyUiChromeFromValues(doc.values ?? {});
  } catch {
    // IPC unavailable — keep whatever chrome is already applied.
  }
  return getUiTheme();
}

/** Persist the choice and apply it; returns the theme that is now in effect. */
export async function setUiTheme(theme: UiTheme): Promise<UiTheme> {
  const doc = await invoke<SettingsDocument>("settings_set", {
    patch: { "core.theme": theme },
  });
  rememberSettingsDocument(doc);
  applyUiChromeFromValues(doc.values ?? {});
  return getUiTheme();
}
