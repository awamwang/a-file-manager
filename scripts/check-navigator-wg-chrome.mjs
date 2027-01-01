// SPDX-License-Identifier: GPL-3.0-or-later
// AIA-81 / AIA-90: Navigator Work Group dropdown — silent switch; no explicit OpenState save.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const chrome = readFileSync(join(root, "src/state/workGroup/chrome.ts"), "utf8");
const wgView = readFileSync(join(root, "src/views/WorkGroupsView.vue"), "utf8");
const en = JSON.parse(readFileSync(join(root, "src/i18n/locales/en.json"), "utf8"));

for (const needle of [
  "navigator-work-group-menu",
  "silentSwitchWorkGroup",
  "saveActiveMembersFromTabsHard",
  "createWorkGroupFromLiveTabs",
  "chrome.workGroupNew",
  "wg-popover",
  "chrome.workGroupMenu",
]) {
  if (!shell.includes(needle)) {
    console.error(`AppShell missing ${needle}`);
    process.exit(1);
  }
}

// AIA-90: OpenState is silent on switch — no explicit save affordance in chrome / WG page.
for (const [label, text] of [
  ["AppShell", shell],
  ["WorkGroupsView", wgView],
]) {
  if (text.includes("workGroups.saveOpenState") || text.includes("saveOpenState")) {
    console.error(`${label} still exposes explicit OpenState save UI`);
    process.exit(1);
  }
}
// Open-members→OpenState button removed from the WG dropdown; two-column popover instead.
if (shell.includes("workGroups.openMembersIntoOpenState")) {
  console.error("AppShell must not expose the Open-members→OpenState dropdown item");
  process.exit(1);
}
if (chrome.includes("saveActiveOpenStateHard") || chrome.includes("work_groups_save_open_state")) {
  console.error("workGroupChrome must not wrap explicit OpenState save (silent via silent_switch / browse persist)");
  process.exit(1);
}

for (const needle of [
  "work_groups_save_members_from_open_state",
  "createWorkGroupFromLiveTabs",
  "pendingRenameWorkGroupId",
  "silentSwitchWorkGroup",
]) {
  if (!chrome.includes(needle)) {
    console.error(`workGroupChrome missing ${needle}`);
    process.exit(1);
  }
}

const browse = readFileSync(join(root, "src/state/navigatorBrowse.ts"), "utf8");
if (!browse.includes("work_groups_silent_switch")) {
  console.error("navigatorBrowse must own work_groups_silent_switch (session)");
  process.exit(1);
}
if (!browse.includes("restoreWorkGroupOpenState")) {
  console.error("navigatorBrowse missing restoreWorkGroupOpenState");
  process.exit(1);
}
if (chrome.includes('invoke<SilentSwitchResult>("work_groups_silent_switch"')) {
  console.error("workGroupChrome must not own silent_switch invoke");
  process.exit(1);
}

if (
  !wgView.includes("work_groups_save_members_from_open_state") ||
  !wgView.includes("tabsToMembersConfig")
) {
  console.error("WorkGroupsView missing tab-to-members config action");
  process.exit(1);
}

if (!en.workGroups?.tabsToMembersConfig) {
  console.error("en.workGroups tab-to-members keys missing");
  process.exit(1);
}

if (en.chrome.workGroupMenu !== "Work Group") {
  console.error("en.chrome.workGroupMenu mismatch");
  process.exit(1);
}

// AIA-147: Work Groups chip leads the navigator toolbar and is visually distinct.
{
  const chromeStart = shell.indexOf('class="navigator-chrome"');
  // Toolbar chrome follows the tab strip; end at content main (AIA-276 host wrapper).
  const chromeEnd = shell.indexOf('class="content"');
  if (chromeStart < 0 || chromeEnd <= chromeStart) {
    console.error("cannot locate navigator-chrome block");
    process.exit(1);
  }
  const chrome = shell.slice(chromeStart, chromeEnd);
  const wgIdx = chrome.indexOf("navigator-work-group-menu");
  const backIdx = Math.max(
    chrome.indexOf('t("chrome.back")'),
    chrome.indexOf("t('chrome.back')"),
  );
  if (wgIdx < 0 || backIdx < 0 || wgIdx > backIdx) {
    console.error("Work Groups menu must be first in navigator toolbar (before Back)");
    process.exit(1);
  }
  if (!chrome.includes("wg-trigger") || !chrome.includes("wg-trigger-label")) {
    console.error("Work Groups trigger must use distinct text+chevron chip (wg-trigger)");
    process.exit(1);
  }
  if (!shell.includes(".wg-trigger {") && !shell.includes(".wg-trigger{")) {
    console.error("AppShell missing .wg-trigger distinct chip styles");
    process.exit(1);
  }
}

// Single source of truth for the active Work Group: runtime `activeWorkGroupId`
// (state/openState/session.ts). The cached list doc (`workGroupsDoc` / page
// `document`) must never drive the dropdown label, highlight or switch guard —
// doing so re-introduces the stale-dropdown-after-project-activation bug.
const cachedActiveRead =
  /(?<![A-Za-z0-9_$.])(?:workGroupsDoc(?:\??\.value)?|document(?:\??\.value)?)\??\.activeWorkGroupId\b/;
for (const [label, text] of [
  ["AppShell", shell],
  ["workGroupChrome", chrome],
  ["WorkGroupsView", wgView],
]) {
  const hit = text.match(cachedActiveRead);
  if (hit) {
    console.error(
      `${label} must derive the active Work Group from runtime activeWorkGroupId (found ${hit[0]})`,
    );
    process.exit(1);
  }
}
if (!chrome.includes("group.id === activeWorkGroupId.value")) {
  console.error("activeWorkGroup must resolve the runtime activeWorkGroupId");
  process.exit(1);
}
if (!shell.includes("group.id === activeWorkGroupId")) {
  console.error("AppShell dropdown must highlight/disable by runtime activeWorkGroupId");
  process.exit(1);
}
if (!browse.includes("rememberHydratedWorkGroups(silentSwitch.document)")) {
  console.error("applyProjectSilentSwitch must refresh the hydrate cache");
  process.exit(1);
}
if (
  browse.includes("priorDoc?.activeWorkGroupId") ||
  browse.includes("priorDoc.activeWorkGroupId")
) {
  console.error("silent switch must not decide the active group from the cached doc");
  process.exit(1);
}

console.log("navigator-wg-chrome: ok");
