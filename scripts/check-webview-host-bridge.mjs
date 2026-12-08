// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const bridge = read("src/webview/hostBridge.ts");
const webview = read("src/components/extensions/ExtensionWebview.vue");

assert.ok(
  bridge.includes("export function isCommandAllowed") &&
    bridge.includes("export function buildInitMessage") &&
    bridge.includes("export function normalizeAssetSrc"),
  "hostBridge must own command allow + init + asset URL helpers",
);
assert.ok(!bridge.includes("invoke("), "hostBridge must stay pure (no Tauri invoke)");
assert.ok(!bridge.includes(".value"), "hostBridge must stay pure (no refs)");

assert.ok(
  webview.includes("hostBridge") && webview.includes("isCommandAllowed"),
  "ExtensionWebview must delegate allow-checks to hostBridge",
);
assert.ok(
  webview.includes('from "../../state/extensionConfig"') &&
    !webview.includes('from "../../state/featurePack/contributions"'),
  "ExtensionWebview must read config via extensionConfig facade only",
);
assert.ok(
  webview.includes('"afm:init"') || webview.includes("buildInitMessage"),
  "ExtensionWebview must still send afm:init (via builder)",
);
assert.ok(
  webview.includes('sandbox="allow-scripts') && webview.includes('@load="sendInit"'),
  "sandbox iframe + load→init wiring must remain",
);
assert.ok(
  webview.indexOf('window.addEventListener("message", onMessage)') <
    webview.indexOf("onMounted(() => {"),
  "the message listener must be registered before onMounted to not miss afm:ready",
);

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/webview-host-bridge-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "webview-host-bridge behavior checks failed");

console.log("webview-host-bridge OK: pure hostBridge + ExtensionWebview delegation.");
