// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  clampOpenStateIndices,
  createEmptyOpenState,
  ensurePinnedAtStripStart,
  ensureUniqueTabIds,
  mergePinnedIntoOpenState,
  normalizeRestoredOpenState,
  openStateAfterReorderGroups,
  openStateWithoutPinned,
  pinnedIdsInStripOrder,
  safeOpenStateIndex,
  type WorkGroupOpenState,
  type WorkGroupOpenStateTab,
} from "../src/state/openState/model.ts";
import {
  commitPinnedPersistence,
  hydratePersistedPins,
  isTabPinned,
  pinnedIdOrder,
  pinnedIdSet,
  pinnedTabIds,
  readPinnedSnapshots,
  seedPersistedPinsFromDoc,
  setPinnedTabOrder,
  togglePinnedTab,
  writePinnedSnapshots,
} from "../src/state/tabPins.ts";
import { workGroupDisplayName } from "../src/state/workGroup/name.ts";

const memoryStore = new Map<string, string>();
const localStorageStub = {
  getItem(key: string) {
    return memoryStore.has(key) ? memoryStore.get(key)! : null;
  },
  setItem(key: string, value: string) {
    memoryStore.set(key, String(value));
  },
  removeItem(key: string) {
    memoryStore.delete(key);
  },
};
Object.defineProperty(globalThis, "localStorage", {
  value: localStorageStub,
  configurable: true,
});
memoryStore.clear();

function tab(id: string, path: string): WorkGroupOpenStateTab {
  return { id, name: id, path, type: "directory" };
}

function state(groups: WorkGroupOpenStateTab[][], current = 0): WorkGroupOpenState {
  return {
    tabGroups: groups,
    currentTabGroupIndex: current,
    currentTabIndex: 0,
  };
}

function stripIds(s: WorkGroupOpenState): (string | undefined)[] {
  return s.tabGroups.map((group) => group[0]?.id);
}

// 多 pin：可以固定多个标签，按固定先后追加到固定块末尾。
pinnedTabIds.value = [];
togglePinnedTab("a");
assert.deepEqual(pinnedTabIds.value, ["a"]);
togglePinnedTab("b");
assert.deepEqual(pinnedTabIds.value, ["a", "b"]);
togglePinnedTab("c");
assert.deepEqual(pinnedTabIds.value, ["a", "b", "c"]);
assert.equal(isTabPinned("a"), true);
assert.equal(isTabPinned("b"), true);
assert.equal(isTabPinned("c"), true);
assert.deepEqual([...pinnedIdSet()], ["a", "b", "c"]);
assert.deepEqual(pinnedIdOrder(), ["a", "b", "c"]);

// 取消固定只移除被点的那个，其余固定标签保持原顺序。
togglePinnedTab("b");
assert.deepEqual(pinnedTabIds.value, ["a", "c"]);
assert.equal(isTabPinned("b"), false);
assert.equal(isTabPinned("a"), true);
togglePinnedTab("a");
togglePinnedTab("c");
assert.deepEqual(pinnedTabIds.value, []);
assert.equal(isTabPinned("a"), false);

// setPinnedTabOrder 去空去重，保留固定块内重排后的顺序。
setPinnedTabOrder(["p2", "", "p1", "p2", "p3"]);
assert.deepEqual(pinnedTabIds.value, ["p2", "p1", "p3"]);
pinnedTabIds.value = [];

// Shared / empty ids: pinning one must not light every strip entry.
assert.equal(isTabPinned(""), false);
togglePinnedTab("");
assert.deepEqual(pinnedTabIds.value, []);

const collided = ensureUniqueTabIds(
  state(
    [
      [tab("dup", "C:\\Temp\\afm-fixture\\Downloads")],
      [tab("dup", "C:\\Temp\\afm-fixture\\Administrator")],
      [tab("dup", "C:\\Temp\\afm-fixture\\awam-skills")],
      [tab("ok", "C:\\Temp\\afm-fixture\\OpenMontage")],
    ],
    0,
  ),
);
const collidedIds = collided.tabGroups.map((group) => group[0]?.id);
assert.equal(new Set(collidedIds).size, 4);
assert.equal(collidedIds[0], "dup");
assert.notEqual(collidedIds[1], "dup");
assert.notEqual(collidedIds[2], "dup");

