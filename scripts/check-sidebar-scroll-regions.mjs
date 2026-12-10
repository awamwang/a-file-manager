// SPDX-License-Identifier: GPL-3.0-or-later
// Sidebar scroll regions: the product menu stays fixed at the top and only the
// folder tree scrolls. The sidenav itself must never scroll as one unit, so
// scrolling the tree cannot move the menu out of view.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const tree = readFileSync(join(root, "src/components/shell/FolderTree.vue"), "utf8");

// Return the body of the first `<selector> { ... }` block (up to the closing brace).
function cssBlock(src, selector) {
  const start = src.indexOf(selector);
  assert.ok(start >= 0, `missing CSS selector ${selector}`);
  const open = src.indexOf("{", start);
  const close = src.indexOf("}", open);
  assert.ok(open >= 0 && close > open, `unterminated CSS block for ${selector}`);
  return src.slice(open, close + 1);
}

// 1. The sidenav container must clip, not scroll, so the menu never scrolls away.
const sidenav = cssBlock(shell, ".sidenav {");
assert.ok(
  /overflow:\s*hidden/.test(sidenav),
  ".sidenav must use overflow:hidden (menu fixed, tree scrolls independently)",
);
assert.ok(
  !/overflow:\s*auto/.test(sidenav),
  ".sidenav must not use overflow:auto (would scroll menu + tree together)",
);

// 2. Menu items are pinned: they never shrink and never scroll.
const item = cssBlock(shell, ".sidenav-item {");
assert.ok(
  /flex:\s*0\s+0\s+auto/.test(item),
  ".sidenav-item must be flex:0 0 auto so the menu stays fixed",
);

// 3. The folder tree is the single scroll region: it grows and scrolls its own content.
const folderTree = cssBlock(tree, ".folder-tree {");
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

console.log("sidebar-scroll-regions checks OK (menu fixed, tree scrolls independently).");
