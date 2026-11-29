// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Request the properties panel from outside the navigator (toolbar button).
 *
 * Same shape as `folderContextMenu.ts`: the shell (AppShell) owns the toolbar
 * while the panel lives in NavigatorView, so the request travels through a
 * module-level ref and the view watches it.
 */

import { ref } from "vue";

/** Which part of the panel should be revealed when it opens. */
export type PropertiesSection = "general" | "view";

export type PropertiesRequest = {
  path: string;
  section: PropertiesSection;
  /** Bumps so identical paths still retrigger the host watcher. */
  seq: number;
};

export const propertiesRequest = ref<PropertiesRequest | null>(null);

let seq = 0;

/** Open the properties panel on `path`, revealing `section` when given. */
export function requestProperties(
  path: string,
  section: PropertiesSection = "general",
): void {
  const trimmed = path.trim();
  if (!trimmed) return;
  propertiesRequest.value = { path: trimmed, section, seq: ++seq };
}
