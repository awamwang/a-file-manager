// SPDX-License-Identifier: GPL-3.0-or-later
// Command Panel unit smoke (AIA-27): fuzzy filter + registry shape + shortcut helper.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runner = join(root, "scripts", "command-panel-checks.ts");

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", runner],
  { cwd: root, encoding: "utf8" },
);

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

// ⌘+Enter on macOS must reach the same alternate action as Ctrl+Enter on
// Windows; pass the host's primary modifier through the pure helper.
const panel = readFileSync(join(root, "src/components/command/CommandPanel.vue"), "utf8");
assert.ok(
  panel.includes("isAlternateActivate(event, getCachedPlatformCapabilities().primaryModifier)"),
  "Enter must resolve the alternate modifier from platform capabilities",
);
assert.ok(!panel.includes("onEnter(event.ctrlKey)"), "Ctrl-only Enter is a regression");
