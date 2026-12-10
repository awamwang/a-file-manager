// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0025 baseline: titlebar theme switcher.
 *
 * Surface contract — the theme control sits in `.titlebar-actions` immediately
 * left of the command palette button, opens an in-place popover with one radio
 * row per theme, and every row writes `core.theme` through `settings_set`
 * (Settings stays the single source of truth). Dismissal must match the other
 * chrome menus (outside pointerdown + Escape).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const shell = read("src/components/shell/AppShell.vue");
const state = read("src/state/uiTheme.ts");
const chrome = read("src/state/uiChrome.ts");
const glyphs = read("src/components/icons/glyphs.ts");

const locales = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const catalogs = Object.fromEntries(
  locales.map((id) => [
    id,
    JSON.parse(read(`src/i18n/locales/${id}.json`)),
  ]),
);

// --- placement: inside the actions region, left of the command palette ------
const header = shell.slice(shell.indexOf("<header"), shell.indexOf("</header>"));
const actions = header.indexOf("titlebar-actions");
const themeRoot = header.indexOf('id="titlebar-theme-menu"');
const themeBtn = header.indexOf('data-testid="titlebar-theme-toggle"');
const commandsBtn = header.indexOf('name="commands"');
const reloadBtn = header.indexOf("titlebar-reload-window");
const windowControls = header.indexOf("window-controls");

assert.ok(actions > 0, "titlebar actions region must exist");
assert.ok(themeRoot > actions, "theme menu lives inside the titlebar actions region");
assert.ok(themeBtn > themeRoot, "theme trigger is hosted by its own anchor");
assert.ok(
  themeBtn < commandsBtn,
  "theme trigger must sit left of the command palette button",
);
assert.ok(
  commandsBtn < reloadBtn && reloadBtn < windowControls,
  "existing order (commands → reload → caption buttons) must not be disturbed",
);
assert.ok(
  /<FluentIcon name="theme" size="sm" \/>/.test(header),
  "the trigger wears the dedicated `theme` glyph",
);
assert.ok(
  /aria-haspopup="menu"/.test(header) && /:aria-expanded="themeMenuOpen"/.test(header),
  "the trigger advertises its popover state",
);
assert.ok(
  /aria-label="t\('chrome\.themeSwitch'\)"/.test(header),
  "the trigger is labelled from i18n",
);

// --- menu: one radio row per theme, shared option labels --------------------
assert.ok(
  /v-for="option in UI_THEME_CHOICES"/.test(header),
  "menu rows come from the shared theme list (no hardcoded trio)",
);
assert.ok(
  /role="menuitemradio"/.test(header) && /:aria-checked="activeTheme === option"/.test(header),
  "menu rows are radio items bound to the applied theme",
);
assert.ok(
  /t\(uiThemeLabelKey\(option\)\)/.test(header),
  "row labels reuse the Settings theme option copy",
);
assert.ok(
  /@click="chooseTheme\(option\)"/.test(header),
  "choosing a row routes through the apply helper",
);
assert.ok(
  /class="places-popover fluent-surface titlebar-theme-popover"/.test(header),
  "menu reuses the Fluent popover surface",
);
assert.ok(
  /\.titlebar-theme-popover\s*\{[^}]*right:\s*0/.test(shell),
  "popover anchors to the right edge (caption side) so it cannot run off-window",
);

// --- dismissal: same lifecycle as the other chrome menus -------------------
const chromeMenus = shell.slice(
  shell.indexOf("function closeChromeMenus()"),
  shell.indexOf("function pathKey("),
);
assert.ok(
  chromeMenus.includes("closeThemeMenu()"),
  "Escape / chrome-wide close must also close the theme menu",
);
const pointerDown = shell.slice(
  shell.indexOf("function onDocumentPointerDown("),
  shell.indexOf("function registerShellShortcuts("),
);
assert.ok(
  pointerDown.includes("!themeMenuOpen.value"),
  "outside-click fast path must account for the theme menu",
);
assert.ok(
  pointerDown.includes('getElementById("titlebar-theme-menu")') &&
    pointerDown.includes("closeThemeMenu()"),
  "outside click must close the theme menu",
);
const keydown = shell.slice(
  shell.indexOf("function onGlobalKeydown("),
  shell.indexOf("function onDocumentPointerDown("),
);
assert.ok(
  keydown.includes("themeMenuOpen.value"),
  "Escape must be claimed while the theme menu is open",
);

// --- state: settings_set core.theme + re-apply chrome ---------------------
assert.ok(state.includes("export const UI_THEME_CHOICES"), "theme list is shared state");
assert.ok(
  /patch:\s*\{\s*"core\.theme":\s*theme\s*\}/.test(state),
  "the switcher writes the `core.theme` setting (no duplicate source of truth)",
);
assert.ok(
  state.includes("rememberSettingsDocument") &&
    state.includes("applyUiChromeFromValues"),
  "a switch must refresh the settings cache and re-apply the chrome tokens",
);
assert.ok(
  state.includes("export async function loadUiTheme") &&
    shell.includes("loadUiTheme()"),
  "opening the menu re-reads the applied theme (Settings may have changed it)",
);
assert.ok(
  /export function getUiTheme/.test(chrome),
  "uiChrome keeps owning the applied-theme read (used for the checkmark)",
);

// --- glyph: dedicated metaphor, not the accent-colour palette -------------
assert.ok(/^\s*theme: \{/m.test(glyphs), "`theme` glyph must exist");
assert.ok(
  /theme: \{[\s\S]*?svgOnly:\s*true/.test(glyphs),
  "`theme` has no Segoe counterpart: it must render the SVG",
);
const themeGlyph = glyphs.slice(glyphs.indexOf("  theme: {"), glyphs.indexOf("  density: {"));
const themeCodepoint = themeGlyph.match(/codepoint:\s*"([^"]+)"/)?.[1];
const colorCodepoint = glyphs
  .slice(glyphs.indexOf("  color: {"), glyphs.indexOf("  theme: {"))
  .match(/codepoint:\s*"([^"]+)"/)?.[1];
assert.ok(themeCodepoint && colorCodepoint, "codepoints must parse");
assert.notEqual(
  themeCodepoint,
  colorCodepoint,
  "theme must not reuse the `color` palette codepoint",
);
assert.ok(
  (themeGlyph.match(/"M[^"]+"/g) ?? []).length >= 2,
  "theme draws a ring + a half disc",
);

// --- i18n: one new key, existing option labels reused ---------------------
const flat = (obj, prefix = "", out = []) => {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) flat(value, path, out);
    else out.push(path);
  }
  return out;
};
for (const id of locales) {
  const keys = flat(catalogs[id]);
  assert.ok(keys.includes("chrome.themeSwitch"), `${id}: chrome.themeSwitch is missing`);
  for (const theme of ["light", "dark", "system"]) {
    assert.ok(
      keys.includes(`settings.fields.core.theme.options.${theme}`),
      `${id}: theme option label ${theme} is missing`,
    );
  }
}
assert.equal(catalogs.en.chrome.themeSwitch, "Theme");
assert.equal(catalogs["zh-CN"].chrome.themeSwitch, "主题");

console.log("titlebar theme switcher: ok (placement, menu, dismissal, settings write, i18n).");
