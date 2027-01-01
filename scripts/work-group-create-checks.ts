// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 新建工作组（从当前标签）行为钉：
 *  1) 固定标签是会话级的，不被新工作组收编为成员（AIA-245）；
 *  2) 建组后标签带仍是「[固定标签][工作组成员…]」，固定标签留在最左；
 *  3) 焦点落到新工作组自己的第一个标签。
 * Run via: node --import ./scripts/register-ts-resolve.mjs --experimental-strip-types scripts/work-group-create-checks.ts
 */
import assert from "node:assert/strict";
import {
  __clearInvokeHandlers,
  __setInvokeHandler,
} from "./mocks/tauri-core.mjs";
import { createWorkGroupFromLiveTabs } from "../src/state/workGroup/chrome.ts";
import {
  applyLiveOpenState,
  liveOpenState,
  stripTabs,
} from "../src/state/navigatorBrowse.ts";
import { pinnedTabIds } from "../src/state/tabPins.ts";
import type { WorkGroupOpenState } from "../src/state/openState/model.ts";

const memoryStore = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => memoryStore.get(key) ?? null,
    setItem: (key: string, value: string) => memoryStore.set(key, String(value)),
    removeItem: (key: string) => memoryStore.delete(key),
  },
  configurable: true,
});
memoryStore.clear();

const PIN_PATH = "C:\\Temp\\afm-fixture\\pin";
const MEMBER_A = "C:\\Temp\\afm-fixture\\member-a";
const MEMBER_B = "C:\\Temp\\afm-fixture\\member-b";

function tab(id: string, path: string) {
  return { id, name: id, path, type: "directory" };
}

const live: WorkGroupOpenState = {
  tabGroups: [
    [tab("pin", PIN_PATH)],
    [tab("a", MEMBER_A)],
    [tab("b", MEMBER_B)],
  ],
  // 建组前焦点在最后一个标签（不是固定标签，也不是新工作组的第一个标签）。
  currentTabGroupIndex: 2,
  currentTabIndex: 0,
};

const doc = {
  workGroups: [
    {
      id: "wg-old",
      name: "旧组",
      isDefault: true,
      memberPaths: [],
      openState: null,
    },
    {
      id: "wg-new",
      name: "新组",
      isDefault: false,
      memberPaths: [],
      openState: null,
    },
  ],
  activeWorkGroupId: "wg-new",
};

let createPayload: Record<string, unknown> | null = null;
let membersPayload: Record<string, unknown> | null = null;

__clearInvokeHandlers();
__setInvokeHandler("navigator_list", async (args: { path?: string }) => ({
  path: String(args?.path ?? "").trim() || "C:\\",
  entries: [],
  dirCount: 0,
  fileCount: 0,
}));
__setInvokeHandler("work_groups_set_pinned_tabs", async () => doc);
__setInvokeHandler("work_groups_create", async (args: Record<string, unknown>) => {
  createPayload = args;
  return {
    document: doc,
    openStateToRestore: null,
    requireSavePrompt: false,
    relativeMemberPathsToOpen: [],
    notice: null,
  };
});
__setInvokeHandler(
  "work_groups_save_members_from_open_state",
  async (args: Record<string, unknown>) => {
    membersPayload = args;
    return doc;
  },
);

applyLiveOpenState(live);
pinnedTabIds.value = ["pin"];

const newId = await createWorkGroupFromLiveTabs();
assert.equal(newId, "wg-new");

/** IPC 快照里的标签路径（成员表即由这些路径生成）。 */
function snapshotPaths(payload: Record<string, unknown> | null): string[] {
  const state = payload?.liveOpenState as
    | { tabGroups?: { path: string }[][] }
    | undefined;
  return (state?.tabGroups ?? []).flatMap((group) =>
    group.map((item) => String(item.path)),
  );
}

// 1) 建组与存成员两份快照都不能带固定标签（AIA-245：pin 属于会话，不属于工作组）。
assert.deepEqual(snapshotPaths(createPayload), [MEMBER_A, MEMBER_B]);
assert.deepEqual(snapshotPaths(membersPayload), [MEMBER_A, MEMBER_B]);

// 2) 标签带仍是「[固定标签][工作组成员…]」，固定标签留在最左且仍是固定态。
assert.deepEqual(
  stripTabs.value.map((item) => item.path),
  [PIN_PATH, MEMBER_A, MEMBER_B],
);
assert.deepEqual(pinnedTabIds.value, ["pin"]);

// 3) 焦点落到新工作组自己的第一个标签（跳过固定标签）。
assert.equal(liveOpenState.value.currentTabGroupIndex, 1);
assert.equal(stripTabs.value[1]?.path, MEMBER_A);

// 没有固定标签时，工作组的第一个标签就是标签带第 0 个。
pinnedTabIds.value = [];
applyLiveOpenState({
  tabGroups: [[tab("c", MEMBER_A)], [tab("d", MEMBER_B)]],
  currentTabGroupIndex: 1,
  currentTabIndex: 0,
});
const plain = await createWorkGroupFromLiveTabs();
assert.equal(plain, "wg-new");
assert.deepEqual(snapshotPaths(membersPayload), [MEMBER_A, MEMBER_B]);
assert.deepEqual(
  stripTabs.value.map((item) => item.path),
  [MEMBER_A, MEMBER_B],
);
assert.equal(liveOpenState.value.currentTabGroupIndex, 0);

// 多固定标签：建组/存成员快照都剔除全部 pin；标签带保持「[pinA][pinB][成员…]」，
// 焦点落到新工作组自己的第一个标签。
const PIN_A = "C:\\Temp\\afm-fixture\\pin-a";
const PIN_B = "C:\\Temp\\afm-fixture\\pin-b";
pinnedTabIds.value = ["pinA", "pinB"];
applyLiveOpenState({
  tabGroups: [
    [tab("pinA", PIN_A)],
    [tab("pinB", PIN_B)],
    [tab("a", MEMBER_A)],
    [tab("b", MEMBER_B)],
  ],
  currentTabGroupIndex: 3,
  currentTabIndex: 0,
});
const multiId = await createWorkGroupFromLiveTabs();
assert.equal(multiId, "wg-new");
assert.deepEqual(snapshotPaths(createPayload), [MEMBER_A, MEMBER_B]);
assert.deepEqual(snapshotPaths(membersPayload), [MEMBER_A, MEMBER_B]);
assert.deepEqual(
  stripTabs.value.map((item) => item.path),
  [PIN_A, PIN_B, MEMBER_A, MEMBER_B],
);
assert.deepEqual(pinnedTabIds.value, ["pinA", "pinB"]);
assert.equal(liveOpenState.value.currentTabGroupIndex, 2);
assert.equal(stripTabs.value[2]?.path, MEMBER_A);

console.log("work-group-create checks OK.");
