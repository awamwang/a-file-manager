// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regression baseline for the "redundant explanatory copy" cleanup (2026-12).
 *
 * The UI intentionally does NOT render a handful of description / hint /
 * subtitle strings that merely restate the title or the visible control. The
 * i18n catalogs keep every key — check-i18n pins 6-locale non-empty
 * description, check-help-guidance pins registry keys + guide.* namespace — so
 * suppression happens at the render layer only.
 *
 * This gate asserts the contract in three directions:
 *   1. the audited key list is intact (no silent add/remove);
 *   2. every listed key still exists in all 6 locales (no English fallback);
 *   3. each render point consults `isExplanationHidden` (no accidental un-hide).
 *
 * Pure reads, offline. Run: node scripts/check-hidden-explanations.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];

/** The exact audited set — adding/removing an entry is a deliberate review. */
const EXPECTED_KEYS = [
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
  "help.entries.navigator.hint",
  "guide.subtitle",
];

// 1) audited key list intact — extract the Set literal from the module.
const moduleSrc = read("src/i18n/hiddenExplanations.ts");
const codeOnly = moduleSrc
  // Windows CI checks out CRLF; split on both so the trailing \r can't block
  // the comment strip below (`.` never matches \r, so `// comment $"` leaked).
  .split(/\r?\n/)
  .map((line) => line.replace(/\/\/.*$/, ""))
  .join("\n");
const literal = codeOnly.match(/new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? "";
const keys = [...literal.matchAll(/"([A-Za-z][A-Za-z0-9.]*)"/g)].map((m) => m[1]);
assert.deepEqual(
  [...keys].sort(),
  [...EXPECTED_KEYS].sort(),
  "hidden explanation key list changed — re-audit the copy before editing",
);

// 2) no fallback leak: every hidden key must still resolve in every locale.
function lookup(catalog, dotted) {
  return dotted.split(".").reduce((node, part) => {
    return node && typeof node === "object" ? node[part] : undefined;
  }, catalog);
}
for (const id of LOCALES) {
  const catalog = JSON.parse(read(`src/i18n/locales/${id}.json`));
  for (const key of EXPECTED_KEYS) {
    const value = lookup(catalog, key);
    assert.equal(
      typeof value,
      "string",
      `${id} missing hidden key ${key} — deleting catalog copy would leak backend English`,
    );
    assert.ok(String(value).trim().length > 0, `${id} empty hidden key ${key}`);
  }
}

// 3) every render point consults the shared predicate.
const settingsView = read("src/views/SettingsView.vue");
assert.ok(
  /import\s*\{[^}]*isExplanationHidden[^}]*\}\s*from\s*"\.\.\/i18n\/hiddenExplanations"/.test(settingsView),
  "SettingsView must import isExplanationHidden",
);
assert.ok(
  /isExplanationHidden\(path\)/.test(settingsView) &&
    /settingFieldMessagePath\(def\.key,\s*"description"\)/.test(settingsView),
  "SettingsView.fieldDescription must gate on the full description key",
);
assert.ok(
  /<p class="desc" v-if="fieldDescription\(def\)">/.test(settingsView),
  "SettingsView must not render an empty <p class=desc> for hidden settings",
);

const hintBubble = read("src/help/components/HintBubble.vue");
assert.ok(
  /isExplanationHidden\(hintKey\)/.test(hintBubble),
  "HintBubble must suppress the body paragraph for hidden hints",
);
assert.ok(
  /<p class="hint-body" v-if="!isExplanationHidden\(hintKey\)">/.test(hintBubble),
  "HintBubble body paragraph lost its hidden-key guard",
);

const helpCenter = read("src/help/components/HelpCenter.vue");
assert.ok(
  /entry\.hintKey && !isExplanationHidden\(entry\.hintKey\)/.test(helpCenter),
  "HelpCenter hint block must be guarded by the hidden-key predicate",
);

const guide = read("src/components/navigator/NavigatorGuide.vue");
assert.ok(
  /isExplanationHidden\('guide\.subtitle'\)/.test(guide),
  "NavigatorGuide subtitle must be guarded by the hidden-key predicate",
);

console.log(
  `hidden-explanations checks OK (${EXPECTED_KEYS.length} keys suppressed across 4 render points, ${LOCALES.length} locales intact).`,
);
