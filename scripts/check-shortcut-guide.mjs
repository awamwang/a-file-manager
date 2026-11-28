// SPDX-License-Identifier: GPL-3.0-or-later
// Shortcut guide (ADR 0034): hold Ctrl → digit badges on navigator tabs
// (covering the close icon), hold Alt → the work-group menu opens after a
// 500ms anti-misfire delay with digit badges on its items. The decision core
// is a pure module (src/shortcuts/guideCore.ts); this gate pins the contract,
// the wiring and the master switch, then spawns the behavioral unit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pure = read("src/shortcuts/guideCore.ts");
const shell = read("src/components/shell/AppShell.vue");
const settings = read("src/views/SettingsView.vue");
const state = read("src/state/shortcutGuide/index.ts");
const applySession = read("src/state/applySessionSettings.ts");
const fields = read("src/i18n/settingsFields.ts");
const uiHidden = read("src/state/settingsUi.ts");
const pkg = read("package.json");

// The core stays pure: no Vue reactivity / Tauri invoke inside the module.
assert.ok(!pure.includes("vue"), "guideCore must not import vue (stays pure)");
assert.ok(!pure.includes("invoke"), "guideCore must not call invoke (stays pure)");
assert.ok(
  pure.includes("export function guideBadgeForChordKey") &&
    pure.includes("export function createGuideHoldController"),
  "badge derivation + hold-reveal must be exported",
);

// State ref + cold-start apply wiring.
assert.ok(
  state.includes("shortcutGuideEnabled = ref(true)") &&
    state.includes("applyShortcutGuideFromValues"),
  "the guide master switch must be a session ref with a sync apply fn",
);
assert.ok(
  applySession.includes("applyShortcutGuideFromValues(values)"),
  "cold-start session settings must apply the guide switch",
);
assert.ok(
  settings.includes("applyShortcutGuideFromValues(document.value.values)"),
  "settings writes must re-apply the guide switch live",
);

// Shell wiring: gate on route + switch, controller, badges on tabs and WG items.
assert.ok(
  shell.includes("onGuideKeydown") &&
    shell.includes("shortcutGuideEnabled.value || !isNavigatorRoute.value"),
  "AppShell must gate guide keydown on the master switch and navigator route",
);
assert.ok(
  shell.includes("revealDelayMs: 500"),
  "the Alt reveal delay must be 500ms",
);
assert.ok(
  shell.includes("tabGuideBadge(tab.groupIndex)") &&
    shell.includes("class=\"tab-guide-badge\""),
  "tab rows must render the Ctrl guide badge",
);
assert.ok(
  shell.includes("workGroupGuideBadge(group)") &&
    shell.includes("class=\"wg-guide-badge\""),
  "work-group items must render the Alt guide badge",
);
assert.ok(
  shell.includes(".tab--guide .tab-close") &&
    shell.includes("visibility: hidden"),
  "the guide badge must cover the tab close icon",
);
assert.ok(
  shell.includes("workGroupGuideOpen") && shell.includes("closeWorkGroupMenu()"),
  "Alt-opened menu must be closed by the controller on Alt release",
);

// Phase 2: highlight-state anchors show key-name chips while the modifier is held.
assert.ok(
  shell.includes("guideHighlightForActionIds") && shell.includes("function guideHighlight("),
  "AppShell must resolve highlight labels through the pure helper",
);
for (const anchor of [
  "guideHighlight('navigator.back')",
  "guideHighlight('navigator.forward')",
  "guideHighlight('navigator.goUp')",
  "guideHighlight('chrome.focusAddress', 'chrome.focusAddressAltD')",
  "guideHighlight('navigator.folderSearch')",
  "guideHighlight('navigator.newTab')",
]) {
  assert.ok(shell.includes(anchor), `missing highlight anchor: ${anchor}`);
}
assert.ok(
  shell.includes(".guide-highlight-badge") && shell.includes(".guide-anchor"),
  "highlight chip + anchor styles must exist",
);
assert.ok(
  pure.includes("export function guideHighlightForActionIds"),
  "the highlight resolver must live in the pure core",
);

// Settings page: master switch at the top of the Shortcuts section.
assert.ok(
  settings.includes("shortcut-guide-toggle") &&
    settings.includes("onBooleanChange('power.shortcutGuideEnabled'"),
  "the Shortcuts panel must render the guide master switch",
);

// Schema registration: manifest + hidden-from-generic-lists + gate chain entry.
assert.ok(
  fields.includes('"power.shortcutGuideEnabled"'),
  "settingsFields must list the new schema key",
);
assert.ok(
  uiHidden.includes('"power.shortcutGuideEnabled"'),
  "the key must be hidden from generic settings lists (rendered in Shortcuts)",
);
assert.ok(pkg.includes('"test:shortcut-guide"'));

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/shortcut-guide-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "shortcut-guide behavior checks failed");

console.log("shortcut-guide OK: hold-reveal core + shell wiring + master switch + gate chain.");
