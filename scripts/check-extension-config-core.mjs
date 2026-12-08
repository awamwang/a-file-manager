// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展配置 save/restart 单一实现：core（纯）+ persist（IPC）由宿主 facade 与 webview shim 共用。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/extension-config-core-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "extension-config-core behavior checks failed");

const core = read("src/state/extensionConfigCore.ts");
assert.ok(core.includes("export function normalizeForSave"), "core owns normalizeForSave");
assert.ok(core.includes("export function diffChangedKeys"), "core owns diffChangedKeys");
assert.ok(core.includes("export function groupConfigRows"), "core owns groupConfigRows");
assert.ok(!core.includes("invoke("), "core must stay pure");
assert.ok(!core.includes("featurePack/contributions"), "core must not import contributions");

const persist = read("src/state/extensionConfigPersist.ts");
assert.ok(persist.includes("export async function saveConfig"), "persist owns saveConfig");
assert.ok(persist.includes("export async function restartManagedPack"), "persist owns restart");
assert.ok(persist.includes("extensionConfigCore"), "persist uses core");
assert.ok(!persist.includes("featurePack/contributions"), "persist must not import contributions");
assert.ok(persist.includes("settingsHydrate"), "persist uses settingsHydrate");

const host = read("src/state/extensionConfig.ts");
assert.ok(host.includes("extensionConfigCore"), "host facade re-exports core");
assert.ok(host.includes("extensionConfigPersist"), "host facade re-exports persist");
assert.ok(host.includes("featurePack/contributions"), "host still sources declarations from contributions");
assert.ok(!host.includes("function normalizeForSave"), "host must not redefine normalizeForSave");
assert.ok(!host.includes("async function saveConfig"), "host must not redefine saveConfig");

const shim = read("src/webview/shims/extensionConfig.ts");
assert.ok(shim.includes("extensionConfigCore"), "shim re-exports core");
assert.ok(shim.includes("extensionConfigPersist"), "shim re-exports persist");
assert.ok(shim.includes("export const configExtras"), "shim keeps local configExtras ref");
assert.ok(
  !/from\s+["'][^"']*featurePack\/contributions/.test(shim),
  "shim must not import contributions",
);
assert.ok(!shim.includes("function normalizeForSave"), "shim must not redefine normalizeForSave");
assert.ok(!shim.includes("async function saveConfig"), "shim must not redefine saveConfig");
assert.ok(!shim.includes("async function restartManagedPack"), "shim must not redefine restart");

const vite = read("vite.webview.config.ts");
assert.ok(
  vite.includes('["state/extensionConfig"') || vite.includes('["state/extensionConfig",'),
  "webview build still aliases host extensionConfig to shim",
);

console.log("check-extension-config-core: ok");
