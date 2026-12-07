// SPDX-License-Identifier: GPL-3.0-or-later
// Run via: node --experimental-strip-types scripts/fluent-icon-checks.ts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_ICONS,
  capabilityIconForPack,
  capabilityIconForSection,
} from "../src/components/extensions/capabilityIcons.ts";
import {
  FLUENT_GLYPHS,
  NAV_ICON_BY_ID,
  SETTINGS_ICON_BY_KEY,
  commandGroupIcon,
  entryKindIcon,
  settingsIconForKey,
  type FluentGlyphId,
} from "../src/components/icons/glyphs.ts";

const ids = Object.keys(FLUENT_GLYPHS) as FluentGlyphId[];
assert.ok(ids.length >= 20, "expected a useful glyph catalog");

for (const id of ids) {
  const glyph = FLUENT_GLYPHS[id];
  assert.equal(typeof glyph.codepoint, "string");
  assert.ok(glyph.codepoint.length >= 1, `${id} missing codepoint`);
  assert.ok(Array.isArray(glyph.paths) && glyph.paths.length >= 1, `${id} missing svg paths`);
}

for (const nav of [
  "navigator",
  "discovery",
  "providers",
  "work-groups",
  "projects",
  "ai",
  "extensions",
  "settings",
  "health",
]) {
  assert.ok(NAV_ICON_BY_ID[nav], `missing nav icon ${nav}`);
  assert.ok(FLUENT_GLYPHS[NAV_ICON_BY_ID[nav]], `nav icon ${nav} not in catalog`);
}

for (const key of Object.keys(SETTINGS_ICON_BY_KEY)) {
  assert.ok(FLUENT_GLYPHS[SETTINGS_ICON_BY_KEY[key]], `settings icon ${key} missing glyph`);
}

assert.equal(settingsIconForKey("core.language"), "globe");
assert.equal(settingsIconForKey("unknown.setting"), "settings");
assert.equal(entryKindIcon(true), "folder");
assert.equal(entryKindIcon(false), "document");
assert.equal(commandGroupIcon("Navigate"), "folderOpen");
assert.equal(commandGroupIcon("View"), "view");
assert.equal(commandGroupIcon("Actions"), "flash");

// FIL-31: pin / list / eye metaphors stay visually distinct in the catalog.
assert.ok(FLUENT_GLYPHS.pin);
assert.ok(FLUENT_GLYPHS.star);
assert.ok(FLUENT_GLYPHS.list);
assert.ok(FLUENT_GLYPHS.eye);
assert.ok(FLUENT_GLYPHS.eyeOff);
assert.notEqual(FLUENT_GLYPHS.pin.codepoint, FLUENT_GLYPHS.star.codepoint);
assert.notEqual(FLUENT_GLYPHS.list.codepoint, FLUENT_GLYPHS.eye.codepoint);
assert.notEqual(FLUENT_GLYPHS.list.codepoint, FLUENT_GLYPHS.eyeOff.codepoint);
assert.notEqual(FLUENT_GLYPHS.eye.codepoint, FLUENT_GLYPHS.eyeOff.codepoint);
assert.equal(FLUENT_GLYPHS.pin.codepoint, "\uE718");
assert.equal(FLUENT_GLYPHS.list.codepoint, "\uEA37");
assert.equal(FLUENT_GLYPHS.eye.codepoint, "\uE7B3");
assert.equal(FLUENT_GLYPHS.eyeOff.codepoint, "\uE894");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iconVue = readFileSync(join(root, "src/components/icons/FluentIcon.vue"), "utf8");
assert.ok(iconVue.includes("Segoe Fluent Icons"));
assert.ok(iconVue.includes("forceSvg"));
assert.ok(iconVue.includes("fluent-icon__svg"));

const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
assert.ok(shell.includes("FluentIcon"));
assert.ok(shell.includes("sidenav-item--active::before") || shell.includes("stroke-accent-soft"));
assert.ok(shell.includes('name="back"'));
assert.ok(shell.includes('name="minimize"'));
assert.ok(!/win-btn[\s\S]*?[─□✕❐]/.test(shell.replace(/<!--[\s\S]*?-->/g, "")), "caption still uses ASCII glyphs");

