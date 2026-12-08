// SPDX-License-Identifier: GPL-3.0-or-later
// 扩展贡献入口解析：纯函数 module + 消费方委托针脚。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const entry = read("src/state/featurePack/contributionEntry.ts");
const contributions = read("src/state/featurePack/contributions.ts");
const extensionsView = read("src/views/ExtensionsView.vue");

assert.ok(
  entry.includes("export function parseWebviewEntry") &&
    entry.includes("export function resolvePackPageEntry") &&
    entry.includes("export function isPackPageEntry") &&
    entry.includes("export function hasAddressablePackSection") &&
    entry.includes("TOOL_RUNTIME_SECTION_ID") &&
    entry.includes('WEBVIEW_ENTRY_PREFIX = "webview:"'),
  "contributionEntry must own webview:/builtin: resolution + addressable section predicate",
);
assert.ok(!entry.includes("invoke("), "contributionEntry must stay pure (no invoke)");
assert.ok(!entry.includes(".value"), "contributionEntry must stay pure (no refs)");

assert.ok(
  contributions.includes('from "./contributionEntry.ts"') &&
    contributions.includes("entryIsPackPage"),
  "contributions.ts must delegate pack-page entry checks to contributionEntry",
);
assert.ok(
  !contributions.includes('entry.startsWith("webview:")'),
  "contributions.ts must not re-parse webview: inline",
);

assert.ok(
  extensionsView.includes("contributionEntry.ts") &&
    extensionsView.includes("parseWebviewEntry") &&
    extensionsView.includes("formatWebviewEntry"),
  "ExtensionsView must resolve webview section entries via contributionEntry",
);
assert.ok(
  !extensionsView.includes("function parseWebviewEntry"),
  "ExtensionsView must not redefine parseWebviewEntry locally",
);

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/contribution-entry-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "contribution-entry behavior checks failed");

console.log("contribution-entry OK: pure resolver + FE delegation.");