const emptyIds = normalizeRestoredOpenState(
  state([[tab("", "C:\\a")], [tab("", "C:\\b")], [tab("keep", "C:\\c")]], 0),
);
const emptyNormalized = emptyIds.tabGroups.map((group) => group[0]?.id);
assert.ok(emptyNormalized.every((id) => Boolean(id)));
assert.equal(new Set(emptyNormalized).size, 3);

// live: [p1, u1, p2, u2]，当前激活 p2（固定块里的第二个）。
const live = state(
  [
    [tab("p1", "C:\\Temp\\afm-fixture\\pin-a")],
    [tab("u1", "C:\\Temp\\afm-fixture\\old")],
    [tab("p2", "C:\\Temp\\afm-fixture\\pin-b")],
    [tab("u2", "C:\\Temp\\afm-fixture\\old-2")],
  ],
  2,
);
const restored = state(
  [
    [tab("t1", "D:\\Temp\\afm-fixture\\one")],
    [tab("t2", "D:\\Temp\\afm-fixture\\two")],
    [tab("t3", "D:\\Temp\\afm-fixture\\three")],
  ],
  1,
);

// 切换工作组：live 的全部固定标签按固定顺序整体排到目标标签之前，
// 目标工作组已打开的文件夹保持原相对顺序紧随其后；焦点留在原活动 pin 上。
const merged = mergePinnedIntoOpenState(restored, live, ["p1", "p2"]);
assert.deepEqual(stripIds(merged), ["p1", "p2", "t1", "t2", "t3"]);
assert.equal(merged.currentTabGroupIndex, 1);
assert.equal(
  merged.tabGroups.filter((group) => group[0]?.id === "p1" || group[0]?.id === "p2").length,
  2,
);

// 固定块顺序以传入的 pinnedOrder 为准（与 live strip 中的位置无关）。
const mergedReorderedPins = mergePinnedIntoOpenState(restored, live, ["p2", "p1"]);
assert.deepEqual(stripIds(mergedReorderedPins), ["p2", "p1", "t1", "t2", "t3"]);
assert.equal(mergedReorderedPins.currentTabGroupIndex, 0);

// live 活动标签不是 pin 时，焦点跟随目标工作组自己的活动标签（偏移固定块长度）。
const liveActiveUnpinned = state(
  [
    [tab("p1", "C:\\Temp\\afm-fixture\\pin-a")],
    [tab("u1", "C:\\Temp\\afm-fixture\\old")],
    [tab("p2", "C:\\Temp\\afm-fixture\\pin-b")],
  ],
  1,
);
const mergedFocusTarget = mergePinnedIntoOpenState(restored, liveActiveUnpinned, ["p1", "p2"]);
assert.deepEqual(stripIds(mergedFocusTarget), ["p1", "p2", "t1", "t2", "t3"]);
assert.equal(mergedFocusTarget.currentTabGroupIndex, 1 + 2);
assert.equal(mergedFocusTarget.tabGroups[mergedFocusTarget.currentTabGroupIndex]?.[0]?.id, "t2");

// 保存工作组快照时剔除全部固定标签，普通标签保持相对顺序。
const saved = openStateWithoutPinned(live, new Set(["p1", "p2"]));
assert.deepEqual(stripIds(saved), ["u1", "u2"]);
assert.equal(saved.currentTabGroupIndex, 0);

// 单个 pin 的既有语义不变。
const mergedSingle = mergePinnedIntoOpenState(restored, live, ["p1"]);
assert.deepEqual(stripIds(mergedSingle), ["p1", "t1", "t2", "t3"]);

// 目标 WG strip 更短时，固定块仍在最左，不会贴尾。
const shortRestored = state([[tab("only", "D:\\Temp\\afm-fixture\\only")]], 0);
const shortMerged = mergePinnedIntoOpenState(
  shortRestored,
  state(
    [
      [tab("a", "C:\\a")],
      [tab("b", "C:\\b")],
      [tab("pin", "C:\\pin")],
      [tab("c", "C:\\c")],
    ],
    1,
  ),
  ["pin"],
);
assert.deepEqual(stripIds(shortMerged), ["pin", "only"]);
assert.equal(shortMerged.currentTabGroupIndex, 1);

