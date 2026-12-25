// SPDX-License-Identifier: GPL-3.0-or-later
// Per-tab scroll baseline (ADR 0025): the navigator keeps each tab's list
// scroll position independently (runtime memory), restores it on tab switch,
// resets on in-tab navigation, and keeps it across refreshes. The decision
// core is a pure, unit-tested planner (src/state/navigatorTabScroll.ts); this
// gate pins the contract AND spawns the behavioral unit, so a refactor that
// drops the per-tab memory or reintroduces unconditional scroll resets fails.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pure = readFileSync(join(root, "src/state/navigatorTabScroll.ts"), "utf8");
const view = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");
const browse = readFileSync(join(root, "src/state/navigatorBrowse.ts"), "utf8");
const pkg = readFileSync(join(root, "package.json"), "utf8");

// The planner is genuinely pure: no reactivity / invoke inside the module.
assert.ok(
  pure.includes("export function planTabScroll"),
  "planTabScroll must be an exported pure function",
);
assert.ok(!pure.includes("invoke("), "the planner must not call invoke (stays pure)");
assert.ok(!pure.includes(".value"), "the planner must not read refs (stays pure)");

// Core semantics live in the planner: switch restores the remembered scroll,
// in-tab navigation resets to top, refresh keeps the scroll.
assert.ok(
  pure.includes("kind: \"navigation\"") && pure.includes("resetScrollTop: 0"),
  "in-tab navigation must reduce to a scroll reset",
);
assert.ok(
  pure.includes("takeTabScroll(args.nextOwnerTabId)"),
  "tab switch must restore the next tab's remembered scrollTop",
);

// The view wires the planner: currentPath change and active-tab change both
// funnel through it; the restore lands on the DOM only once the listing for
// the new tab is ready (no clamped writes against placeholder content).
assert.match(
  view,
  /import \{[\s\S]*?planTabScroll[\s\S]*?saveTabScroll[\s\S]*?\} from "\.\.\/state\/navigatorTabScroll";/,
  "NavigatorView must import the per-tab scroll planner",
);
assert.match(
  view,
  /watch\(currentPath, \(next, prev\) => \{[\s\S]*?syncPrimaryScrollForContextChange\(next !== prev\);[\s\S]*?\}\);/,
  "currentPath changes must go through syncPrimaryScrollForContextChange",
);
assert.match(
  view,
  /watch\(activeTabId, \(\) => \{[\s\S]*?syncPrimaryScrollForContextChange\(false\);[\s\S]*?\}\);/,
  "same-path tab switches must be caught via the active tab watcher",
);
assert.match(
  view,
  /watch\(listing, \(\) => \{[\s\S]*?maybeApplyPendingTabScroll\(\);[\s\S]*?\}\);/,
  "the pending scroll restore must retry when the listing lands",
);
assert.ok(
  view.includes("pathsEqual(lst.path, currentPath.value)"),
  "the restore must only land after the listing matches the active path",
);
assert.ok(
  view.includes("ownerScrollSettled"),
  "only presented tab content may be written back into the scroll memory",
);
assert.ok(
  /primaryScrollTop\.value = listRoot\.value\.scrollTop;\s*\n\s*ownerScrollSettled = true;/.test(view),
  "tab-scroll restore must read back the browser-clamped scrollTop so a shorter target view never slices an empty window",
);

// Closing tabs must drop their scroll memory (no leak).
assert.ok(
  (browse.match(/forgetTabScrolls\(/g) ?? []).length >= 4,
  "all tab-close paths in navigatorBrowse must forget tab scroll memory",
);

// Wired into the gate chain.
assert.ok(pkg.includes('"test:navigator-tab-scroll"'));

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/navigator-tab-scroll-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "navigator-tab-scroll behavior checks failed");

console.log("navigator-tab-scroll OK: per-tab scroll memory + planner + view wiring + close cleanup.");
