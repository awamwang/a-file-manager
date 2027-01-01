// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * One-time operation teaching tips — surface wiring + pure behavior gate.
 *
 * Locks the contract from docs/a-file-manager-teaching-tips-design.md:
 *  • engine stays pure (no Vue/DOM) so behavior runs headlessly;
 *  • host is non-interactive (pointer-events none, role=status, no focus steal);
 *  • every view triggers only after a completed standard action (post-action),
 *    marks learned on natural performance, and opens menus as the pull channel;
 *  • the old pre-emptive hover/title hints are gone;
 *  • all six locales carry every tip key + inline gesture label;
 *  • progress stays on one key with a single reset removeItem and no clear().
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const engineSrc = read("src/help/tips/engine.ts");
const glueSrc = read("src/help/tips/index.ts");
const hostSrc = read("src/help/components/TeachingTipHost.vue");
const progressSrc = read("src/help/progress.ts");
const appShell = read("src/components/shell/AppShell.vue");
const wg = read("src/views/WorkGroupsView.vue");
const projects = read("src/views/ProjectsView.vue");
const navigator = read("src/views/NavigatorView.vue");
const contextMenu = read("src/components/navigator/NavigatorContextMenu.vue");
const toastSrc = read("src/state/toast.ts");
const toastHost = read("src/components/shell/ToastHost.vue");

// ---- engine: pure, headless-testable state machine -----------------------
assert.ok(!engineSrc.includes('from "vue"'), "engine must not import vue");
assert.ok(!engineSrc.includes("window."), "engine must not touch window");
assert.ok(!engineSrc.includes("document."), "engine must not touch document");
for (const fn of ["createTipEngine", "positionTip", "TIP_DEFS", "SESSION_LIMITS"]) {
  assert.ok(engineSrc.includes(`export const ${fn}`) || engineSrc.includes(`export function ${fn}`), `${fn} exported`);
}
assert.ok(engineSrc.includes("POINTER_GUARD = 48"), "positionTip keeps the 48px pointer guard");
assert.ok(engineSrc.includes("return null"), "positionTip gives up instead of forcing a position");
assert.ok(engineSrc.includes("noteBlockerCleared"), "held-modifier release restarts the quiet gate");
assert.ok(engineSrc.includes("MODIFIER_POLL_MS"), "transient blockers re-check instead of dropping the tip");

// ---- reactive/DOM glue: listeners, blockers, single presenter ------------
for (const helper of [
  "installTeachingTips",
  "registerTeachingTipPresenter",
  "noteTeachingTipRouteChange",
  "getLastTeachingTipPointer",
  "getTipMessageKey",
]) {
  assert.ok(glueSrc.includes(`export function ${helper}`), `${helper} exported`);
}
for (const eventName of ["pointerdown", "pointermove", "pointerup", "keydown", "keyup", "wheel", "contextmenu", "dragstart", "blur", "visibilitychange"]) {
  assert.ok(glueSrc.includes(`"${eventName}"`), `global listener for ${eventName}`);
}
assert.ok(glueSrc.includes("activeTour.value"), "an active tour blocks tips");
assert.ok(glueSrc.includes("document.hasFocus()"), "unfocused window blocks tips");
assert.ok(glueSrc.includes("isContentEditable"), "typing/rename fields block tips");
assert.ok(
  glueSrc.includes('.hint-bubble, [role="menu"], [role="dialog"], [role="alertdialog"]'),
  "hint bubbles, menus and dialogs block tips",
);
assert.ok(glueSrc.includes("heldModifiers.size === 0"), "modifier release is observed");
for (const helper of [
  "recordTabSwitch",
  "recordTabOpened",
  "recordTabCloseX",
  "recordTabWheelEdgeDwell",
  "recordTabMenuOpen",
  "recordWorkGroupSwitch",
  "recordProjectActivate",
  "recordPasteSuccess",
  "recordMultiSelectCombo",
  "recordLearnedTipCapability",
  "recordListMenuOpen",
  "recordTabReorderDone",
  "recordTabPinDblclick",
  "recordTabCloseMiddle",
  "recordTabWheelScrolled",
  "recordTabDuplicateAltClick",
  "recordWgTabReorderDone",
  "recordWgTabDropToMembersDone",
  "recordListReorderDone",
  "recordListRenameDblclick",
  "recordNativeDropDone",
  "recordMarqueeDone",
  "recordColResizeDone",
  "isTipCapabilityLearned",
]) {
  assert.ok(glueSrc.includes(`export function ${helper}`), `${helper} exported`);
}