// 目标 WG strip 更长时，固定块仍在最左，不插进中间。
const longRestored = state(
  [
    [tab("t1", "D:\\1")],
    [tab("t2", "D:\\2")],
    [tab("t3", "D:\\3")],
    [tab("t4", "D:\\4")],
    [tab("t5", "D:\\5")],
  ],
  3,
);
const longMerged = mergePinnedIntoOpenState(
  longRestored,
  state([[tab("pin", "C:\\pin")], [tab("x", "C:\\x")]], 0),
  ["pin"],
);
assert.deepEqual(stripIds(longMerged), ["pin", "t1", "t2", "t3", "t4", "t5"]);
assert.equal(longMerged.currentTabGroupIndex, 0);

const untouched = mergePinnedIntoOpenState(restored, live, []);
assert.equal(untouched.tabGroups.length, 3);
assert.equal(untouched.currentTabGroupIndex, 1);

const duplicated = mergePinnedIntoOpenState(
  state([[tab("p1", "C:\\Temp\\afm-fixture\\pin-a")], [tab("t1", "D:\\Temp\\afm-fixture\\one")]], 0),
  live,
  ["p1"],
);
assert.equal(duplicated.tabGroups.filter((group) => group[0]?.id === "p1").length, 1);
assert.equal(stripIds(duplicated)[0], "p1");

assert.deepEqual(openStateWithoutPinned(createEmptyOpenState(), new Set(["p1"])).tabGroups, []);

// AIA-228: pinning the active (or earlier) tab must not emit a negative index —
// Rust deserializes currentTabGroupIndex as usize and rejects -1, blocking WG switch.
const activePinned = openStateWithoutPinned(
  state(
    [[tab("p1", "C:\\Temp\\afm-fixture\\pin-a")], [tab("u1", "C:\\Temp\\afm-fixture\\keep")]],
    0,
  ),
  new Set(["p1"]),
);
assert.equal(activePinned.currentTabGroupIndex, 0);
assert.ok(activePinned.currentTabGroupIndex >= 0);
assert.deepEqual(stripIds(activePinned), ["u1"]);

const earlierPinned = openStateWithoutPinned(
  state(
    [
      [tab("p1", "C:\\Temp\\afm-fixture\\pin-a")],
      [tab("u1", "C:\\Temp\\afm-fixture\\keep")],
      [tab("u2", "C:\\Temp\\afm-fixture\\keep-2")],
    ],
    2,
  ),
  new Set(["p1"]),
);
assert.equal(earlierPinned.currentTabGroupIndex, 1);
assert.deepEqual(stripIds(earlierPinned), ["u1", "u2"]);

// 多个固定标签都在活动标签之前：下标按剔除数量整体前移。
const twoPinsBeforeActive = openStateWithoutPinned(
  state(
    [
      [tab("p1", "C:\\p1")],
      [tab("p2", "C:\\p2")],
      [tab("u1", "C:\\u1")],
      [tab("u2", "C:\\u2")],
    ],
    3,
  ),
  new Set(["p1", "p2"]),
);
assert.deepEqual(stripIds(twoPinsBeforeActive), ["u1", "u2"]);
assert.equal(twoPinsBeforeActive.currentTabGroupIndex, 1);

const onlyPinned = openStateWithoutPinned(
  state([[tab("p1", "C:\\Temp\\afm-fixture\\pin-a")]], 0),
  new Set(["p1"]),
);
assert.deepEqual(onlyPinned.tabGroups, []);
assert.equal(onlyPinned.currentTabGroupIndex, 0);

const switchWithActivePin = mergePinnedIntoOpenState(
  state([[tab("t1", "D:\\Temp\\afm-fixture\\one")]], 0),
  state(
    [[tab("p1", "C:\\Temp\\afm-fixture\\pin-a")], [tab("u1", "C:\\Temp\\afm-fixture\\old")]],
    0,
  ),
  ["p1"],
);
assert.ok(switchWithActivePin.currentTabGroupIndex >= 0);
assert.deepEqual(stripIds(switchWithActivePin), ["p1", "t1"]);
assert.equal(switchWithActivePin.currentTabGroupIndex, 0);

assert.equal(
  workGroupDisplayName({ name: "Default", isDefault: true }, "默认工作组"),
  "默认工作组",
);
assert.equal(
  workGroupDisplayName({ name: "Photos", isDefault: false }, "默认工作组"),
  "Photos",
);

// AIA-245: non-finite indices must not survive clamp (JSON would emit null → Rust usize fail).
assert.equal(safeOpenStateIndex(Number.NaN), 0);
assert.equal(safeOpenStateIndex(Number.POSITIVE_INFINITY), 0);
assert.equal(safeOpenStateIndex(-3.7), 0);
assert.equal(safeOpenStateIndex(2.9), 2);
assert.equal(safeOpenStateIndex(null), 0);
assert.equal(safeOpenStateIndex(undefined), 0);

