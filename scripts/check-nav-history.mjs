// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const registry = readFileSync(join(root, "src/shortcuts/registry.ts"), "utf8");
const en = JSON.parse(readFileSync(join(root, "src/i18n/locales/en.json"), "utf8"));

assert.ok(
  shell.includes("buildNavigatorBreadcrumbs") || shell.includes("buildBreadcrumbs"),
);
assert.ok(shell.includes("onGoBack"));
assert.ok(shell.includes("onGoForward"));
assert.ok(
  /class\s*=\s*["'][^"']*\bbreadcrumbs\b[^"']*["']/.test(shell),
  "shell must render the breadcrumbs container",
);
assert.ok(shell.includes("canGoBack"));
assert.ok(!/toolbar-btn[\s\S]{0,80}historyLater/.test(shell));
assert.ok(registry.includes('id: "navigator.back"'));
assert.ok(registry.includes('id: "navigator.forward"'));
assert.ok(registry.includes('id: "navigator.backCtrlAlt"'));
assert.ok(registry.includes('id: "navigator.forwardCtrlAlt"'));
assert.ok(registry.includes('id: "navigator.backBrowser"'));
assert.ok(registry.includes('id: "navigator.forwardBrowser"'));
assert.ok(registry.includes("ctrl: true, alt: true, key: \"arrowleft\""));
assert.ok(registry.includes("ctrl: true, alt: true, key: \"arrowright\""));
assert.ok(registry.includes('key: "browserback"'));
assert.ok(registry.includes('key: "browserforward"'));
assert.ok(shell.includes('registerShortcutHandler("navigator.backCtrlAlt"'));
assert.ok(shell.includes('registerShortcutHandler("navigator.forwardCtrlAlt"'));
assert.ok(shell.includes('registerShortcutHandler("navigator.backBrowser"'));
assert.ok(shell.includes('registerShortcutHandler("navigator.forwardBrowser"'));
assert.ok(shell.includes("installBrowserNavGestureGuards"));
assert.equal(en.chrome.breadcrumbs, "Breadcrumb path");
assert.equal(en.shortcuts.items.navigatorBack, "Navigate back");

const revealSrc = readFileSync(
  join(root, "src/state/revealInNavigator.ts"),
  "utf8",
);
// 子→父跳转后保持子目录选中，并让选中行在 Y 轴居中（block: "center"）。
assert.ok(revealSrc.includes("revealChildAfterGoUp"));
assert.ok(revealSrc.includes("scrollSelectionIntoView(hit.path, \"center\")"));
assert.ok(revealSrc.includes('block: ScrollLogicalPosition = "nearest"'));
assert.ok(revealSrc.includes("row.scrollIntoView({ block, inline: \"nearest\" })"));

const gesturesSrc = readFileSync(
  join(root, "src/state/browserNavGestures.ts"),
  "utf8",
);
assert.ok(gesturesSrc.includes("mouseButtonNavDirection"));
assert.ok(gesturesSrc.includes("navigationType !== \"traverse\"") || gesturesSrc.includes("navigationType !== 'traverse'"));

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/nav-history-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.status, 0, "nav history checks failed");

const gestures = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/browser-nav-gestures-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (gestures.stdout) process.stdout.write(gestures.stdout);
if (gestures.stderr) process.stderr.write(gestures.stderr);
assert.equal(gestures.status, 0, "browser nav gesture checks failed");

console.log("Nav history shell checks OK (AIA-63 / FIL-51).");
