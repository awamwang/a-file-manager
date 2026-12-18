// SPDX-License-Identifier: GPL-3.0-or-later
/** Arch extract invariants: side nav module + shared path-cards CSS. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const sideNav = read("src/shell/sideNav.ts");
assert.ok(sideNav.includes("SIDE_NAV_ITEMS"));
assert.ok(sideNav.includes("isSideNavActive"));
assert.ok(sideNav.includes("sideNavIcon"));

const shell = read("src/components/shell/AppShell.vue");
assert.ok(shell.includes('from "../../shell/sideNav"'));
assert.ok(shell.includes("SIDE_NAV_ITEMS"));
assert.ok(!shell.includes("const navItems: NavItem[]"));

const main = read("src/main.ts");
assert.ok(main.includes("./styles/path-cards.css"));

const pathCards = read("src/styles/path-cards.css");
assert.ok(pathCards.includes(".path-card-grid"));
assert.ok(pathCards.includes(".path-card--with-action"));

const model = read("src/state/openState/model.ts");
const pathKey = read("src/state/pathKey.ts");
assert.match(model, /export \{ toNativeFsPath, normalizePathKey \} from "\.\.\/pathKey\.ts"/);
assert.match(pathKey, /export function toNativeFsPath/);
assert.match(pathKey, /export function normalizePathKey/);
// 7.16: the normalization itself moved to the single fsPath entry point;
// pathKey keeps only the public API as a thin wrapper.
assert.match(pathKey, /from "\.\/fsPath\.ts"/);
assert.match(read("src/state/fsPath.ts"), /replace\(\/\\\/\/g,\s*"\\\\"\)/);

const wg = read("src/views/WorkGroupsView.vue");
assert.ok(wg.includes("displayNameFromPath"));
// The shared base rule lives in styles/path-cards.css; views may only keep
// scoped overrides (e.g. `.wg-member-drop-zone .path-card-grid { width: 100% }`),
// which must not be mistaken for a duplicated top-level `.path-card-grid {` rule.
assert.doesNotMatch(wg, /^\.path-card-grid\s*\{/m);

const projects = read("src/views/ProjectsView.vue");
assert.doesNotMatch(projects, /^\.path-card-grid\s*\{/m);

console.log("arch-optimize: ok");