const nanClamped = clampOpenStateIndices(
  state([[tab("u1", "C:\\Temp\\afm-fixture\\keep")]], Number.NaN),
);
assert.equal(nanClamped.currentTabGroupIndex, 0);
assert.equal(JSON.parse(JSON.stringify(nanClamped)).currentTabGroupIndex, 0);

const leavingAfterActivePin = openStateWithoutPinned(
  state(
    [
      [tab("p1", "C:\\Temp\\afm-fixture\\pin-a")],
      [tab("u1", "C:\\Temp\\afm-fixture\\keep")],
    ],
    0,
  ),
  new Set(["p1"]),
);
const ipcPayload = JSON.parse(JSON.stringify(leavingAfterActivePin));
assert.equal(typeof ipcPayload.currentTabGroupIndex, "number");
assert.ok(ipcPayload.currentTabGroupIndex >= 0);
assert.notEqual(ipcPayload.currentTabGroupIndex, null);

// ensurePinnedAtStripStart：固定块按给定固定顺序排到最左，普通标签保持原相对顺序。
const drifted = state(
  [
    [tab("a", "C:\\a")],
    [tab("b", "C:\\b")],
    [tab("pin", "C:\\pin")],
  ],
  1,
);
const snapped = ensurePinnedAtStripStart(drifted, ["pin"]);
assert.deepEqual(stripIds(snapped), ["pin", "a", "b"]);
assert.equal(snapped.currentTabGroupIndex, 2);
assert.equal(snapped.tabGroups[2]?.[0]?.id, "b");

const alreadyLeft = ensurePinnedAtStripStart(
  state([[tab("pin", "C:\\pin")], [tab("a", "C:\\a")]], 1),
  ["pin"],
);
assert.deepEqual(stripIds(alreadyLeft), ["pin", "a"]);
assert.equal(alreadyLeft.currentTabGroupIndex, 1);

// 多 pin 乱序：固定块内的顺序跟随 pinnedOrder，普通标签顺序保持不变，焦点跟随原活动标签。
const scattered = state(
  [
    [tab("a", "C:\\a")],
    [tab("p1", "C:\\p1")],
    [tab("b", "C:\\b")],
    [tab("p2", "C:\\p2")],
    [tab("c", "C:\\c")],
  ],
  2,
);
const orderedPins = ensurePinnedAtStripStart(scattered, ["p2", "p1"]);
assert.deepEqual(stripIds(orderedPins), ["p2", "p1", "a", "b", "c"]);
assert.equal(orderedPins.currentTabGroupIndex, 3);
assert.equal(orderedPins.tabGroups[3]?.[0]?.id, "b");

// pinnedIdsInStripOrder 给出 strip 内的固定顺序。
assert.deepEqual(pinnedIdsInStripOrder(scattered, new Set(["p1", "p2"])), ["p1", "p2"]);

// 拖拽后强制把固定块钉回最左（模拟 reorderNavigatorTabs）。
const afterDrag = openStateAfterReorderGroups(
  state(
    [
      [tab("pin", "C:\\pin")],
      [tab("a", "C:\\a")],
      [tab("b", "C:\\b")],
    ],
    0,
  ),
  0,
  2,
);
assert.deepEqual(stripIds(afterDrag), ["a", "b", "pin"]);
const afterSnap = ensurePinnedAtStripStart(afterDrag, ["pin"]);
assert.deepEqual(stripIds(afterSnap), ["pin", "a", "b"]);
assert.equal(afterSnap.currentTabGroupIndex, 0);

// 固定块内拖动：顺序回写到 pinnedTabIds，焦点跟随被拖的固定标签。
pinnedTabIds.value = ["p1", "p2"];
const pinDragLive = state(
  [
    [tab("p1", "C:\\p1")],
    [tab("p2", "C:\\p2")],
    [tab("u1", "C:\\u1")],
  ],
  0,
);
const draggedPin = openStateAfterReorderGroups(pinDragLive, 0, 1);
assert.deepEqual(stripIds(draggedPin), ["p2", "p1", "u1"]);
const nextPinnedOrder = pinnedIdsInStripOrder(draggedPin, pinnedIdSet());
assert.deepEqual(nextPinnedOrder, ["p2", "p1"]);
setPinnedTabOrder(nextPinnedOrder);
const settledPinDrag = ensurePinnedAtStripStart(draggedPin, pinnedIdOrder());
assert.deepEqual(stripIds(settledPinDrag), ["p2", "p1", "u1"]);
assert.equal(settledPinDrag.currentTabGroupIndex, 1);
assert.equal(settledPinDrag.tabGroups[1]?.[0]?.id, "p1");

