// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Work Groups — 当前打开的标签拖动排序 + 拖到成员区追加成员。
 *
 * 锁死的契约：
 *  • 打开的标签卡片接入指针拖动（独立 itemSelector / data 属性，不与左侧工作组列表冲突）；
 *  • 拖到另一个标签时把标签 id 映射到 Navigator 页组下标并调用 reorderNavigatorTabs，
 *    即真正同步已打开标签（strip）的顺序；
 *  • 拖到成员卡片时复用 addTabToMembers（与行内 ↑ / 添加到成员同一语义），整张卡片是投放目标；
 *  • 标签托起且可追加为成员时，成员卡片显示虚线框；已是成员/非文件夹标签不显示；
 *  • 固定标签块始终最左；固定标签可拖动重排（固定块内互换 / 普通标签保持相对顺序）；
 *  • 纯映射/资格判断在 src/state/workGroupTabOrder.ts 真执行（scripts/wg-tab-reorder-checks.ts）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const wg = read("src/views/WorkGroupsView.vue");
const helper = read("src/state/listPointerReorder.ts");
const pure = read("src/state/workGroupTabOrder.ts");
const localeIds = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const catalogs = Object.fromEntries(
  localeIds.map((id) => [id, JSON.parse(read(`src/i18n/locales/${id}.json`))]),
);

// ---- 纯模块：无 invoke / 无 ref -----------------------------------------
assert.ok(pure.includes("export function groupIndexForTabId"), "groupIndexForTabId exported");
assert.ok(pure.includes("export function reorderTabGroupIndices"), "reorderTabGroupIndices exported");
assert.ok(pure.includes("export function canDropTabToMembers"), "canDropTabToMembers exported");
assert.ok(pure.includes("export function isDirectoryTab"), "isDirectoryTab exported");
assert.ok(!pure.includes("invoke("), "pure tab-order module must not call invoke");
assert.ok(!pure.includes(".value"), "pure tab-order module must not read refs");

