// SPDX-License-Identifier: GPL-3.0-or-later
/** Sidenav collapse: the product menu can fold to an icon rail (persisted).
 *  When collapsed the folder tree is hidden and the menu shows icons only
 *  (native `title` carries the name on hover). Mirrors the sidenavWidth store. */

import { ref } from "vue";

/** Fixed rail width when collapsed — fits one centered icon plus padding. */
export const SIDENAV_COLLAPSED_WIDTH = 56;

const STORAGE_KEY = "afm.sidenavCollapsed";

export const sidenavCollapsed = ref(false);

export function readStoredSidenavCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStoredSidenavCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(STORAGE_KEY, "1");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* quota / private mode */
  }
}

export function loadSidenavCollapsed(): boolean {
  const next = readStoredSidenavCollapsed();
  sidenavCollapsed.value = next;
  return next;
}

export function setSidenavCollapsed(collapsed: boolean): boolean {
  sidenavCollapsed.value = collapsed;
  writeStoredSidenavCollapsed(collapsed);
  return collapsed;
}

export function toggleSidenavCollapsed(): boolean {
  return setSidenavCollapsed(!sidenavCollapsed.value);
}