// 普通标签被拖进固定块：固定块整体仍压在普通标签之前，普通标签只交换自己的相对顺序。
pinnedTabIds.value = ["p1", "p2"];
const unpinnedDrag = openStateAfterReorderGroups(
  state(
    [
      [tab("p1", "C:\\p1")],
      [tab("p2", "C:\\p2")],
      [tab("u1", "C:\\u1")],
      [tab("u2", "C:\\u2")],
    ],
    2,
  ),
  3,
  0,
);
assert.deepEqual(stripIds(unpinnedDrag), ["u2", "p1", "p2", "u1"]);
const unpinnedOrder = pinnedIdsInStripOrder(unpinnedDrag, pinnedIdSet());
assert.deepEqual(unpinnedOrder, ["p1", "p2"]);
setPinnedTabOrder(unpinnedOrder);
const settledUnpinnedDrag = ensurePinnedAtStripStart(unpinnedDrag, pinnedIdOrder());
assert.deepEqual(stripIds(settledUnpinnedDrag), ["p1", "p2", "u2", "u1"]);
pinnedTabIds.value = [];

// 持久化：多固定标签按固定顺序写入快照；stripIndex 恒为 0。
memoryStore.clear();
pinnedTabIds.value = [];
writePinnedSnapshots([]);
assert.deepEqual(readPinnedSnapshots(), []);

const persistLive = state(
  [
    [tab("keep", "C:\\Temp\\afm-fixture\\keep")],
    [tab("pinA", "C:\\Temp\\afm-fixture\\pinned-a")],
    [tab("pinB", "C:\\Temp\\afm-fixture\\pinned-b")],
  ],
  0,
);
pinnedTabIds.value = ["pinB", "pinA"];
commitPinnedPersistence(persistLive);
assert.deepEqual(readPinnedSnapshots(), [
  {
    path: "C:\\Temp\\afm-fixture\\pinned-b",
    type: "directory",
    name: "pinB",
    stripIndex: 0,
  },
  {
    path: "C:\\Temp\\afm-fixture\\pinned-a",
    type: "directory",
    name: "pinA",
    stripIndex: 0,
  },
]);

// 取消其中一个固定标签后只保留剩下的快照。
togglePinnedTab("pinA");
assert.deepEqual(pinnedTabIds.value, ["pinB"]);
commitPinnedPersistence(persistLive);
assert.deepEqual(
  readPinnedSnapshots().map((snap) => snap.path),
  ["C:\\Temp\\afm-fixture\\pinned-b"],
);

// 即使快照曾带非 0 下标，读入仍归一为 0，多条顺序保留。
writePinnedSnapshots([
  {
    path: "C:\\Temp\\afm-fixture\\pinned-b",
    type: "directory",
    name: "pinB",
    stripIndex: 99,
  },
  {
    path: "C:\\Temp\\afm-fixture\\pinned-a",
    type: "directory",
    name: "pinA",
    stripIndex: 42,
  },
]);
assert.deepEqual(
  readPinnedSnapshots().map((snap) => [snap.path, snap.stripIndex]),
  [
    ["C:\\Temp\\afm-fixture\\pinned-b", 0],
    ["C:\\Temp\\afm-fixture\\pinned-a", 0],
  ],
);

// 冷启动：两个固定标签按持久化顺序合并到 WG 标签之前；同路径已有标签复用，不重复新建。
pinnedTabIds.value = [];
const coldRestored = state(
  [
    [tab("wg", "D:\\Temp\\afm-fixture\\wg-only")],
    [tab("pinA-existing", "C:\\Temp\\afm-fixture\\pinned-a")],
    [tab("tail", "D:\\Temp\\afm-fixture\\tail")],
  ],
  2,
);
const hydrated = hydratePersistedPins(coldRestored);
assert.deepEqual(
  hydrated.state.tabGroups.map((group) => group[0]?.path),
  [
    "C:\\Temp\\afm-fixture\\pinned-b",
    "C:\\Temp\\afm-fixture\\pinned-a",
    "D:\\Temp\\afm-fixture\\wg-only",
    "D:\\Temp\\afm-fixture\\tail",
  ],
);
assert.deepEqual(hydrated.pinnedIds, [
  hydrated.state.tabGroups[0]?.[0]?.id,
  "pinA-existing",
]);
assert.deepEqual(pinnedTabIds.value, hydrated.pinnedIds);
assert.equal(isTabPinned(hydrated.pinnedIds[0]!), true);
assert.equal(isTabPinned(hydrated.pinnedIds[1]!), true);
// 不抢占原焦点：原活动标签 tail 挪动后仍处于活动位。
const hydratedActiveId =
  hydrated.state.tabGroups[hydrated.state.currentTabGroupIndex]?.[0]?.id;