// ---- host: non-interactive bubble, teleported, anchored ------------------
assert.ok(hostSrc.includes('<Teleport to="body">'), "bubble is teleported out of the layout");
assert.ok(hostSrc.includes('role="status"'), "bubble is announced as status");
assert.ok(hostSrc.includes('aria-live="polite"'), "bubble never interrupts");
assert.ok(hostSrc.includes("pointer-events: none"), "bubble never intercepts clicks");
assert.ok(hostSrc.includes("positionTip(") && hostSrc.includes("getLastTeachingTipPointer()"), "host places via the pure positioner");
assert.ok(hostSrc.includes("installTeachingTips()") && hostSrc.includes("registerTeachingTipPresenter(presenter)"), "host installs listeners + presenter once");
assert.ok(hostSrc.includes("noteTeachingTipRouteChange()"), "route change clears pending/visible tips");
for (const anchor of ["tabstrip", "wg-live-tabs", "master-list", "navigator-list"]) {
  assert.ok(hostSrc.includes(anchor), `host resolves anchor ${anchor}`);
}

// ---- progress: one key, v2 tips payload, single reset removeItem ---------
assert.ok(progressSrc.includes('const STORAGE_KEY = "afm.help.progress.v1"'));
assert.ok(progressSrc.includes("marked tip ids") || progressSrc.includes("tips: TipProgress"));
assert.equal((progressSrc.match(/removeItem\(/g) ?? []).length, 1, "exactly one removeItem call");
assert.ok(!progressSrc.includes(".clear("), "never clears localStorage");
for (const part of ["shown", "learned", "pullExposed", "counts"]) {
  assert.ok(progressSrc.includes(part), `tips progress tracks ${part}`);
}

// ---- toast: inline undo action (D4) --------------------------------------
assert.ok(toastSrc.includes("export type ToastAction") && toastSrc.includes("action?: ToastAction"));
assert.ok(toastSrc.includes("export function runToastAction"));
assert.ok(toastSrc.includes("export function toastSuccessAction"));
assert.ok(toastHost.includes("runToastAction") && toastHost.includes("toast-action") && toastHost.includes("item.action"));

// ---- AppShell: tab strip triggers, graduation, menu gesture labels -------
assert.ok(appShell.includes("TeachingTipHost") && appShell.includes("<TeachingTipHost />"), "host mounted once in the shell");
for (const helper of [
  "recordTabSwitch",
  "recordTabOpened",
  "recordTabCloseX",
  "recordTabMenuOpen",
  "recordTabWheelScrolled",
  "recordTabWheelEdgeDwell",
  "recordTabReorderDone",
  "recordTabPinDblclick",
  "recordTabCloseMiddle",
  "recordTabDuplicateAltClick",
  "recordNativeDropDone",
]) {
  assert.ok(appShell.includes(helper), `AppShell wires ${helper}`);
}
assert.ok(appShell.includes('data-tip-anchor="tabstrip"'), "tab strip exposes its tip anchor");
assert.ok(appShell.includes("TABSTRIP_EDGE_DWELL_MS = 450"), "overflow edge needs 450ms dwell");
assert.ok(appShell.includes("isClippedTabTarget"), "clicking a clipped tab is detected");
for (const label of [
  "chrome.tabCloseGesture",
  "chrome.duplicateTabGesture",
  "chrome.pinTabGesture",
  "chrome.unpinTabGesture",
]) {
  assert.ok(appShell.includes(label), `tab context menu shows inline label ${label}`);
}
assert.ok(appShell.includes('@dblclick.stop="onToggleTabPin(tab.id)"'), "dblclick pins and graduates the pin capability");

// ---- Work Groups: B1/B2/C1/C2/C3 -----------------------------------------
for (const helper of [
  "recordWorkGroupSwitch",
  "recordWgCopyPath",
  "recordWgAddTabToMembers",
  "recordWgSaveMembers",
  "recordWgTabReorderDone",
  "recordWgTabDropToMembersDone",
  "recordListReorderDone",
  "recordListMenuOpen",
  "recordListRenameDblclick",
]) {
  assert.ok(wg.includes(helper), `WorkGroupsView wires ${helper}`);
}
assert.ok(wg.includes('data-tip-anchor="wg-live-tabs"') && wg.includes('data-tip-anchor="master-list"'));
assert.ok(wg.includes("common.moveUp") && wg.includes("common.moveDown"), "list menu offers non-drag move up/down");
assert.ok(wg.includes("common.renameDblclick"), "list menu shows the inline rename gesture");
assert.ok(wg.includes("wg-member-drop-hint") && wg.includes("workGroups.dropToMembersHint"), "B2 in-flow release hint on the member zone");
assert.ok(!wg.includes("tab-drag-tip"), "pre-emptive hover tooltip removed");
assert.ok(!wg.includes("workGroups.dragReorderHint") && !wg.includes("workGroups.renameHint"), "pre-emptive inline titles removed");

// ---- Projects: C1/C2/C3 ---------------------------------------------------
for (const helper of [
  "recordProjectActivate",
  "recordListReorderDone",
  "recordListMenuOpen",
  "recordListRenameDblclick",
]) {
  assert.ok(projects.includes(helper), `ProjectsView wires ${helper}`);
}
assert.ok(projects.includes('data-tip-anchor="master-list"'));
assert.ok(projects.includes("common.moveUp") && projects.includes("common.moveDown"));
assert.ok(projects.includes("common.renameDblclick"));
assert.ok(!projects.includes("projects.dragReorderHint") && !projects.includes("projects.renameHint"));

// ---- Navigator: D1/D2/D3/D4 ----------------------------------------------
assert.ok(navigator.includes('data-tip-anchor="navigator-list"'), "navigator list exposes its tip anchor");
for (const helper of [
  "recordPasteSuccess",
  "recordMultiSelectCombo",
  "recordMarqueeDone",
  "recordNativeDropDone",
  "recordColResizeDone",
  'isTipCapabilityLearned("col.resize")',
]) {
  assert.ok(navigator.includes(helper), `NavigatorView wires ${helper}`);
}
assert.ok(contextMenu.includes("recordPasteSuccess"), "context-menu paste also feeds D1");
assert.ok(navigator.includes("toastSuccessAction") && navigator.includes("contextMenu.undoAction"), "undoable operations show an inline undo action");
assert.equal((navigator.match(/@pointerenter="onColResizerEnter"/g) ?? []).length, 4, "all four column separators host the safe-anchor tooltip");
assert.ok(navigator.includes("COL_RESIZE_TIP_DWELL_MS = 400"), "column resize tooltip requires 400ms dwell");
assert.ok(navigator.includes("help.tips.colResize") && navigator.includes("col-resize-tip"), "column resize tooltip renders its message");
assert.ok(navigator.includes("marqueeDidDrag") && navigator.includes("recordMarqueeDone()"), "marquee graduation wired");
assert.ok(navigator.includes("recordNativeDropDone()"), "native drop graduation wired");

// ---- i18n: all six locales carry every tip + gesture key -----------------
const localeIds = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const catalogs = Object.fromEntries(
  localeIds.map((id) => [id, JSON.parse(read(`src/i18n/locales/${id}.json`))]),
);
const tipKeys = [...engineSrc.matchAll(/key:\s*"(help\.tips\.[A-Za-z0-9]+)"/g)].map((m) => m[1]);
assert.equal(tipKeys.length, 9, "nine catalogued tips");
const extraTipKeys = ["help.tips.colResize"];
const lookup = (catalog, dotted) => dotted.split(".").reduce((acc, part) => acc?.[part], catalog);
for (const id of localeIds) {
  for (const key of [...tipKeys, ...extraTipKeys]) {
    const value = lookup(catalogs[id], key);
    assert.equal(typeof value, "string", `${id} missing ${key}`);
    assert.ok(value.trim().length > 0, `${id} empty ${key}`);
  }
  for (const key of [
    "chrome.tabCloseGesture",
    "chrome.duplicateTabGesture",
    "chrome.pinTabGesture",
    "chrome.unpinTabGesture",
    "common.renameDblclick",
    "common.moveUp",
    "common.moveDown",
    "contextMenu.undoAction",
    "workGroups.dropToMembersHint",
  ]) {
    const value = lookup(catalogs[id], key);
    assert.equal(typeof value, "string", `${id} missing ${key}`);
    assert.ok(value.trim().length > 0, `${id} empty ${key}`);
  }
}
assert.ok(catalogs.en["help"]["tips"]["colResize"].toLowerCase().includes("column"));
assert.ok(catalogs["zh-CN"]["contextMenu"]["undoAction"].includes("Ctrl+Z"));

// ---- pure behavior: fake-clock engine + progress v2 ----------------------
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/teaching-tips-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "teaching tips behavior checks failed");

console.log("check-teaching-tips: ok");
