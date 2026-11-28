// SPDX-License-Identifier: GPL-3.0-or-later
/** `power.shortcutGuideEnabled`（ADR 0034）— hold-reveal 快捷键引导总开关。 */

import { ref } from "vue";
import { readShortcutGuideEnabled } from "../../shortcuts/guideCore.ts";

export { readShortcutGuideEnabled };

export const shortcutGuideEnabled = ref(true);

/** Sync apply from already-hydrated settings (cold-start critical path). */
export function applyShortcutGuideFromValues(
  values: Record<string, unknown>,
): void {
  shortcutGuideEnabled.value = readShortcutGuideEnabled(values);
}
