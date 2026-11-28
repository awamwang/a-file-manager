// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Apply session refs from already-hydrated settings values (sync).
 * Called in main.ts before first Vue paint so Navigator listing / view mode /
 * close behavior do not await another settings round-trip on the critical path.
 */

import { applyCloseBehaviorFromValues } from "./closeBehavior.ts";
import { applyNavigatorDrillDepthFromValues } from "./navigatorDrill.ts";
import { applyNavigatorSortFromValues } from "./navigatorSort.ts";
import { applyNavigatorViewModeFromValues } from "./navigatorViewMode.ts";
import { applyTypeCategoryOverridesFromValues } from "./navigatorTypeFilter.ts";
import { applyShowHiddenFromValues } from "./showHidden/index.ts";
import { applyShortcutGuideFromValues } from "./shortcutGuide/index.ts";

/** Sync-apply listing/chrome settings that affect first interactive UI. */
export function applySessionSettingsFromValues(values: Record<string, unknown>): void {
  applyShowHiddenFromValues(values);
  applyShortcutGuideFromValues(values);
  applyNavigatorSortFromValues(values);
  applyNavigatorViewModeFromValues(values);
  applyNavigatorDrillDepthFromValues(values);
  applyCloseBehaviorFromValues(values);
  applyTypeCategoryOverridesFromValues(values);
}