assert.equal(hydratedActiveId, "tail");
assert.equal(hydrated.state.currentTabGroupIndex, 3);

// 冷启动：活跃 WG 已有同路径普通标签 → 复用并挪到最左；多个 pin 保持持久化顺序。
pinnedTabIds.value = [];
writePinnedSnapshots([
  {
    path: "D:\\Temp\\afm-fixture\\tail",
    type: "directory",
    name: "tail",
    stripIndex: 0,
  },
  {
    path: "D:\\Temp\\afm-fixture\\wg-only",
    type: "directory",
    name: "wg",
    stripIndex: 0,
  },
]);
const reuseHydrated = hydratePersistedPins(
  state(
    [
      [tab("other", "D:\\Temp\\afm-fixture\\other")],
      [tab("wg", "D:\\Temp\\afm-fixture\\wg-only")],
      [tab("tail", "D:\\Temp\\afm-fixture\\tail")],
    ],
    2,
  ),
);
assert.deepEqual(stripIds(reuseHydrated.state), ["tail", "wg", "other"]);
assert.deepEqual(reuseHydrated.pinnedIds, ["tail", "wg"]);
assert.equal(reuseHydrated.state.currentTabGroupIndex, 0);
assert.equal(reuseHydrated.state.tabGroups[0]?.[0]?.id, "tail");

// 冷启动：空 strip 时按持久化顺序重建全部固定标签。
pinnedTabIds.value = [];
const emptyHydrated = hydratePersistedPins(createEmptyOpenState());
assert.deepEqual(
  emptyHydrated.state.tabGroups.map((group) => group[0]?.path),
  ["D:\\Temp\\afm-fixture\\tail", "D:\\Temp\\afm-fixture\\wg-only"],
);
assert.deepEqual(
  emptyHydrated.pinnedIds,
  emptyHydrated.state.tabGroups.map((group) => group[0]?.id),
);
assert.equal(emptyHydrated.state.currentTabGroupIndex, 0);

// 取消固定一个，再提交一次快照：只剩另一个。
togglePinnedTab(emptyHydrated.pinnedIds[0]!);
commitPinnedPersistence(emptyHydrated.state);
assert.deepEqual(
  readPinnedSnapshots().map((snap) => snap.path),
  ["D:\\Temp\\afm-fixture\\wg-only"],
);

// 种子：新数组字段优先；旧单值 pinnedTab 也能读入；localStorage 旧数据多条迁移。
seedPersistedPinsFromDoc(
  [
    { path: "E:\\a", name: "a", type: "directory", stripIndex: 0 },
    { path: "E:\\b", name: "b", type: "directory", stripIndex: 0 },
  ],
  null,
);
assert.deepEqual(
  readPinnedSnapshots().map((snap) => snap.path),
  ["E:\\a", "E:\\b"],
);
seedPersistedPinsFromDoc(undefined, {
  path: "E:\\legacy",
  name: "legacy",
  type: "directory",
  stripIndex: 0,
});
assert.deepEqual(
  readPinnedSnapshots().map((snap) => snap.path),
  ["E:\\legacy"],
);
memoryStore.set(
  "afm.pinnedTabs.v1",
  JSON.stringify([
    { path: "E:\\old-a", name: "old-a", type: "directory", stripIndex: 0 },
    { path: "E:\\old-b", name: "old-b", type: "directory", stripIndex: 0 },
  ]),
);
seedPersistedPinsFromDoc(undefined, undefined);
assert.deepEqual(
  readPinnedSnapshots().map((snap) => snap.path),
  ["E:\\old-a", "E:\\old-b"],
);
memoryStore.clear();

console.log("tab-pin checks OK.");
