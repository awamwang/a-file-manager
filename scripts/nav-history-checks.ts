// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  beginHistoryNavigation,
  buildBreadcrumbs,
  buildNavigatorBreadcrumbs,
  canGoBack,
  canGoForward,
  childPathFromAncestor,
  endHistoryNavigation,
  navigableParentPath,
  popBack,
  popForward,
  recordNavHistory,
  resetNavHistory,
} from "../src/state/navHistory.ts";
import { GUIDE_PATH } from "../src/state/guide/path.ts";

resetNavHistory();
assert.equal(canGoBack.value, false);
assert.equal(canGoForward.value, false);

recordNavHistory("C:\\Temp\\afm-fixture", "C:\\Temp\\afm-fixture\\Docs");
assert.equal(canGoBack.value, true);
assert.equal(canGoForward.value, false);

const back = popBack("C:\\Temp\\afm-fixture\\Docs");
assert.equal(back, "C:\\Temp\\afm-fixture");
assert.equal(canGoForward.value, true);

const fwd = popForward("C:\\Temp\\afm-fixture");
assert.equal(fwd, "C:\\Temp\\afm-fixture\\Docs");
assert.equal(canGoBack.value, true);

beginHistoryNavigation();
recordNavHistory("C:\\Temp\\afm-fixture\\Docs", "C:\\Temp");
endHistoryNavigation();
// History jump must not push.
assert.equal(canGoForward.value, false);

const crumbs = buildBreadcrumbs("C:\\Temp\\afm-fixture\\Docs\\a");
assert.deepEqual(
  crumbs.map((c) => c.label),
  ["C:", "Temp", "afm-fixture", "Docs", "a"],
);
assert.equal(crumbs[0].path, "C:\\");
assert.equal(crumbs[3].path, "C:\\Temp\\afm-fixture\\Docs");

const unc = buildBreadcrumbs("\\\\server\\share\\folder");
assert.equal(unc[0].label, "\\\\server");
assert.equal(unc[1].label, "share");
assert.equal(unc[2].path, "\\\\server\\share\\folder");

assert.deepEqual(buildBreadcrumbs("afm://guide"), []);

// macOS/POSIX absolute paths must stay native: keeping "/" and the leading
// root prevents the Windows splitter from emitting "Users\\demo", which
// the backend rejects as "Path does not exist".
const posix = buildBreadcrumbs("/Users/demo/Docs");
assert.deepEqual(posix.map((c) => c.label), ["Users", "demo", "Docs"]);
assert.equal(posix[0].path, "/Users");
assert.equal(posix[2].path, "/Users/demo/Docs");
assert.equal(navigableParentPath("/Users/demo/Docs"), "/Users/demo");
assert.equal(buildBreadcrumbs("/")[0].path, "/");

const withRoot = buildNavigatorBreadcrumbs("C:\\Temp\\afm-fixture", "This PC");
assert.equal(withRoot[0].kind, "root");
assert.equal(withRoot[0].path, GUIDE_PATH);
assert.equal(withRoot[0].label, "This PC");
assert.equal(withRoot[1].label, "C:");
assert.equal(withRoot[2].path, "C:\\Temp");
assert.equal(withRoot[3].path, "C:\\Temp\\afm-fixture");

const guideOnly = buildNavigatorBreadcrumbs(GUIDE_PATH, "This PC");
assert.equal(guideOnly.length, 1);
assert.equal(guideOnly[0].kind, "root");

// AIA-149: Up from drive / share root lands on the same guide as new-tab.
assert.equal(navigableParentPath("D:\\"), GUIDE_PATH);
assert.equal(navigableParentPath("D:/"), GUIDE_PATH);
assert.equal(navigableParentPath("D:"), GUIDE_PATH);
assert.equal(navigableParentPath("C:\\Temp\\afm-fixture"), "C:\\Temp");
assert.equal(navigableParentPath("\\\\server\\share"), GUIDE_PATH);
assert.equal(navigableParentPath("\\\\server\\share\\docs"), "\\\\server\\share");
assert.equal(navigableParentPath(GUIDE_PATH), null);
assert.equal(
  buildNavigatorBreadcrumbs("D:\\", "This PC")[0].path,
  navigableParentPath("D:\\"),
);

assert.equal(navigableParentPath("awam://rclone"), "awam://root");
assert.equal(navigableParentPath("awam://root"), GUIDE_PATH);
const providerCrumbs = buildNavigatorBreadcrumbs("awam://rclone/a", "This PC");
assert.equal(providerCrumbs[0]?.path, GUIDE_PATH);
assert.equal(providerCrumbs[1]?.path, "awam://root");
assert.equal(providerCrumbs[2]?.path, "awam://rclone");
assert.equal(providerCrumbs[3]?.path, "awam://rclone/a");

const browserCrumbs = buildNavigatorBreadcrumbs(
  "awam://browser/edge/Profile%201",
  "This PC",
);
assert.equal(browserCrumbs[browserCrumbs.length - 1]?.path, "awam://browser/edge/Profile%201");
assert.equal(browserCrumbs[browserCrumbs.length - 1]?.label, "Profile 1");
assert.equal(
  navigableParentPath("awam://browser/edge/Profile%201"),
  "awam://browser/edge",
);

// 子→祖先跳转：返回沿路径紧邻祖先的第一级子目录（面包屑上钻/历史后退保持选中）。
assert.equal(
  childPathFromAncestor("C:\\Temp", "C:\\Temp\\afm-fixture\\Docs"),
  "C:\\Temp\\afm-fixture",
);
assert.equal(
  childPathFromAncestor("C:\\Temp\\afm-fixture", "C:\\Temp\\afm-fixture\\Docs"),
  "C:\\Temp\\afm-fixture\\Docs",
);
assert.equal(childPathFromAncestor("C:\\", "C:\\Temp\\Docs"), "C:\\Temp");
assert.equal(childPathFromAncestor("C:\\Temp", "C:\\Temp"), null);
assert.equal(childPathFromAncestor("C:\\Temp", "C:\\Other\\Docs"), null);
assert.equal(childPathFromAncestor("C:\\Temp\\Docs", "C:\\Temp"), null);
assert.equal(
  childPathFromAncestor("\\\\server\\share", "\\\\server\\share\\docs\\a"),
  "\\\\server\\share\\docs",
);
assert.equal(childPathFromAncestor("/Users", "/Users/demo/Docs"), "/Users/demo");
assert.equal(
  childPathFromAncestor("awam://rclone", "awam://rclone/a/b"),
  "awam://rclone/a",
);
assert.equal(childPathFromAncestor(GUIDE_PATH, "C:\\Temp"), null);
assert.equal(childPathFromAncestor("D:\\", GUIDE_PATH), null);

resetNavHistory();
console.log("Nav history / breadcrumb checks OK (AIA-63).");
