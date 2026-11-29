// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * WebView2 browser accelerator keys — root-disable wiring gate (ADR 0025).
 *
 * Bug class: an unbound browser chord leaks into WebView2 browser UI — Ctrl+F
 * opened the WebView find bar, and the same held for Ctrl+P print, Ctrl+R/F5
 * reload, Ctrl+Plus/Minus zoom, F12/Ctrl+Shift+C DevTools. Tauri 2 has no
 * config surface for wry's `with_browser_accelerator_keys`, so the approved
 * root fix disables `ICoreWebView2Settings3::AreBrowserAcceleratorKeysEnabled`
 * at startup, then binds the wanted chords in the shortcut registry and
 * re-wires debug F12 / Ctrl+Shift+I through the `open_devtools` command.
 *
 * Pins, statically and offline:
 *   1. backend: the webview_accelerators module exists, flips the settings3
 *      switch inside `with_webview`, and is called from the tauri setup hook;
 *      webview2-com is a declared Windows dependency;
 *   2. FE↔BE name parity for the devtools command: `invoke("open_devtools")`
 *      in AppShell resolves to the `open_devtools` command registered in
 *      lib.rs's invoke_handler (exact-name rule);
 *   3. the freed chords are bound in the registry (dispatch behavior itself
 *      is covered by shortcut-checks.ts via test:shortcuts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

// --- 1. backend root switch --------------------------------------------------
const accel = read("src-tauri/src/webview_accelerators.rs");
assert.ok(
  accel.includes("SetAreBrowserAcceleratorKeysEnabled(false)"),
  "webview_accelerators.rs must disable AreBrowserAcceleratorKeysEnabled",
);
assert.ok(
  accel.includes("ICoreWebView2Settings3"),
  "the switch must go through the settings3 COM interface",
);
assert.ok(
  accel.includes("with_webview"),
  "the switch must run inside with_webview on the live webview",
);

const lib = read("src-tauri/src/lib.rs");
assert.ok(lib.includes("mod webview_accelerators;"), "module declared in lib.rs");
assert.ok(
  lib.includes("webview_accelerators::disable_browser_accelerator_keys"),
  "tauri setup must call the root disable",
);
assert.ok(
  /open_devtools,/.test(lib),
  "open_devtools command registered in generate_handler!",
);

const cargo = read("src-tauri/Cargo.toml");
assert.ok(
  /webview2-com\s*=\s*"0\.39"/.test(cargo),
  "webview2-com direct dependency (same 0.39 tree wry 0.57 locks)",
);

// --- 2. FE↔BE devtools parity (exact-name rule) --------------------------------
const shell = read("src/components/shell/AppShell.vue");
assert.ok(
  shell.includes('invoke("open_devtools")'),
  "AppShell must invoke the open_devtools command",
);
assert.ok(
  shell.includes("import.meta.env.DEV"),
  "the devtools re-wire must stay dev-only",
);
assert.ok(
  shell.includes('"F12"'),
  "F12 must stay reachable in debug builds",
);

// --- 3. freed chords land in the registry --------------------------------------
const registry = read("src/shortcuts/registry.ts");
assert.ok(
  registry.includes('id: "navigator.folderSearchCtrlF"'),
  "Ctrl+F must alias the folder-search action",
);
assert.ok(
  registry.includes('chord: { ctrl: true, key: "f" }'),
  "Ctrl+F chord declared",
);
assert.ok(
  registry.includes('id: "navigator.refreshCtrlR"'),
  "Ctrl+R must alias the refresh action",
);
assert.ok(
  registry.includes('chord: { ctrl: true, key: "r" }'),
  "Ctrl+R chord declared",
);

console.log(
  "webview-accelerators checks OK (root switch wired; F12 dev rewiring parity; freed chords bound).",
);
