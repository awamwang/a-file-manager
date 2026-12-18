// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Gate for OS-level global shortcut registration (Command Panel toggle only).
 * Design: docs/superpowers/specs/2026-12-18-global-shortcut-registration-design.md §10
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");

const rustMod = read("src-tauri/src/shortcuts/global/mod.rs");
const rustLib = read("src-tauri/src/lib.rs");
const capabilities = read("src-tauri/capabilities/default.json");
const settings = read("src/views/SettingsView.vue");
const runtime = read("src/shortcuts/globalRuntime.ts");
const registry = read("src/shortcuts/registry.ts");
const shortcutRuntime = read("src/shortcuts/runtime.ts");
const shell = read("src/components/shell/AppShell.vue");
const tray = read("src-tauri/src/system_tray.rs");

// ---- FE <-> BE command name parity ----
const rustCommands = [...rustMod.matchAll(/#\[tauri::command\]\s*pub\s+async\s+fn\s+([a-z0-9_]+)/g)].map(
  (m) => m[1],
);
assert.ok(rustCommands.length >= 7, `expected >= 7 global shortcut commands, got ${rustCommands.length}`);
const feCommands = new Set([...runtime.matchAll(/invoke(?:<[^>]*>)?\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1]));
for (const name of rustCommands) {
  assert.ok(feCommands.has(name), `command ${name} is defined in Rust but never invoked by globalRuntime.ts`);
}
for (const name of feCommands) {
  assert.ok(rustCommands.includes(name), `globalRuntime.ts invokes ${name} which has no Rust command`);
}
const expectedCommands = [
  "global_shortcuts_get",
  "global_shortcuts_set",
  "global_shortcuts_cancel_verification",
  "global_shortcuts_test",
  "global_shortcuts_set_suspended",
  "global_shortcuts_retry",
  "global_shortcut_system_reserved",
];
for (const name of expectedCommands) {
  assert.ok(rustCommands.includes(name), `missing Rust command ${name}`);
  assert.ok(rustLib.includes(`shortcuts::global::${name}`), `${name} not registered in generate_handler`);
  assert.ok(feCommands.has(name), `${name} not wired from frontend`);
}

// ---- FE <-> BE event name parity ----
const rustEvents = new Set([...rustMod.matchAll(/"(global-shortcuts:\/\/[a-z-]+)"/g)].map((m) => m[1]));
const feEvents = new Set([...runtime.matchAll(/"(global-shortcuts:\/\/[a-z-]+)"/g)].map((m) => m[1]));
assert.deepEqual([...feEvents].sort(), [...rustEvents].sort(), "event name sets must match");
assert.deepEqual([...rustEvents].sort(), [
  "global-shortcuts://status",
  "global-shortcuts://triggered",
  "global-shortcuts://verification",
]);

// ---- plugin + state init ----
assert.ok(rustLib.includes(".plugin(shortcuts::global::build_plugin())"), "global shortcut plugin must be registered");
assert.ok(rustLib.includes("shortcuts::global::init_state(app.handle())"), "coordinator state must initialize in setup");
assert.ok(rustLib.includes("GlobalShortcutCoordinator"), "resume reconcile must reference the coordinator");
assert.ok(rustMod.includes("pub fn build_plugin"), "build_plugin missing");
assert.ok(rustMod.includes("pub fn init_state"), "init_state missing");
assert.ok(
  rustMod.includes('pub const GLOBAL_SHORTCUTS_FILE_NAME: &str = "global-shortcuts.json"'),
  "config file name drift",
);
assert.ok(rustMod.includes("pub const MAX_GLOBAL_BINDINGS: usize = 1"));
assert.ok(rustMod.includes("pub const VERIFICATION_TIMEOUT_MS: u64 = 15_000"));
assert.ok(rustMod.includes('pub const GLOBAL_ACTION_ID: &str = "commandPanel.toggle"'));

// WebView must NOT be granted global-shortcut plugin permissions (Rust owns registration).
assert.ok(
  !/global-shortcut:/.test(capabilities),
  "capabilities must not expose global-shortcut:allow-* to the WebView",
);
assert.ok(!capabilities.includes('"global-shortcut"'), "global-shortcut plugin permission leaked into capabilities");

// ---- only the Command Panel toggle is global-capable; no seeded default ----
assert.ok(
  registry.includes('globalCapable: primary.id === "commandPanel.toggle"'),
  "only commandPanel.toggle may be globalCapable",
);
assert.equal(
  (registry.match(/globalCapable\s*:/g) ?? []).length,
  1,
  "exactly one globalCapable declaration expected",
);
assert.ok(!registry.includes("globalSearchGlobal"), "no seeded global shortcut definition allowed");

// ---- front-end wiring ----
assert.ok(shell.includes("initGlobalShortcutRuntime()"), "AppShell must init the global runtime");
assert.ok(shell.includes("disposeGlobalShortcutRuntime()"), "AppShell must dispose the global runtime");
assert.ok(
  shortcutRuntime.includes("activeGlobalChordKeys"),
  "DOM dispatch must exclude chords owned by an active global binding",
);
assert.ok(shortcutRuntime.includes("triggerShortcutAction"), "global runtime needs a programmatic handler trigger");

// Settings: per-action dialog, suspend while recording, verification overlay, test button
assert.ok(settings.includes('data-testid="global-shortcut-dialog"'), "global shortcut dialog missing");
assert.ok(settings.includes("globalDialogOpen"), "global shortcut dialog open state missing");
assert.ok(settings.includes("setGlobalShortcutSuspended(true)"), "recorder must suspend global hotkeys");
assert.ok(settings.includes("setGlobalShortcutSuspended(false)"), "recorder must resume global hotkeys");
assert.ok(settings.includes("global-verify-dialog"), "macOS press-test overlay missing");
assert.ok(settings.includes("cancelGlobalVerification"), "verification cancel wired missing");
assert.ok(settings.includes("testGlobalShortcut"), "manual test action missing");
assert.ok(settings.includes("retryGlobalShortcuts"), "retry action missing");
assert.ok(settings.includes("withGlobalBindingBadges"), "action rows must show the global badge");
assert.ok(settings.includes("validateGlobalChord"), "global validation must guard recording");
assert.ok(settings.includes("globalSupported"), "unsupported platform hint missing");
assert.ok(
  !settings.includes('data-testid="global-shortcuts-section"'),
  "standalone global shortcut section must be removed",
);

// The per-action "set global shortcut" button only renders on the global-capable row.
assert.ok(
  /v-if="row\.id === GLOBAL_ACTION_ID && globalShortcutCapable"[\s\S]{0,400}openGlobalDialog/.test(settings),
  "global settings button must only render on the command-panel toggle row",
);

// macOS activation for foreground bring-up in the shared show window path
assert.ok(tray.includes("macos_activate_app"), "show_main_window must activate the app on macOS");
assert.ok(
  read("src-tauri/src/shortcuts/global/platform.rs").includes("macos_activate_app"),
  "platform module must define the macOS activation helper",
);

// ---- i18n: every locale has the shortcuts.global block ----
const locales = readdirSync(join(root, "src/i18n/locales")).filter((file) => file.endsWith(".json"));
assert.ok(locales.length >= 6, "expected 6 locale files");
const keySets = [];
for (const file of locales) {
  const json = JSON.parse(read(`src/i18n/locales/${file}`));
  const block = json.shortcuts?.global;
  assert.ok(block && typeof block === "object", `${file}: shortcuts.global missing`);
  keySets.push({ file, keys: Object.keys(block).sort() });
}
for (const { file, keys } of keySets.slice(1)) {
  assert.deepEqual(keys, keySets[0].keys, `${file}: shortcuts.global keys differ from ${keySets[0].file}`);
}
for (const key of [
  "title",
  "meta",
  "empty",
  "add",
  "recording",
  "cancel",
  "badge",
  "globalToggle",
  "enable",
  "changeChord",
  "test",
  "retry",
  "remove",
  "saved",
  "disabled",
  "macosSharedWarning",
  "unsupportedPlatform",
  "settingsButton",
  "close",
  "statusActive",
  "statusVerifying",
  "statusConflict",
  "statusInvalid",
  "statusUnsupported",
  "statusError",
  "statusDisabled",
  "verifyTitle",
  "verifyHint",
  "verifyCountdown",
  "verifyCancel",
  "verifySuccess",
  "verifyTimeout",
  "errNotCapable",
  "errModifierRequired",
  "errReserved",
  "errKeyUnsupported",
  "errSystemReserved",
  "errConflict",
  "errDuplicateGlobal",
  "errInvalid",
  "errOccupied",
]) {
  assert.ok(keySets[0].keys.includes(key), `shortcuts.global.${key} missing`);
}

// ---- pure checks ----
const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/global-shortcut-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
console.log("check-global-shortcuts: OK");
