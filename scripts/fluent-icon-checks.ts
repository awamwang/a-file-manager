// SPDX-License-Identifier: GPL-3.0-or-later
// Run via: node --experimental-strip-types scripts/fluent-icon-checks.ts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_ICONS,
  capabilityIconForPack,
  capabilityIconForSection,
  capabilitySectionIds,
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
// Segoe U+E894 paints an X/cross — the off state must paint the SVG eye-with-slash.
assert.equal(FLUENT_GLYPHS.eyeOff.svgOnly, true);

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
// 分区表先解析出来：下面既要用它校验 capability 表里声明的 sectionIds 是否还活着，
// 也要用它区分「静态分区」与「pack 自带页」。
const extensionsView = readFileSync(join(root, "src/views/ExtensionsView.vue"), "utf8");
const staticStart = extensionsView.indexOf("const STATIC_SECTIONS");
assert.ok(staticStart >= 0, "ExtensionsView must declare STATIC_SECTIONS");
const staticEnd = extensionsView.indexOf("\n];", staticStart);
assert.ok(staticEnd > staticStart, "STATIC_SECTIONS literal must be locatable");
const staticBlock = extensionsView.slice(staticStart, staticEnd);
const staticIds = [...staticBlock.matchAll(/\bid:\s*"([^"]+)"/g)].map((m) => m[1]);
assert.ok(staticIds.length >= 2, "STATIC_SECTIONS ids must parse");

