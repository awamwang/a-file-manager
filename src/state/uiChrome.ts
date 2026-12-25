// SPDX-License-Identifier: GPL-3.0-or-later

import { hydrateSettings } from "./settingsHydrate.ts";

export type UiTheme = "light" | "dark" | "system";
export type ListDensity = "standard" | "compact";

let currentTheme: UiTheme = "system";
let currentDensity: ListDensity = "standard";

export type ListDensityChangeListener = () => void;
const listDensityListeners = new Set<ListDensityChangeListener>();

export function getUiTheme(): UiTheme {
  return currentTheme;
}

export function getListDensity(): ListDensity {
  return currentDensity;
}

/**
 * 订阅列表密度变化（standard ↔ compact）。密度通过 <html> dataset 非响应式生效，
 * CSS 行高骤缩后浏览器会 clamp 列表 scrollTop；列表视图据此重测几何并回读两栏
 * clamp 后的 scrollTop，避免虚拟窗口/缩略图请求窗按过期深度错位。
 */
export function onListDensityChange(listener: ListDensityChangeListener): () => void {
  listDensityListeners.add(listener);
  return () => {
    listDensityListeners.delete(listener);
  };
}

function asTheme(value: unknown): UiTheme {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

function asDensity(value: unknown): ListDensity {
  return value === "compact" ? "compact" : "standard";
}

/** Apply theme + list density to <html> for CSS selectors. Chrome never uses Compact. */
export function applyUiChrome(theme: UiTheme, density: ListDensity): void {
  const densityChanged = currentDensity !== density;
  currentTheme = theme;
  currentDensity = density;

  const root = document.documentElement;
  if (theme === "system") {
    delete root.dataset.theme;
    root.style.colorScheme = "";
  } else {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }

  if (density === "compact") {
    root.dataset.listDensity = "compact";
  } else {
    delete root.dataset.listDensity;
  }

  if (densityChanged) {
    for (const listener of listDensityListeners) listener();
  }
}

export function applyUiChromeFromValues(values: Record<string, unknown>): void {
  applyUiChrome(asTheme(values["core.theme"]), asDensity(values["core.listDensity"]));
}

/** Load settings document and sync chrome tokens. Safe fallback if IPC unavailable. */
export async function loadUiChromeFromSettings(): Promise<void> {
  try {
    const doc = await hydrateSettings();
    applyUiChromeFromValues(doc.values ?? {});
    return;
  } catch {
    applyUiChrome("system", "standard");
  }
}