// The toolbar button and the panel section it opens must agree (same rule as
// the extension capability cards): one glyph per concept.
const panel = readFileSync(join(root, "src/components/navigator/PropertiesPanel.vue"), "utf8");
const panelViewTitle = panel.slice(
  panel.indexOf('class="props-view-title"'),
  panel.indexOf("</h3>", panel.indexOf('class="props-view-title"')),
);
assert.ok(
  panelViewTitle.includes('name="tune"'),
  "the view-config section title wears the same glyph as its toolbar button",
);

const settings = readFileSync(join(root, "src/views/SettingsView.vue"), "utf8");
assert.ok(settings.includes("settings-layout"));
assert.ok(settings.includes("settingsIconForKey"));
assert.ok(settings.includes("fluent-icon-wash"));
assert.ok(settings.includes("tier-nav"));

// --- toolbar: "view settings" gets its own metaphor; save rows use the floppy ---
assert.equal(FLUENT_GLYPHS.save.codepoint, "\uE74E");
assert.ok(!FLUENT_GLYPHS.save.svgOnly, "save maps to a real Segoe Save codepoint");
assert.ok(FLUENT_GLYPHS.tune.svgOnly, "tune is an AFM-drawn metaphor (no Segoe glyph)");
assert.notEqual(FLUENT_GLYPHS.tune.codepoint, FLUENT_GLYPHS.density.codepoint);
assert.notEqual(FLUENT_GLYPHS.tune.codepoint, FLUENT_GLYPHS.sort.codepoint);
assert.notEqual(FLUENT_GLYPHS.tune.codepoint, FLUENT_GLYPHS.filter.codepoint);
assert.notEqual(FLUENT_GLYPHS.tune.codepoint, FLUENT_GLYPHS.group.codepoint);
// The view-settings button must not fall back to the global gear: that gear is
// the Settings page metaphor and reads as "app settings" in a file toolbar.
assert.ok(shell.includes('<FluentIcon name="tune" size="sm" />'), "view-settings uses the slider glyph");
assert.equal(
  shell.split('<FluentIcon name="save" size="sm" />').length - 1,
  4,
  "every save-view row (sort/group/view/filter) uses the floppy, not the checkmark",
);
assert.ok(
  !/onSaveCurrentFolderView[\s\S]{0,120}name="check"/.test(shell),
  "the save row is no longer marked with a checkmark",
);

// --- extensions: Overview cards and section nav read the SAME table ---
assert.ok(CAPABILITY_ICONS.length >= 3, "three capability backends are mapped");
for (const cap of CAPABILITY_ICONS) {
  assert.ok(FLUENT_GLYPHS[cap.icon], `${cap.packId} points at a real glyph`);
  assert.equal(
    capabilityIconForPack(cap.packId),
    capabilityIconForSection(cap.sectionId),
    `${cap.packId} shows the same glyph in Overview and in its own section`,
  );
}
assert.equal(capabilityIconForPack("awam.unknown"), "puzzle", "unknown pack falls back to the puzzle");
assert.equal(capabilityIconForSection("unknown"), "puzzle");

const overview = readFileSync(
  join(root, "src/components/extensions/ExtensionsDashboardSection.vue"),
  "utf8",
);
assert.ok(
  overview.includes("capabilityIconForPack(cap.packId)"),
  "Dashboard resolves the card glyph from the shared table",
);
assert.ok(
  !/icon: "(cloud|search|flash)"/.test(overview),
  "Dashboard no longer hardcodes a per-card glyph",
);

const extensionsView = readFileSync(join(root, "src/views/ExtensionsView.vue"), "utf8");
assert.ok(
  extensionsView.includes('capabilityIconForSection("config")') &&
    extensionsView.includes('capabilityIconForSection("providers")'),
  "static capability sections borrow the capability glyph",
);
assert.ok(
  extensionsView.includes("capabilityIconForSection(ps.id)"),
  "Pack-contributed sections (tool runtime) borrow the capability glyph too",
);

console.log(`fluent-icon-checks: ok (${ids.length} glyphs)`);