// Pack manifests declare their own Extensions pages (`extensionsSections[].id`).
// A capability may only claim a section id that exists in one of the two places.
const packSectionIds = new Map<string, string[]>();
for (const dirent of readdirSync(join(root, "packs"), { withFileTypes: true })) {
  if (!dirent.isDirectory() || dirent.name.startsWith("_")) continue;
  let manifest: {
    id?: string;
    contributions?: { extensionsSections?: { id?: string }[] };
    extensionsSections?: { id?: string }[];
  };
  try {
    manifest = JSON.parse(readFileSync(join(root, "packs", dirent.name, "pack.json"), "utf8"));
  } catch {
    continue; // no manifest / not JSON: not a pack we can reason about
  }
  if (typeof manifest.id !== "string") continue;
  const declared = manifest.contributions?.extensionsSections ?? manifest.extensionsSections ?? [];
  packSectionIds.set(
    manifest.id,
    declared
      .map((s) => s.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
}
const knownSectionIds = new Set([...staticIds, ...packSectionIds.values()].flat());

assert.ok(CAPABILITY_ICONS.length >= 3, "three capability backends are mapped");
const sectionOwner = new Map<string, string>();
for (const cap of CAPABILITY_ICONS) {
  assert.ok(FLUENT_GLYPHS[cap.icon], `${cap.packId} points at a real glyph`);
  assert.equal(
    capabilityIconForPack(cap.packId),
    cap.icon,
    `${cap.packId} resolves its own Overview glyph`,
  );
  for (const sectionId of cap.sectionIds ?? []) {
    // 21040e8 之后 `config` 分区已下线，任何指过去的 sectionId 都是死映射。
    assert.ok(
      knownSectionIds.has(sectionId),
      `${cap.packId} claims section "${sectionId}" but no STATIC_SECTIONS entry or pack manifest declares it (dead mapping)`,
    );
    assert.equal(
      sectionOwner.get(sectionId),
      undefined,
      `section "${sectionId}" is claimed twice (${sectionOwner.get(sectionId)} and ${cap.packId}) — one section wears one glyph`,
    );
    sectionOwner.set(sectionId, cap.packId);
    assert.equal(
      capabilityIconForSection(sectionId),
      cap.icon,
      `${cap.packId} shows the same glyph in Overview and in section "${sectionId}"`,
    );
  }
}

// 反向：capability pack 自带页必须被自己认领，否则卡片说 bookOpen、落地页说 puzzle。
for (const [packId, sectionIds] of packSectionIds) {
  const cap = CAPABILITY_ICONS.find((c) => c.packId === packId);
  if (!cap) continue;
  for (const sectionId of sectionIds) {
    assert.ok(
      (cap.sectionIds ?? []).includes(sectionId),
      `${packId} ships Extensions page "${sectionId}" but the capability table does not claim it — the page falls back to the puzzle while the Overview card shows ${cap.icon}`,
    );
  }
}

assert.equal(capabilityIconForPack("awam.unknown"), "puzzle", "unknown pack falls back to the puzzle");
assert.equal(capabilityIconForSection("unknown"), "puzzle");

// Providers 页的「完整配置在自带页」条幅靠这张表取入口：能力表必须同时给出
// providers 与那个自带页。少了后者，条幅永远不渲染（用户找不到实例安装/启停）。
const providerCapSections = capabilitySectionIds("providers");
assert.ok(
  providerCapSections.includes("providers"),
  "the capability behind Providers must claim providers itself",
);
assert.ok(
  providerCapSections.filter((id) => id !== "providers" && knownSectionIds.has(id)).length >= 1,
  "the Providers capability must expose its own page (Resource Gateway), else the note to it never renders",
);
assert.equal(capabilitySectionIds("unknown").length, 0, "unknown section belongs to no capability");

const providersView = readFileSync(join(root, "src/views/ProvidersView.vue"), "utf8");
assert.ok(
  providersView.includes('capabilitySectionIds("providers")'),
  "Providers must derive the pack-page link from the capability table (no hardcoded pack id)",
);
assert.ok(
  providersView.includes("providers.packPageHint") && providersView.includes("providers.packPageOpen"),
  "Providers must render the localized pack-page note",
);
assert.ok(
  providersView.includes("`/extensions/${sectionId}`"),
  "the note must navigate by section id, so it survives a page rename",
);
assert.ok(
  !/extensions\/file-gateway/.test(providersView),
  "Providers must not hardcode the file-gateway route",
);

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

// --- extensions nav: static sections resolve capability glyphs from the table ---
// 不钉具体分区名（21040e8 下线了 config 分区，字符串断言就空转成红项），改钉不变量：
// 凡是 capability 绑定的静态分区，图标必须来自 capabilityIconForSection()；其余分区
// 的字面量必须是目录里真实存在的 glyph，且不得硬编码 capability 图标。
const capabilityBackedStatic = staticIds.filter((id) => sectionOwner.has(id));
assert.ok(
  capabilityBackedStatic.length >= 1,
  "at least one static section must be capability-backed (Providers), else this check is vacuous",
);
for (const id of capabilityBackedStatic) {
  assert.ok(
    staticBlock.includes(`capabilityIconForSection("${id}")`),
    `${id} is capability-backed: its nav icon must come from the capability table`,
  );
}
for (const match of staticBlock.matchAll(/icon:\s*"([A-Za-z]+)"/g)) {
  assert.ok(FLUENT_GLYPHS[match[1] as FluentGlyphId], `static section uses unknown glyph ${match[1]}`);
}
for (const cap of CAPABILITY_ICONS) {
  assert.ok(
    !staticBlock.includes(`icon: "${cap.icon}"`),
    `static section must not hardcode ${cap.icon} — capability glyphs come from the table (${cap.packId})`,
  );
}
assert.ok(
  extensionsView.includes("capabilityIconForSection(ps.id)"),
  "Pack-contributed sections (tool runtime / ditto) borrow the capability glyph too",
);

// 合并后的落点是 Packs 的行（Dashboard 卡片唯一入口跳这里），所以卡片图标与行图标
// 必须同源，否则用户点 bookOpen 落到 library —— ADR-0023 的 one-glyph-per-capability。
const packsSection = readFileSync(
  join(root, "src/components/extensions/ExtensionsPacksSection.vue"),
  "utf8",
);
assert.ok(
  packsSection.includes("capabilityIconForPack(row.id)"),
  "Packs rows resolve their glyph from the same table as the Dashboard cards",
);

console.log(`fluent-icon-checks: ok (${ids.length} glyphs)`);
