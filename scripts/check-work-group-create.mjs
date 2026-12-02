// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 新建工作组：固定标签不被新工作组收编（AIA-245）+ 焦点落在工作组第一个标签。
 *
 * 固定标签是会话级的：不属于任何工作组、永远占 strip index 0。若建组时把 pin
 * 的路径写进成员表，回到该组时后端按路径补成员就会多开一个同路径普通标签，
 * 固定标签看起来"漂移"了一份。
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

/** 取某个函数体片段：到下一个顶层函数/导出为止，避免串到邻居函数。 */
function functionSlice(text, anchor, maxLen = 4000) {
  const start = text.indexOf(anchor);
  if (start < 0) return "";
  const rest = text.slice(start + anchor.length);
  const next = rest.search(/\n(?:export\s+)?(?:async\s+)?function\s/);
  const end = next >= 0 ? start + anchor.length + next : start + maxLen;
  return text.slice(start, Math.min(end, start + maxLen));
}

const chrome = read("src/state/workGroup/chrome.ts");
const wgView = read("src/views/WorkGroupsView.vue");
const model = read("src/state/openState/model.ts");
const browse = read("src/state/navigatorBrowse.ts");

// —— chrome：从当前标签新建工作组 ——
const createSlice = functionSlice(
  chrome,
  "export async function createWorkGroupFromLiveTabs",
);
if (!createSlice) {
  console.error("workGroup/chrome missing createWorkGroupFromLiveTabs");
  process.exit(1);
}
if (!createSlice.includes("snapshotLeavingOpenState()")) {
  console.error("createWorkGroupFromLiveTabs must snapshot without the pinned tab");
  process.exit(1);
}
if (createSlice.includes("snapshotLiveOpenState()")) {
  console.error("createWorkGroupFromLiveTabs must not hand the pinned tab to work_groups_create");
  process.exit(1);
}
if (!createSlice.includes("focusFirstMember: true")) {
  console.error("createWorkGroupFromLiveTabs must focus the new work group's first tab");
  process.exit(1);
}

// —— chrome：把当前标签保存为成员，同样不收编固定标签 ——
const saveMembersSlice = functionSlice(
  chrome,
  "export async function saveActiveMembersFromTabsHard",
);
if (
  !saveMembersSlice.includes("snapshotLeavingOpenState()") ||
  saveMembersSlice.includes("snapshotLiveOpenState()")
) {
  console.error("saveActiveMembersFromTabsHard must save members without the pinned tab");
  process.exit(1);
}

// —— 工作组页：把打开的标签保存为成员，同样不收编固定标签 ——
const wgSaveSlice = functionSlice(wgView, "async function saveMembersFromTabs()");
if (
  !wgSaveSlice.includes("snapshotLeavingOpenState()") ||
  wgSaveSlice.includes("snapshotLiveOpenState()")
) {
  console.error("WorkGroupsView.saveMembersFromTabs must save members without the pinned tab");
  process.exit(1);
}
// 显式"把这个标签加为成员"仍允许带全量快照（点到 pin 本身时后端要认它已打开）。
if (!wgView.includes("isTabPinned(tab.id)")) {
  console.error("WorkGroupsView must keep the explicit pin-as-member path");
  process.exit(1);
}

// —— 焦点落点：模型纯函数 + 会话接线 ——
if (!model.includes("export function firstUnpinnedGroupIndex")) {
  console.error("openState/model must expose firstUnpinnedGroupIndex");
  process.exit(1);
}
if (
  !browse.includes("firstUnpinnedGroupIndex(") ||
  !browse.includes("focusFirstMember")
) {
  console.error("navigatorBrowse.restoreWorkGroupOpenState must support focusFirstMember");
  process.exit(1);
}

const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
const result = spawnSync(
  process.execPath,
  [
    "--import",
    registerUrl,
    "--experimental-strip-types",
    join(root, "scripts/work-group-create-checks.ts"),
  ],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
