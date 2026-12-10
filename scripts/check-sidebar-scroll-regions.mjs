// SPDX-License-Identifier: GPL-3.0-or-later
// Sidebar scroll + collapse regions:
//  - the product menu stays fixed at the top and only the folder tree scrolls;
//  - the menu can collapse to an icon rail (tree hidden), and that state persists.
// The sidenav itself must never scroll as one unit, so scrolling the tree cannot
// move the menu out of view.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const tree = readFileSync(join(root, "src/components/shell/FolderTree.vue"), "utf8");
const collapse = readFileSync(join(root, "src/state/sidenavCollapse.ts"), "utf8");
const en = JSON.parse(readFileSync(join(root, "src/i18n/locales/en.json"), "utf8"));

// Return the body of the rule whose PRIMARY selector starts a line. Anchoring to
// line start avoids matching the tail of a compound selector such as
// `.sidenav--collapsed .sidenav-item {`.
function cssBlock(src, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^[ \\t]*${escaped}[ \\t]*\\{`, "m");
  const m = re.exec(src);
  assert.ok(m, `missing CSS selector ${selector}`);
  const open = src.indexOf("{", m.index);
  const close = src.indexOf("}", open);
  assert.ok(open >= 0 && close > open, `unterminated CSS block for ${selector}`);
  return src.slice(open, close + 1);
}

// 1. The sidenav container must clip, not scroll, so the menu never scrolls away.
const sidenav = cssBlock(shell, ".sidenav");
assert.ok(
  /overflow:\s*hidden/.test(sidenav),
  ".sidenav must use overflow:hidden (menu fixed, tree scrolls independently)",
);
assert.ok(
  !/overflow:\s*auto/.test(sidenav),
  ".sidenav must not use overflow:auto (would scroll menu + tree together)",
);
assert.ok(
  /transition:\s*width/.test(sidenav),
  ".sidenav must animate width so collapse/expand is not instant",
);

// 2. Menu items are pinned: they never shrink and never scroll.
const item = cssBlock(shell, ".sidenav-item");
assert.ok(
  /flex:\s*0\s+0\s+auto/.test(item),
  ".sidenav-item must be flex:0 0 auto so the menu stays fixed",
);

// 3. The folder tree is the single scroll region: it grows and scrolls its own content.
const folderTree = cssBlock(tree, ".folder-tree");
assert.ok(
  /flex:\s*1\s+1\s+auto/.test(folderTree),
  ".folder-tree must grow into the space left by the menu (flex:1 1 auto)",
);
assert.ok(
  /overflow-y:\s*auto/.test(folderTree),
  ".folder-tree must scroll vertically (overflow-y:auto)",
);
assert.ok(
  /min-height:\s*0/.test(folderTree),
  ".folder-tree needs min-height:0 so it can shrink below content and scroll",
);

// 4. Collapse contract — persisted boolean store mirroring sidenavWidth.
assert.ok(
  collapse.includes('STORAGE_KEY = "afm.sidenavCollapsed"'),
  "sidenavCollapsed must persist under afm.sidenavCollapsed",
);
for (const needle of [
  "SIDENAV_COLLAPSED_WIDTH",
  "loadSidenavCollapsed",
  "setSidenavCollapsed",
  "toggleSidenavCollapsed",
]) {
  assert.ok(collapse.includes(needle), `sidenavCollapse missing ${needle}`);
}

// 5. AppShell wires the collapse: state, toggle button, rail class, hidden tree.
for (const needle of [
  "sidenavCollapsed",
  "loadSidenavCollapsed",
  "toggleSidenavCollapsed",
  "sidenavRenderWidth",
  'class="sidenav-collapse"',
  "onToggleSidenavCollapsed",
  "'sidenav--collapsed': sidenavCollapsed",
  'class="sidenav-tree-region" v-show="!sidenavCollapsed"',
]) {
  assert.ok(shell.includes(needle), `AppShell sidenav-collapse wiring missing: ${needle}`);
}

// The folder tree must be gated to the navigator route AND hidden when collapsed.
assert.ok(
  shell.includes('v-show="isNavigatorRoute"') || shell.includes('v-if="isNavigatorRoute"'),
  "folder tree must remain navigator-only",
);

// 6. Collapsed rail hides labels (icon-only) — the name is carried by `title`.
assert.ok(
  /\.sidenav--collapsed \.sidenav-label[^{]*\{[^}]*display:\s*none/.test(shell),
  ".sidenav--collapsed must hide .sidenav-label (icon-only rail)",
);

// 7. i18n keys for the toggle exist (parity gate covers the other locales).
assert.equal(typeof en.chrome.collapseSideNav, "string");
assert.equal(typeof en.chrome.expandSideNav, "string");

console.log(
  "sidebar-scroll-regions checks OK (menu fixed, tree scrolls independently, collapsible rail).",
);
