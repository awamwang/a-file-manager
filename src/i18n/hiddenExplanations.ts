// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Explanatory copy that is intentionally NOT rendered, because the title plus
 * the control already say the same thing. Kept here as an explicit, auditable
 * list instead of deleting the i18n keys: locale catalogs must stay in sync
 * (check-i18n / check-help-guidance / check-platform-terms), and the strings
 * remain available to other surfaces. Only renderers consult this list — no
 * catalog or backend fallback is touched.
 *
 * Keys are full i18n paths so every render point calls the same predicate.
 */
const HIDDEN_KEYS: ReadonlySet<string> = new Set([
  // Settings: the `<p class="desc">` line repeats title + control/options.
  "settings.fields.core.language.description",
  "settings.fields.core.theme.description",
  "settings.fields.core.navigatorViewMode.description",
  "settings.fields.core.closeBehavior.description",
  "settings.fields.core.navigatorSortColumn.description",
  "settings.fields.core.navigatorSortDirection.description",
  "settings.fields.core.navigatorGroupBy.description",
  "settings.fields.core.navigatorGroupDirection.description",
  "settings.fields.core.navigatorGroupByType.description",
  "settings.fields.core.showHidden.description",
  "settings.fields.core.extensionsEnabled.description",
  "settings.fields.core.fileDoubleClickAction.description",
  "settings.fields.core.startupPage.description",
  "settings.fields.power.confirmBeforeDelete.description",
  // Help: "这里浏览文件夹和文件。" just restates the entry title "浏览文件".
  "help.entries.navigator.hint",
  // Guide subtitle re-lists the section headers already on screen.
  "guide.subtitle",
]);

export function isExplanationHidden(i18nKey: string): boolean {
  return HIDDEN_KEYS.has(i18nKey);
}

/** Exposed only for the static gate, so the list is assertable end-to-end. */
export const HIDDEN_EXPLANATION_KEYS: readonly string[] = [...HIDDEN_KEYS];