// ---- 视图接线：标签拖动排序 --------------------------------------------
assert.ok(wg.includes("reorderNavigatorTabs"), "reorder syncs the real Navigator open tabs");
assert.ok(
  wg.includes("reorderTabGroupIndices") &&
    /reorderNavigatorTabs\(pair\.from,\s*pair\.to\)/.test(wg),
  "tab drag maps tab ids to Navigator page-group indices before reordering",
);
assert.ok(
  wg.includes('itemSelector: "[data-wg-tab-id]"') &&
    wg.includes('itemIdAttribute: "data-wg-tab-id"'),
  "live tabs use a dedicated item selector/attribute (no clash with group list)",
);
assert.ok(
  wg.includes(':data-wg-tab-id="tab.id"'),
  "live tab cards expose their tab id for hit-testing",
);
assert.ok(
  wg.includes('@pointerdown="onLiveTabPointerDown($event, tab)"'),
  "live tab cards start pointer drag",
);
assert.ok(
  wg.includes("function onLiveTabPointerDown") &&
    /function onLiveTabPointerDown\([\s\S]*?onTabPointerDown\(event, tab\.id\)/.test(wg) &&
    !wg.includes("if (isTabPinned(tab.id)) return;"),
  "pinned tabs drag like other tabs; reorderNavigatorTabs keeps the pinned block leading",
);
assert.ok(
  wg.includes("path-card--tab-dragging") &&
    wg.includes("path-card--tab-drop-over") &&
    wg.includes("tab-drag-ghost"),
  "tab drag source / hover target / floating ghost are rendered",
);
assert.ok(
  wg.includes("disposeTabDrag();"),
  "tab drag listeners are cleaned up on unmount",
);

// ---- 视图接线：拖到成员区 = 添加到成员 ---------------------------------
assert.ok(
  wg.includes("dropTargets:") &&
    wg.includes('selector: "[data-wg-member-drop]"') &&
    wg.includes('targetAttribute: "data-wg-member-drop"'),
  "member cards are registered as extra drop targets",
);
assert.ok(
  wg.includes('const MEMBER_DROP_ZONE_ID = "work-group-members";') &&
    wg.includes(':data-wg-member-drop="MEMBER_DROP_ZONE_ID"'),
  "the entire member zone is a single drop target (not an individual member card)",
);
assert.ok(
  !wg.includes(':data-wg-member-drop="path"'),
  "individual member cards must not carry their own drop-target id",
);
assert.ok(
  /class="wg-member-drop-zone"[\s\S]*?<div v-if="active\.memberPaths\.length" class="path-card-grid">/.test(wg),
  "the drop zone wraps the whole member grid (and the empty placeholder)",
);
assert.ok(
  /onDrop: async \(tabId\) => \{[\s\S]*?await addTabToMembers\(tab, "drop"\);/.test(wg),
  "dropping a tab on a member reuses addTabToMembers (same semantics as the ↑ button)",
);
assert.ok(
  /canDrop: \(tabId, targetId\) => canDropLiveTabToMembers\(tabId, targetId\)/.test(wg) &&
    /function canDropLiveTabToMembers\([\s\S]*?return !!tab && isDirectoryTab\(tab\);/.test(wg),
  "hover target accepts folder tabs (existing members are skipped on drop)",
);
assert.ok(
  /onDrop: async \(tabId\) => \{[\s\S]*?await addTabToMembers\(tab, "drop"\);/.test(wg),
  "drop still routes through addTabToMembers which dedupes existing members",
);
assert.ok(
  wg.includes("'wg-member-drop-zone--ready': memberDropReady") &&
    wg.includes("'wg-member-drop-zone--over': tabDropTargetId === MEMBER_DROP_ZONE_ID"),
  "the member zone gets ready/over state classes while a tab is lifted",
);
assert.ok(
  /\.wg-member-drop-zone \{[\s\S]*?width: 100%;/.test(wg) &&
    /\.wg-member-drop-zone--ready \{[\s\S]*?outline: 2px dashed var\(--fluent-color-fill-accent\);/.test(wg),
  "the whole member zone spans the full row and shows one dashed box",
);
assert.ok(
  /\.wg-member-drop-zone \.path-card-grid \{[\s\S]*?width: 100%;/.test(wg),
  "the member grid is stretched to the full zone width even when the last row is incomplete",
);
assert.ok(
  /const memberDropReady = computed\(\(\) => \{[\s\S]*?return isDirectoryTab\(liveTabById\(tabDragFromId\.value\)\);/.test(wg),
  "the dashed box appears whenever a folder tab is lifted (even if already a member)",
);

// ---- 已打开标签卡片：可拖动视觉 + 一次性教学（不再悬停弹条）-------------
assert.ok(
  wg.includes("tab-card-shell") && wg.includes("path-card-drag-grip"),
  "open-tab cards carry the draggable grip shell",
);
assert.ok(
  !wg.includes("tab-drag-tip") && !wg.includes("dragTabHint"),
  "the pre-emptive hover tooltip is gone (it covered the card before dragging)",
);
assert.ok(
  wg.includes("wg-member-drop-hint") &&
    wg.includes('t("workGroups.dropToMembersHint")') &&
    wg.includes("tabDropTargetId === MEMBER_DROP_ZONE_ID"),
  "dragging a folder tab over the member zone shows the in-flow release hint",
);
assert.ok(
  wg.includes("recordWgTabReorderDone") &&
    wg.includes("recordWorkGroupSwitch") &&
    wg.includes("recordWgTabDropToMembersDone"),
  "one-time teaching tips are wired (post-action bubbles + graduated drag/drop capabilities)",
);
assert.ok(
  /\.path-card--sortable \{[\s\S]*?cursor: grab;/.test(wg) &&
    /\.path-card--sortable \{[\s\S]*?border-style: dashed;/.test(wg) &&
    /\.path-card--sortable:hover \{[\s\S]*?transform: translateY\(-1px\);/.test(wg) &&
    wg.includes(".path-card-drag-grip"),
  "open-tab cards look draggable (grab cursor, dashed accent border, grip, hover lift)",
);
assert.ok(
  !wg.includes(':title="tab.path"'),
  "the path title must not override the drag/help hint on open-tab cards",
);

// ---- 共享拖动助手扩展能力 ----------------------------------------------
assert.ok(helper.includes("itemIdAttribute"), "helper accepts a configurable item id attribute");
assert.ok(helper.includes("dropTargetId"), "helper exposes the active drop target id");
assert.ok(
  helper.includes("dropTargetAtPoint") && helper.includes("targetAttribute"),
  "helper hit-tests external drop targets and calls through onDrop",
);

// ---- i18n 六语种：拖标签提示 --------------------------------------------
for (const id of localeIds) {
  const value = catalogs[id].workGroups.dragTabHint;
  assert.equal(typeof value, "string", `${id} missing workGroups.dragTabHint`);
  assert.ok(value.trim().length > 0, `${id} empty workGroups.dragTabHint`);
  const dropHint = catalogs[id].workGroups.dropToMembersHint;
  assert.equal(typeof dropHint, "string", `${id} missing workGroups.dropToMembersHint`);
  assert.ok(dropHint.trim().length > 0, `${id} empty workGroups.dropToMembersHint`);
}

// ---- 纯行为单元（真执行） ----------------------------------------------
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/wg-tab-reorder-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "wg tab reorder behavior checks failed");

console.log("check-wg-tab-reorder: ok");
