<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "vue-router";
import {
  activeWorkGroupId,
  cancelOpenStatePersist,
  hydrateWorkGroups,
  liveOpenState,
  openOrFocusNavigatorTab,
  rememberHydratedWorkGroups,
  reorderNavigatorTabs,
  restoreWorkGroupOpenState,
  snapshotLeavingOpenState,
  snapshotLiveOpenState,
} from "../state/navigatorBrowse";
import { displayNameFromPath } from "../state/openState";
import type { WorkGroupOpenState } from "../state/openState";
import { normalizePathKey } from "../state/pathKey";
import { isTabPinned } from "../state/tabPins";
import { ensureWorkGroupActive, pendingRenameWorkGroupId, workGroupDisplayName } from "../state/workGroup";
import { workGroupsDoc } from "../state/workGroup";
import { createListPointerReorder } from "../state/listPointerReorder";
import {
  canDropTabToMembers,
  isDirectoryTab,
  reorderTabGroupIndices,
} from "../state/workGroupTabOrder";
import FluentIcon from "../components/icons/FluentIcon.vue";
import HelpLink from "../help/components/HelpLink.vue";
import HintBubble from "../help/components/HintBubble.vue";
import {
  recordListMenuOpen,
  recordListReorderDone,
  recordListRenameDblclick,
  recordWgAddTabToMembers,
  recordWgCopyPath,
  recordWgSaveMembers,
  recordWgTabDropToMembersDone,
  recordWgTabReorderDone,
  recordWorkGroupSwitch,
} from "../help/tips/index.ts";
import { openConfirmDialog } from "../state/confirmDialog";
import {
  DISPLAY_NAME_LIMITS,
  invalidNameMessage,
  normalizeDisplayName,
} from "../state/displayName";
import { toastError, toastInfo, toastSuccess } from "../state/toast";
import { EXAMPLE_WORK_GROUP_ID } from "../config/examples.ts";

const { t } = useI18n();
const router = useRouter();

type WorkGroup = {
  id: string;
  name: string;
  isDefault: boolean;
  memberPaths: string[];
  openState: WorkGroupOpenState | null;
};

type UserWorkGroups = {
  workGroups: WorkGroup[];
  activeWorkGroupId: string;
};

type SoftNotice = {
  kind: string;
  workGroupId: string;
  openedMemberPaths: string[];
};

type SilentSwitchResult = {
  document: UserWorkGroups;
  openStateToRestore: WorkGroupOpenState | null;
  requireSavePrompt: boolean;
  relativeMemberPathsToOpen: string[];
  notice: SoftNotice | null;
};

const document = ref<UserWorkGroups | null>(null);
const error = ref<string | null>(null);
const newName = ref("");
const memberPath = ref("");
const loading = ref(false);

const active = computed(
  () =>
    document.value?.workGroups.find((g) => g.id === document.value?.activeWorkGroupId) ?? null,
);

const liveTabs = computed(() => (liveOpenState.value?.tabGroups ?? []).flat());

/** 成员路径比较键：原生分隔符 + 忽略末尾分隔符 + 大小写不敏感（与后端一致）。 */
function memberPathKey(path: string): string {
  const text = (path ?? "").trim();
  const withoutTail = text.replace(/[\\/]+$/, "");
  const kept =
    withoutTail.length >= 2 && !/^[a-z]:$/i.test(withoutTail) ? withoutTail : text;
  return normalizePathKey(kept);
}

const memberPathKeys = computed(
  () => new Set((active.value?.memberPaths ?? []).map(memberPathKey)),
);

/** 这个打开的标签是否已经是固定成员。 */
function isHardMember(path: string): boolean {
  return memberPathKeys.value.has(memberPathKey(path));
}

/** 只有普通文件夹标签能作为固定成员（guide / 回收站 / provider 不是文件夹）。 */
function canBeMember(tab: { type?: string }): boolean {
  return isDirectoryTab(tab);
}

function pathLabel(path: string): string {
  return displayNameFromPath(path);
}

/**
 * 点击成员 / 运行标签：优先切到该标签所属工作组，再跳到该组已打开的标签；
 * 成员还没打开时 openOrFocusNavigatorTab 会新建标签。
 */
async function openPathInNavigator(path: string, workGroupId?: string | null) {
  pathMenuPath.value = null;
  const targetId = workGroupId === undefined ? (active.value?.id ?? null) : workGroupId;
  const switchCode = await ensureWorkGroupActive(targetId);
  if (switchCode) {
    // 错误码必须落到用户语言，不能把裸后端码怼到界面上。
    const msg =
      switchCode === "REQUIRE_SAVE_PROMPT"
        ? t("workGroups.errorSavePrompt")
        : switchCode === "WORK_GROUP_SWITCH_FAILED"
          ? t("workGroups.errorSwitchFailed")
          : switchCode;
    error.value = msg;
    toastError(msg);
    return;
  }
  await openOrFocusNavigatorTab(path);
  await router.push("/navigator");
}

/** 次要动作：在系统资源管理器中打开路径（不阻塞 UI）。 */
async function openPathInSystemExplorer(path: string) {
  pathMenuPath.value = null;
  const text = path.trim();
  if (!text) return;
  try {
    const result = await invoke<{ success: boolean; error: string | null }>(
      "open_path_default",
      { path: text },
    );
    if (!result.success) {
      const msg = result.error || t("contextMenu.opFailed");
      error.value = msg;
      toastError(msg);
      return;
    }
    toastSuccess(t("projects.noticeOpenedInSystemExplorer"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  }
}

/** AIA-276: paint from chrome hydrate cache, then reconcile. */
function paintWorkGroupsFromCache(): boolean {
  const cached = workGroupsDoc.value;
  if (!cached) return false;
  document.value = cached as UserWorkGroups;
  activeWorkGroupId.value = cached.activeWorkGroupId;
  loading.value = false;
  return true;
}

async function refresh() {
  error.value = null;
  const hadCache = paintWorkGroupsFromCache();
  if (!hadCache) loading.value = true;
  try {
    const doc = await hydrateWorkGroups({ force: true });
    rememberHydratedWorkGroups(doc);
    workGroupsDoc.value = doc;
    document.value = doc as UserWorkGroups;
    activeWorkGroupId.value = doc.activeWorkGroupId;
    const current = doc.workGroups.find((g) => g.id === doc.activeWorkGroupId);
    // Prefer live Navigator strip; seed from disk only when strip is empty.
    if (!liveOpenState.value.tabGroups.length && current?.openState) {
      await restoreWorkGroupOpenState(doc.activeWorkGroupId, current.openState);
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

const creating = ref(false);

async function createGroup() {
  // 双击/连按回车不允许并发建组：后端会真的建出两个。
  if (creating.value) return;
  const message = invalidNameMessage(newName.value, DISPLAY_NAME_LIMITS.workGroup);
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  error.value = null;
  creating.value = true;
  try {
    const result = await invoke<SilentSwitchResult>("work_groups_create", {
      name: newName.value.trim() || null,
      liveOpenState: snapshotLeavingOpenState(),
    });
    if (result.requireSavePrompt) {
      const msg = t("workGroups.errorSavePrompt");
      error.value = msg;
      toastError(msg);
      return;
    }
    document.value = result.document;
    if (result.notice) {
      toastInfo(
        t("workGroups.softSync", { paths: result.notice.openedMemberPaths.join(", ") }),
      );
    }
    await restoreWorkGroupOpenState(
      result.document.activeWorkGroupId,
      result.openStateToRestore,
    );
    // 成功才清空输入：失败时用户输入的名字不该被吞掉。
    newName.value = "";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  } finally {
    creating.value = false;
  }
}

async function reorderGroups(fromId: string, toId: string) {
  error.value = null;
  try {
    const next = await invoke<UserWorkGroups>("work_groups_reorder", {
      fromId,
      toId,
    });
    document.value = next;
    rememberHydratedWorkGroups(next);
    workGroupsDoc.value = next;
    recordListReorderDone();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    toastError(error.value);
  }
}

/** C3 non-drag alternative: move one list item up/down via the same reorder IPC. */
function canMoveGroup(groupId: string, delta: number): boolean {
  const list = document.value?.workGroups ?? [];
  const idx = list.findIndex((group) => group.id === groupId);
  if (idx < 0) return false;
  return idx + delta >= 0 && idx + delta < list.length;
}

async function moveGroupByStep(groupId: string, delta: number) {
  const list = document.value?.workGroups ?? [];
  const idx = list.findIndex((group) => group.id === groupId);
  const target = idx >= 0 ? list[idx + delta] : undefined;
  listMoreOpenId.value = null;
  moreMenuOpen.value = false;
  if (!target) return;
  await reorderGroups(groupId, target.id);
}

const {
  dragFromId: listDragFromId,
  dragOverId: listDragOverId,
  dragMoved: listDragMoved,
  dragPreview: listDragPreview,
  dropEdge: listDropEdge,
  landedId: listLandedId,
  onPointerDown: onListPointerDown,
  shouldSuppressActivate: shouldSuppressGroupActivate,
  dispose: disposeListReorder,
} = createListPointerReorder({
  onReorder: reorderGroups,
  getPreview: (itemId) => {
    const group = document.value?.workGroups.find((item) => item.id === itemId);
    if (!group) return null;
    return {
      label: workGroupDisplayName(group, t("workGroups.defaultName")),
      meta: group.isDefault
        ? t("workGroups.defaultHint")
        : t("workGroups.membersCount", { count: group.memberPaths.length }),
    };
  },
});

async function onGroupActivate(targetId: string) {
  if (shouldSuppressGroupActivate()) return;
  await silentSwitch(targetId);
}

async function silentSwitch(targetId: string) {
  error.value = null;
  const priorDoc = document.value;
  if (!targetId || targetId === priorDoc?.activeWorkGroupId) return;
  // AIA-259: paint strip from local cache before awaiting silent-switch disk IPC.
  cancelOpenStatePersist();
  const leaving = snapshotLeavingOpenState();
  const cachedTarget = priorDoc?.workGroups.find((g) => g.id === targetId);
  let paintedOptimistic = false;
  if (priorDoc && cachedTarget) {
    document.value = { ...priorDoc, activeWorkGroupId: targetId };
    activeWorkGroupId.value = targetId;
    await restoreWorkGroupOpenState(targetId, cachedTarget.openState);
    paintedOptimistic = true;
  }
  try {
    const result = await invoke<SilentSwitchResult>("work_groups_silent_switch", {
      targetWorkGroupId: targetId,
      liveOpenState: leaving,
    });
    if (result.requireSavePrompt) {
      if (paintedOptimistic && priorDoc) {
        document.value = priorDoc;
        workGroupsDoc.value = priorDoc;
        activeWorkGroupId.value = priorDoc.activeWorkGroupId;
        const prior = priorDoc.workGroups.find((g) => g.id === priorDoc.activeWorkGroupId);
        await restoreWorkGroupOpenState(
          priorDoc.activeWorkGroupId,
          prior?.openState ?? leaving,
        );
      }
      const msg = t("workGroups.errorSavePrompt");
      error.value = msg;
      toastError(msg);
      return;
    }
    document.value = result.document;
    // 同步 chrome 展示缓存：成员标签点击以运行时 WG 为准，避免缓存过期误判。
    rememberHydratedWorkGroups(result.document);
    workGroupsDoc.value = result.document;
    if (result.notice) {
      toastInfo(
        t("workGroups.softSync", { paths: result.notice.openedMemberPaths.join(", ") }),
      );
    }
    await restoreWorkGroupOpenState(
      result.document.activeWorkGroupId,
      result.openStateToRestore,
      { reveal: !paintedOptimistic },
    );
    recordWorkGroupSwitch({
      groupId: result.document.activeWorkGroupId,
      groupCount: result.document.workGroups.length,
      liveTabs: liveTabs.value.length,
    });
  } catch (err) {
    if (paintedOptimistic && priorDoc) {
      document.value = priorDoc;
      workGroupsDoc.value = priorDoc;
      activeWorkGroupId.value = priorDoc.activeWorkGroupId;
      const prior = priorDoc.workGroups.find((g) => g.id === priorDoc.activeWorkGroupId);
      await restoreWorkGroupOpenState(
        priorDoc.activeWorkGroupId,
        prior?.openState ?? leaving,
      );
    }
    error.value = err instanceof Error ? err.message : String(err);
    toastError(error.value);
  }
}

const addingMember = ref(false);

async function addMember() {
  if (!active.value || !memberPath.value.trim() || addingMember.value) return;
  error.value = null;
  addingMember.value = true;
  try {
    const [nextDoc, nextOpen, soft] = await invoke<
      [UserWorkGroups, WorkGroupOpenState, SoftNotice | null]
    >("work_groups_add_member", {
      workGroupId: active.value.id,
      memberPath: memberPath.value.trim(),
      // AIA-245：剥离固定标签，避免 pin 组被写入该工作组的 openState 落盘。
      liveOpenState: snapshotLeavingOpenState(),
    });
    document.value = nextDoc;
    if (soft) {
      toastInfo(t("workGroups.softSync", { paths: soft.openedMemberPaths.join(", ") }));
    }
    memberPath.value = "";
    await restoreWorkGroupOpenState(active.value.id, nextOpen);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  } finally {
    addingMember.value = false;
  }
}

const savingMembers = ref(false);

async function saveMembersFromTabs() {
  if (!active.value || savingMembers.value) return;
  error.value = null;
  savingMembers.value = true;
  try {
    document.value = await invoke<UserWorkGroups>(
      "work_groups_save_members_from_open_state",
      {
        workGroupId: active.value.id,
        // AIA-245：固定标签属于会话而非工作组，成员表里不收编它
        // （收编后回到本组会多出一个同路径普通标签）。
        liveOpenState: snapshotLeavingOpenState(),
      },
    );
    toastSuccess(t("workGroups.membersSavedFromTabs"));
    recordWgSaveMembers(liveTabs.value.length);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  } finally {
    savingMembers.value = false;
  }
}

/**
 * 把某个打开的标签提升为固定成员（追加语义：只加这一个，不动其它成员）。
 * 后端 add_member 会顺带把成员补进运行时 Open State；这里标签本来就开着，
 * 因此正常不会新开标签，也不会动焦点。
 */
async function addTabToMembers(
  tab: { id: string; path: string; name?: string },
  source: "button" | "drop" = "button",
) {
  if (!active.value) return;
  const path = (tab.path ?? "").trim();
  if (!path || isHardMember(path)) return;
  error.value = null;
  try {
    // AIA-245：固定标签属于会话而非工作组，常规剥离 pin 再下发；
    // 点到的正是 pin 本身时带全量快照，否则后端会当成"未打开"再开一个同路径标签。
    const liveOpenState = isTabPinned(tab.id)
      ? snapshotLiveOpenState()
      : snapshotLeavingOpenState();
    const [nextDoc, nextOpen, soft] = await invoke<
      [UserWorkGroups, WorkGroupOpenState, SoftNotice | null]
    >("work_groups_add_member", {
      workGroupId: active.value.id,
      memberPath: path,
      liveOpenState,
    });
    document.value = nextDoc;
    rememberHydratedWorkGroups(nextDoc);
    workGroupsDoc.value = nextDoc;
    if (soft) {
      toastInfo(t("workGroups.softSync", { paths: soft.openedMemberPaths.join(", ") }));
      await restoreWorkGroupOpenState(active.value.id, nextOpen);
    }
    toastSuccess(
      t("workGroups.addedTabToMembers", { name: tab.name || pathLabel(path) }),
    );
    if (source === "drop") {
      recordWgTabDropToMembersDone();
    } else {
      recordWgAddTabToMembers(liveTabs.value.length);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  }
}

/** 按 id 找当前运行时打开的标签。 */
function liveTabById(tabId: string): (typeof liveTabs.value)[number] | null {
  return liveTabs.value.find((tab) => tab.id === tabId) ?? null;
}

/** 把标签 id 映射到 Navigator 页组下标后重排 —— 同步真正已打开标签的顺序。 */
async function reorderLiveTabs(fromTabId: string, toTabId: string) {
  const pair = reorderTabGroupIndices(
    liveOpenState.value.tabGroups,
    fromTabId,
    toTabId,
  );
  if (!pair) return;
  await reorderNavigatorTabs(pair.from, pair.to);
  recordWgTabReorderDone();
}

const MEMBER_DROP_ZONE_ID = "work-group-members";

/** 悬停高亮目标区：文件夹标签都可拖入（已是成员的落点由 onDrop 去重跳过）。 */
function canDropLiveTabToMembers(tabId: string, _targetId: string): boolean {
  const tab = liveTabById(tabId);
  return !!tab && isDirectoryTab(tab);
}

const {
  dragFromId: tabDragFromId,
  dragOverId: tabDragOverId,
  dragMoved: tabDragMoved,
  dragPreview: tabDragPreview,
  dropTargetId: tabDropTargetId,
  onPointerDown: onTabPointerDown,
  dispose: disposeTabDrag,
} = createListPointerReorder({
  itemSelector: "[data-wg-tab-id]",
  itemIdAttribute: "data-wg-tab-id",
  getPreview: (tabId) => {
    const tab = liveTabById(tabId);
    if (!tab) return null;
    return { label: tab.name || pathLabel(tab.path), meta: tab.path };
  },
  onReorder: reorderLiveTabs,
  dropTargets: {
    selector: "[data-wg-member-drop]",
    targetAttribute: "data-wg-member-drop",
    canDrop: (tabId, targetId) => canDropLiveTabToMembers(tabId, targetId),
    onDrop: async (tabId) => {
      const tab = liveTabById(tabId);
      if (!tab || !canDropTabToMembers(tab, isHardMember)) return;
      await addTabToMembers(tab, "drop");
    },
  },
});

/** 固定标签同样可拖动：固定块内可互换顺序，固定块整体始终压在普通标签之前（由 reorderNavigatorTabs 规整）。 */
function onLiveTabPointerDown(event: PointerEvent, tab: { id: string }) {
  onTabPointerDown(event, tab.id);
}

const tabDragActive = computed(
  () => tabDragMoved.value && tabDragFromId.value != null,
);

/**
 * 只要托起的是文件夹标签，成员整区就显示虚线框作为拖放提示；
 * 已是成员的标签同样给提示（实际落下时 addTabToMembers 自会去重跳过）。
 */
const memberDropReady = computed(() => {
  if (!tabDragActive.value || !tabDragFromId.value) return false;
  return isDirectoryTab(liveTabById(tabDragFromId.value));
});

async function removeMember(path: string) {
  if (!active.value) return;
  error.value = null;
  try {
    document.value = await invoke<UserWorkGroups>("work_groups_remove_member", {
      workGroupId: active.value.id,
      memberPath: path,
    });
    toastInfo(t("workGroups.memberRemoved"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  }
}

async function copyMemberPath(path: string) {
  pathMenuPath.value = null;
  const text = path.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toastSuccess(t("contextMenu.copiedPath"));
    recordWgCopyPath(liveTabs.value.length);
  } catch {
    toastError(t("contextMenu.opFailed"));
  }
}

function openPathMenu(event: MouseEvent, path: string) {
  event.preventDefault();
  event.stopPropagation();
  moreMenuOpen.value = false;
  listMoreOpenId.value = null;
  const text = path.trim();
  if (!text) {
    pathMenuPath.value = null;
    return;
  }
  pathMenuPath.value = text;
  pathMenuStyle.value = {
    position: "fixed",
    top: `${Math.round(event.clientY)}px`,
    left: `${Math.round(event.clientX)}px`,
    zIndex: "1200",
  };
}

const renaming = ref(false);
const renameDraft = ref("");
const moreMenuOpen = ref(false);
const renameInputEl = ref<HTMLInputElement | null>(null);
const moreMenuEl = ref<HTMLElement | null>(null);
const moreTriggerEl = ref<HTMLElement | null>(null);
const detailTitleRowEl = ref<HTMLElement | null>(null);
const listMoreOpenId = ref<string | null>(null);
const listMoreMenuEl = ref<HTMLElement | null>(null);
const listMoreMenuStyle = ref<Record<string, string>>({});
const moreMenuStyle = ref<Record<string, string>>({});
const pathMenuPath = ref<string | null>(null);
const pathMenuEl = ref<HTMLElement | null>(null);
const pathMenuStyle = ref<Record<string, string>>({});
const listRenamingId = ref<string | null>(null);
const listRenameDraft = ref("");
const listRenameInputEl = ref<HTMLInputElement | null>(null);
const masterListEl = ref<HTMLElement | null>(null);

const listMoreGroup = computed(
  () => document.value?.workGroups.find((g) => g.id === listMoreOpenId.value) ?? null,
);

function positionMorePopover(
  anchor: HTMLElement,
  styleRef: typeof listMoreMenuStyle,
) {
  const rect = anchor.getBoundingClientRect();
  const menuWidth = Math.min(160, window.innerWidth * 0.7);
  let left = rect.right - menuWidth;
  if (left < 8) left = 8;
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuWidth - 8);
  }
  styleRef.value = {
    position: "fixed",
    top: `${Math.round(rect.bottom + 4)}px`,
    left: `${Math.round(left)}px`,
    zIndex: "1200",
  };
}

function setListRenameInputEl(el: unknown) {
  listRenameInputEl.value = el instanceof HTMLInputElement ? el : null;
}

function startInlineRename(event?: Event) {
  if (!active.value || active.value.isDefault) return;
  if (event?.type === "dblclick") recordListRenameDblclick();
  renameDraft.value = active.value.name;
  renaming.value = true;
  moreMenuOpen.value = false;
  listMoreOpenId.value = null;
  listRenamingId.value = null;
  void nextTick(() => {
    renameInputEl.value?.focus();
    renameInputEl.value?.select();
  });
}

function cancelInlineRename() {
  renaming.value = false;
  renameDraft.value = "";
}

/**
 * Brief focus loss (window switch / focus stolen) must not exit rename; refocus.
 * Real exits: Enter commits / Esc cancels / pointerdown outside cancels.
 */
function onRenameBlur() {
  queueMicrotask(() => {
    if (!renaming.value) return;
    const input = renameInputEl.value;
    if (!input || window.document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

async function commitInlineRename() {
  if (!active.value || !renaming.value) return;
  const raw = renameDraft.value;
  const message = invalidNameMessage(raw, DISPLAY_NAME_LIMITS.workGroup);
  const next = normalizeDisplayName(raw, DISPLAY_NAME_LIMITS.workGroup);
  renaming.value = false;
  renameDraft.value = "";
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  if (!next || next === active.value.name) return;
  error.value = null;
  try {
    document.value = await invoke<UserWorkGroups>("work_groups_rename", {
      workGroupId: active.value.id,
      name: next,
    });
    toastSuccess(t("workGroups.renamed"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  }
}

function toggleListMore(groupId: string, event: Event) {
  event.stopPropagation();
  moreMenuOpen.value = false;
  pathMenuPath.value = null;
  if (listMoreOpenId.value === groupId) {
    listMoreOpenId.value = null;
    return;
  }
  const anchor =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  if (anchor) positionMorePopover(anchor, listMoreMenuStyle);
  listMoreOpenId.value = groupId;
  recordListMenuOpen();
}

function toggleDetailMore() {
  listMoreOpenId.value = null;
  pathMenuPath.value = null;
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false;
    return;
  }
  if (moreTriggerEl.value) positionMorePopover(moreTriggerEl.value, moreMenuStyle);
  moreMenuOpen.value = true;
  recordListMenuOpen();
}

function startListRename(group: WorkGroup, event?: Event) {
  if (group.isDefault) return;
  event?.stopPropagation();
  if (event?.type === "dblclick") recordListRenameDblclick();
  listMoreOpenId.value = null;
  moreMenuOpen.value = false;
  renaming.value = false;
  listRenamingId.value = group.id;
  listRenameDraft.value = group.name;
  void nextTick(() => {
    listRenameInputEl.value?.focus();
    listRenameInputEl.value?.select();
  });
}

function cancelListRename() {
  listRenamingId.value = null;
  listRenameDraft.value = "";
}

/**
 * Brief focus loss (window switch / focus stolen) must not exit list rename; refocus.
 * Real exits: Enter commits / Esc cancels / pointerdown outside cancels.
 */
function onListRenameBlur() {
  queueMicrotask(() => {
    if (!listRenamingId.value) return;
    const input = listRenameInputEl.value;
    if (!input || window.document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

async function commitListRename(groupId: string) {
  if (listRenamingId.value !== groupId) return;
  const group = document.value?.workGroups.find((g) => g.id === groupId);
  const raw = listRenameDraft.value;
  const message = invalidNameMessage(raw, DISPLAY_NAME_LIMITS.workGroup);
  const next = normalizeDisplayName(raw, DISPLAY_NAME_LIMITS.workGroup);
  listRenamingId.value = null;
  listRenameDraft.value = "";
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  if (!group || !next || next === group.name) return;
  error.value = null;
  try {
    document.value = await invoke<UserWorkGroups>("work_groups_rename", {
      workGroupId: groupId,
      name: next,
    });
    toastSuccess(t("workGroups.renamed"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
  }
}

function onDetailPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (moreMenuOpen.value) {
    const inMenu = moreMenuEl.value?.contains(target);
    const inTrigger = moreTriggerEl.value?.contains(target);
    if (!inMenu && !inTrigger) moreMenuOpen.value = false;
  }
  if (pathMenuPath.value && !pathMenuEl.value?.contains(target)) {
    pathMenuPath.value = null;
  }
  if (renaming.value && detailTitleRowEl.value && !detailTitleRowEl.value.contains(target)) {
    cancelInlineRename();
  }
  if (listMoreOpenId.value) {
    const trigger = masterListEl.value?.querySelector(
      `[data-list-more-id="${listMoreOpenId.value}"]`,
    );
    const inMenu = listMoreMenuEl.value?.contains(target);
    if (!inMenu && !trigger?.contains(target)) {
      listMoreOpenId.value = null;
    }
  }
  if (listRenamingId.value) {
    const row = masterListEl.value?.querySelector(
      `[data-list-item-id="${listRenamingId.value}"]`,
    );
    if (!row?.contains(target)) {
      cancelListRename();
    }
  }
}

async function copyGroup(group: WorkGroup) {
  listMoreOpenId.value = null;
  moreMenuOpen.value = false;
  error.value = null;
  try {
    const [nextDoc, created] = await invoke<[UserWorkGroups, WorkGroup]>("work_groups_copy", {
      workGroupId: group.id,
    });
    document.value = nextDoc;
    toastSuccess(t("workGroups.copied", { name: created.name }));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    toastError(error.value);
  }
}

async function deleteGroup(group: WorkGroup) {
  if (group.isDefault) return;
  const deletingId = group.id;
  const wasActive = deletingId === activeWorkGroupId.value;
  const confirmed = await openConfirmDialog({
    title: t("dialog.deleteTitle"),
    message: t("workGroups.deleteConfirmClearTabs", { name: group.name }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed.confirmed) return;
  listMoreOpenId.value = null;
  moreMenuOpen.value = false;
  error.value = null;
  try {
    document.value = await invoke<UserWorkGroups>("work_groups_delete", {
      workGroupId: deletingId,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error.value = msg;
    toastError(msg);
    return;
  }
  activeWorkGroupId.value = document.value.activeWorkGroupId;
  if (wasActive) {
    const next = document.value.workGroups.find(
      (g) => g.id === document.value!.activeWorkGroupId,
    );
    await restoreWorkGroupOpenState(
      document.value.activeWorkGroupId,
      next?.openState ?? null,
    );
  }
  toastSuccess(t("workGroups.deletedSwitched"));
}

async function deleteActiveGroup() {
  if (!active.value) return;
  await deleteGroup(active.value);
}

type PromoteWorkspaceResult = {
  workspace: { project: { slug: string }; path: string };
  members: unknown[];
  index: { activeProject?: { slug: string } | null };
};

const promoting = ref(false);

/** 升级为项目：直达新项目详情；不改资源管理器当前工作组，也不触碰 OpenState。 */
async function promoteToProject() {
  if (!active.value || active.value.isDefault || promoting.value) return;
  const groupName = active.value.name;
  // D4: preview + confirm before creating an on-disk project directory. The
  // source Work Group is kept (guaranteed by ops.rs promote_work_group_to_project).
  const { confirmed } = await openConfirmDialog({
    title: t("workGroups.promoteToProject"),
    message: t("workGroups.promotePreviewMessage", { name: groupName }),
    confirmLabel: t("workGroups.promoteToProject"),
  });
  if (!confirmed) return;
  error.value = null;
  promoting.value = true;
  try {
    const result = await invoke<PromoteWorkspaceResult>(
      "projects_workspace_promote_from_work_group",
      { workGroupId: active.value.id },
    );
    toastSuccess(t("workGroups.promoteDone", { name: groupName }));
    const slug = result.workspace.project.slug;
    await router.push({ name: "projects", query: { slug } });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    let msg = raw;
    if (raw.includes("PROJECT_DEFAULT_WORK_GROUP_FORBIDDEN")) {
      msg = t("projects.errorDefaultWorkGroup");
    } else if (raw.includes("PROJECT_UNKNOWN_WORK_GROUP")) {
      msg = t("projects.errorUnknownWorkGroup");
    }
    error.value = msg;
    toastError(msg);
  } finally {
    promoting.value = false;
  }
}

onMounted(() => {
  void refresh().then(() => consumePendingRename());
  window.addEventListener("pointerdown", onDetailPointerDown, true);
});

/** 新建工作组跳转过来时：让新工作组直接进入改名状态并聚焦名称输入。 */
function consumePendingRename() {
  const targetId = pendingRenameWorkGroupId.value;
  if (!targetId) return;
  pendingRenameWorkGroupId.value = null;
  if (document.value?.activeWorkGroupId === targetId && !active.value?.isDefault) {
    startInlineRename();
  }
}

watch(pendingRenameWorkGroupId, (id) => {
  if (id && document.value) consumePendingRename();
});

onUnmounted(() => {
  window.removeEventListener("pointerdown", onDetailPointerDown, true);
  disposeListReorder();
  disposeTabDrag();
});
</script>

<template>
  <section class="fluent-page">
    <header class="fluent-page-header" data-tour-id="tour-workgroups-header">
      <h1 id="work-groups-page-title" class="fluent-page-title" tabindex="-1">
        {{ t("workGroups.title") }}
      </h1>
      <div class="fluent-page-help-row">
        <p class="fluent-page-meta">{{ t("concepts.workGroups") }}</p>
        <HelpLink entry-id="work-groups" tour />
      </div>
    </header>

    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>

    <!-- error 只写不渲的时代结束了：页面级横幅 + 重试入口。 -->
    <p v-if="error" class="fluent-banner fluent-banner--error" role="alert">
      {{ error }}
      <button
        type="button"
        class="fluent-control wg-error-retry"
        @click="refresh"
      >
        {{ t("common.retry") }}
      </button>
    </p>

    <div v-if="document" class="layout">
      <div
        ref="masterListEl"
        data-tour-id="tour-workgroups-list"
        data-tip-anchor="master-list"
        class="master-list"
        :class="{ 'master-list--reordering': listDragMoved && listDragFromId != null }"
      >
        <div class="master-list-scroll">
          <div
            v-for="group in document.workGroups"
            :key="group.id"
            class="fluent-surface group"
            :class="{
              'group--active fluent-accent-edge': group.id === document.activeWorkGroupId,
              'group--dragging': listDragFromId === group.id && listDragMoved,
              'group--drop-target': listDragOverId === group.id,
              'group--drop-before':
                listDragOverId === group.id && listDropEdge === 'before',
              'group--drop-after':
                listDragOverId === group.id && listDropEdge === 'after',
              'group--landed': listLandedId === group.id,
            }"
            role="presentation"
            :data-tour-id="group.id === EXAMPLE_WORK_GROUP_ID ? 'tour-workgroups-group' : undefined"
            :data-list-item-id="group.id"
            @pointerdown="onListPointerDown($event, group.id)"
            @click="onGroupActivate(group.id)"
          >
            <div class="group-top">
              <span class="group-head">
                <span class="fluent-icon-wash">
                  <FluentIcon :name="group.isDefault ? 'home' : 'viewAll'" size="md" />
                </span>
                <input
                  v-if="listRenamingId === group.id"
                  :ref="setListRenameInputEl"
                  v-model="listRenameDraft"
                  :maxlength="DISPLAY_NAME_LIMITS.workGroup"
                  class="fluent-control list-inline-rename inline-name-input inline-name-input--fill"
                  @click.stop
                  @keydown.enter.prevent="commitListRename(group.id)"
                  @keydown.escape.prevent="cancelListRename"
                  @blur="onListRenameBlur"
                />
                <strong
                  v-else
                  class="group-title"
                  role="button"
                  tabindex="0"
                  @click.stop="onGroupActivate(group.id)"
                  @dblclick.stop="startListRename(group, $event)"
                  @keydown.enter.prevent="onGroupActivate(group.id)"
                  @keydown.space.prevent="onGroupActivate(group.id)"
                >{{ workGroupDisplayName(group, t("workGroups.defaultName")) }}</strong>
              </span>
              <div
                class="list-more-menu"
                :data-list-more-id="group.id"
                @click.stop
              >
                <button
                  type="button"
                  class="fluent-control more-trigger list-more-trigger"
                  :aria-expanded="listMoreOpenId === group.id"
                  aria-haspopup="menu"
                  :title="t('common.more')"
                  @click="toggleListMore(group.id, $event)"
                >
                  ···
                </button>
              </div>
            </div>
            <span class="fluent-page-meta">{{
              group.isDefault
                ? t("workGroups.defaultHint")
                : t("workGroups.membersCount", { count: group.memberPaths.length })
            }}</span>
          </div>
        </div>

        <form class="create" data-tour-id="tour-workgroups-create" @submit.prevent="createGroup">
          <input
            v-model="newName"
            class="fluent-control"
            :maxlength="DISPLAY_NAME_LIMITS.workGroup"
            :placeholder="t('workGroups.newNamePlaceholder')"
          />
          <button
            class="fluent-control fluent-control--accent"
            type="submit"
            :disabled="creating"
          >
            {{ t("common.create") }}
          </button>
        </form>
      </div>

      <div v-if="active" class="fluent-surface detail">
        <div ref="detailTitleRowEl" class="detail-title-row">
          <input
            v-if="renaming"
            ref="renameInputEl"
            v-model="renameDraft"
            :maxlength="DISPLAY_NAME_LIMITS.workGroup"
            class="fluent-control inline-rename inline-name-input inline-name-input--title"
            @keydown.enter.prevent="commitInlineRename"
            @keydown.escape.prevent="cancelInlineRename"
            @blur="onRenameBlur"
          />
          <h2
            v-else
            class="inline-title"
            :data-tour-id="active.isDefault ? undefined : 'tour-workgroups-rename'"
            @dblclick="active.isDefault ? undefined : startInlineRename($event)"
          >
            {{ workGroupDisplayName(active, t("workGroups.defaultName")) }}
          </h2>
          <div class="more-menu">
            <button
              ref="moreTriggerEl"
              type="button"
              class="fluent-control more-trigger"
              :aria-expanded="moreMenuOpen"
              aria-haspopup="menu"
              :title="t('common.more')"
              @click="toggleDetailMore"
            >
              ···
            </button>
          </div>
        </div>
        <p class="fluent-page-meta">
          {{ t("workGroups.detailMeta", { id: active.id, count: active.memberPaths.length }) }}
        </p>

        <h3>{{ t("workGroups.hardMembers") }}</h3>
        <!-- 整个成员区域是单一拖放目标：虚线框覆盖全部成员行（不满一行也撑满整行）。 -->
        <div
          class="wg-member-drop-zone"
          :class="{
            'wg-member-drop-zone--ready': memberDropReady,
            'wg-member-drop-zone--over': tabDropTargetId === MEMBER_DROP_ZONE_ID,
          }"
          :data-wg-member-drop="MEMBER_DROP_ZONE_ID"
        >
          <p
            v-if="tabDropTargetId === MEMBER_DROP_ZONE_ID"
            class="wg-member-drop-hint"
            aria-hidden="true"
          >
            {{ t("workGroups.dropToMembersHint") }}
          </p>
          <div v-if="active.memberPaths.length" class="path-card-grid">
            <div
              v-for="path in active.memberPaths"
              :key="path"
              class="fluent-surface path-card path-card--with-action"
              @contextmenu="openPathMenu($event, path)"
            >
            <div class="path-card-main" :title="path">
              <span class="fluent-icon-wash">
                <FluentIcon name="folder" size="md" />
              </span>
              <span class="path-card-body">
                <span class="path-card-name">{{ pathLabel(path) }}</span>
                <span class="fluent-page-meta path-card-path">{{ path }}</span>
              </span>
            </div>
            <div class="path-card-actions">
              <button
                type="button"
                class="fluent-control path-card-open"
                :title="t('projects.openDirectory')"
                :aria-label="t('projects.openDirectory')"
                @click.stop="openPathInNavigator(path)"
              >
                <FluentIcon name="folderOpen" size="sm" />
              </button>
              <button
                type="button"
                class="fluent-control path-card-copy"
                :title="t('contextMenu.copyPath')"
                :aria-label="t('contextMenu.copyPath')"
                @click.stop="copyMemberPath(path)"
              >
                <FluentIcon name="copyPath" size="sm" />
              </button>
              <button
                type="button"
                class="fluent-control path-card-remove"
                :title="t('workGroups.removeMember')"
                :aria-label="t('workGroups.removeMember')"
                @click.stop="removeMember(path)"
              >
                <FluentIcon name="close" size="sm" />
              </button>
            </div>
          </div>
          </div>
          <p v-else class="fluent-page-meta wg-member-drop-empty">
            {{ t("workGroups.noHardMembers") }}
          </p>
        </div>

        <form class="row" @submit.prevent="addMember">
          <input
            v-model="memberPath"
            class="fluent-control"
            :placeholder="t('workGroups.addMemberPlaceholder')"
          />
          <button
            class="fluent-control fluent-control--accent"
            type="submit"
            :disabled="addingMember"
          >
            {{ t("workGroups.addSync") }}
          </button>
        </form>

        <h3>{{ t("workGroups.runtimeOpenState") }}</h3>
        <div v-if="liveTabs.length" class="path-card-grid" data-tip-anchor="wg-live-tabs">
          <div
            v-for="tab in liveTabs"
            :key="tab.id"
            class="tab-card-shell"
          >
            <div
              class="fluent-surface path-card path-card--with-action path-card--sortable"
              :class="{
                'path-card--tab-dragging': tabDragFromId === tab.id && tabDragMoved,
                'path-card--tab-drop-over':
                  tabDragOverId === tab.id && tabDragMoved && tabDragOverId !== tabDragFromId,
              }"
              :data-wg-tab-id="tab.id"
              @pointerdown="onLiveTabPointerDown($event, tab)"
              @contextmenu="openPathMenu($event, tab.path)"
            >
              <span class="path-card-drag-grip" aria-hidden="true"></span>
              <div class="path-card-main">
                <span class="fluent-icon-wash">
                  <FluentIcon name="folderOpen" size="md" />
                </span>
                <span class="path-card-body">
                  <span class="path-card-name">{{ tab.name || pathLabel(tab.path) }}</span>
                  <span class="fluent-page-meta path-card-path">{{ tab.path }}</span>
                </span>
              </div>
              <div class="path-card-actions">
                <button
                  type="button"
                  class="fluent-control path-card-open"
                  :title="t('projects.openDirectory')"
                  :aria-label="t('projects.openDirectory')"
                  @click.stop="openPathInNavigator(tab.path, activeWorkGroupId)"
                >
                  <FluentIcon name="folderOpen" size="sm" />
                </button>
                <button
                  type="button"
                  class="fluent-control path-card-copy"
                  :title="t('contextMenu.copyPath')"
                  :aria-label="t('contextMenu.copyPath')"
                  @click.stop="copyMemberPath(tab.path)"
                >
                  <FluentIcon name="copyPath" size="sm" />
                </button>
                <button
                  v-if="canBeMember(tab)"
                  type="button"
                  class="fluent-control path-card-promote"
                  :title="isHardMember(tab.path) ? t('workGroups.alreadyMember') : t('workGroups.addTabToMembers')"
                  :aria-label="isHardMember(tab.path) ? t('workGroups.alreadyMember') : t('workGroups.addTabToMembers')"
                  :disabled="isHardMember(tab.path)"
                  @click.stop="addTabToMembers(tab)"
                >
                  <FluentIcon name="arrowUp" size="sm" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <p v-else class="fluent-page-meta">{{ t("workGroups.noOpenTabs") }}</p>

        <div class="actions">
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="savingMembers"
            @click="saveMembersFromTabs"
          >
            {{ t("workGroups.tabsToMembersConfig") }}
          </button>
          <button
            v-if="!active.isDefault"
            class="fluent-control"
            type="button"
            :disabled="promoting"
            @click="promoteToProject"
          >
            {{ t("workGroups.promoteToProject") }}
          </button>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="listDragPreview && listDragMoved"
        class="list-drag-ghost fluent-surface"
        :style="{
          width: `${listDragPreview.width}px`,
          height: `${listDragPreview.height}px`,
          transform: `translate3d(${listDragPreview.x - listDragPreview.offsetX}px, ${listDragPreview.y - listDragPreview.offsetY - 6}px, 0) scale(1.03)`,
        }"
        aria-hidden="true"
      >
        <div class="group-top">
          <span class="group-head">
            <span class="fluent-icon-wash">
              <FluentIcon name="viewAll" size="md" />
            </span>
            <strong>{{ listDragPreview.label }}</strong>
          </span>
        </div>
        <span v-if="listDragPreview.meta" class="fluent-page-meta">{{
          listDragPreview.meta
        }}</span>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="tabDragPreview && tabDragMoved"
        class="list-drag-ghost fluent-surface tab-drag-ghost"
        :style="{
          width: `${tabDragPreview.width}px`,
          height: `${tabDragPreview.height}px`,
          transform: `translate3d(${tabDragPreview.x - tabDragPreview.offsetX}px, ${tabDragPreview.y - tabDragPreview.offsetY - 6}px, 0) scale(1.03)`,
        }"
        aria-hidden="true"
      >
        <div class="group-top">
          <span class="group-head">
            <span class="fluent-icon-wash">
              <FluentIcon name="folderOpen" size="md" />
            </span>
            <strong>{{ tabDragPreview.label }}</strong>
          </span>
        </div>
        <span v-if="tabDragPreview.meta" class="fluent-page-meta">{{
          tabDragPreview.meta
        }}</span>
      </div>
    </Teleport>
    <!-- Portaled out of .fluent-surface { overflow: hidden } cards / scrollers. -->
    <Teleport to="body">
      <div
        v-if="listMoreGroup"
        ref="listMoreMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="listMoreMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyGroup(listMoreGroup)"
        >
          {{ t("workGroups.copy") }}
        </button>
        <button
          v-if="!listMoreGroup.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveGroup(listMoreGroup.id, -1)"
          @click="moveGroupByStep(listMoreGroup.id, -1)"
        >
          {{ t("common.moveUp") }}
        </button>
        <button
          v-if="!listMoreGroup.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveGroup(listMoreGroup.id, 1)"
          @click="moveGroupByStep(listMoreGroup.id, 1)"
        >
          {{ t("common.moveDown") }}
        </button>
        <button
          v-if="!listMoreGroup.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          @click="startListRename(listMoreGroup, $event)"
        >
          {{ t("common.renameDblclick") }}
        </button>
        <button
          v-if="!listMoreGroup.isDefault"
          type="button"
          class="more-item more-item--danger"
          role="menuitem"
          @click="deleteGroup(listMoreGroup)"
        >
          {{ t("workGroups.delete") }}
        </button>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="moreMenuOpen && active"
        ref="moreMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="moreMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyGroup(active)"
        >
          {{ t("workGroups.copy") }}
        </button>
        <button
          v-if="!active.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveGroup(active.id, -1)"
          @click="moveGroupByStep(active.id, -1)"
        >
          {{ t("common.moveUp") }}
        </button>
        <button
          v-if="!active.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveGroup(active.id, 1)"
          @click="moveGroupByStep(active.id, 1)"
        >
          {{ t("common.moveDown") }}
        </button>
        <button
          v-if="!active.isDefault"
          type="button"
          class="more-item"
          role="menuitem"
          @click="startInlineRename($event)"
        >
          {{ t("common.renameDblclick") }}
        </button>
        <button
          v-if="!active.isDefault"
          type="button"
          class="more-item more-item--danger"
          role="menuitem"
          @click="
            moreMenuOpen = false;
            deleteActiveGroup();
          "
        >
          {{ t("workGroups.delete") }}
        </button>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="pathMenuPath"
        ref="pathMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="pathMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="openPathInNavigator(pathMenuPath)"
        >
          {{ t("projects.openDirectory") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="openPathInSystemExplorer(pathMenuPath)"
        >
          {{ t("contextMenu.openWithExplorer") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyMemberPath(pathMenuPath)"
        >
          {{ t("contextMenu.copyPath") }}
        </button>
      </div>
    </Teleport>
    <HintBubble entry-id="work-groups" />
  </section>
</template>

<style scoped>
.fluent-page {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.detail-title-row {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  flex-wrap: wrap;
  margin-bottom: var(--fluent-space-xs);
}

.wg-error-retry {
  margin-inline-start: var(--fluent-space-sm);
  min-height: 1.75rem;
  padding-block: 0;
  padding-inline: var(--fluent-space-sm);
}

.inline-title {
  margin: 0;
  cursor: text;
}

.inline-rename {
  /* Geometry + typography come from the shared .inline-name-input classes. */
  flex: 0 1 auto;
}

.more-menu {
  margin-inline-start: auto;
  flex-shrink: 0;
}

.more-trigger {
  min-width: 2rem;
  padding-inline: var(--fluent-space-sm);
  letter-spacing: 0.08em;
}

.more-popover {
  min-width: 9rem;
  padding: var(--fluent-space-xs);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.more-popover--portal {
  /* position/top/left/z-index set via Teleport fixed inline style */
  box-shadow: var(--fluent-shadow-flyout);
}

.more-item {
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  cursor: pointer;
}

.more-item:hover {
  background: var(--fluent-color-fill-selected);
}

.more-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.more-item:disabled:hover {
  background: transparent;
}

.more-item--danger {
  color: var(--fluent-color-status-danger);
}

.layout {
  display: grid;
  grid-template-columns: 16rem 1fr;
  gap: var(--fluent-space-lg);
  flex: 1;
  min-height: 0;
  align-items: stretch;
}

.master-list {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  min-height: 0;
  overflow: hidden;
}

.master-list--reordering,
.master-list--reordering .group {
  cursor: grabbing;
}

.master-list-scroll {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  flex: 1;
  min-height: 0;
  max-height: 100%;
  overflow-x: hidden;
  overflow-y: auto;
}

.group {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-xs);
  min-height: var(--fluent-control-height-comfortable);
  padding: var(--fluent-space-md);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: grab;
  width: 100%;
  box-sizing: border-box;
  touch-action: none;
  user-select: none;
}

.group-top {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-width: 0;
}

.group-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-width: 0;
  flex: 1;
}

.group-head strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list-more-menu {
  position: relative;
  flex-shrink: 0;
  margin-inline-start: auto;
}

.list-more-trigger {
  min-height: 1.75rem;
  padding-block: 0;
}

.list-inline-rename {
  /* Shared .inline-name-input--fill supplies sizing + typography. */
  font-weight: var(--fluent-font-weight-semibold);
}

.group--active {
  border-color: var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-selected);
  /* 左侧强调边由全局 .fluent-accent-edge 原语提供（inset 3px accent-soft）。 */
}

.group--dragging {
  opacity: 0.4;
  color: transparent;
  background: color-mix(in srgb, var(--fluent-color-fill-subtle-secondary) 80%, transparent);
  border-style: dashed;
  box-shadow: none;
}

.group--dragging .group-top,
.group--dragging .fluent-page-meta {
  visibility: hidden;
}

/* Reorder shows only the before/after gap line (same affordance as tab
   reorder); the filled "target" block made it read as swapping two rows. */
.group--drop-target {
  background: transparent;
}

.group--drop-before,
.group--drop-after {
  position: relative;
  z-index: 2;
}

.group--drop-before::before,
.group--drop-after::after {
  content: "";
  position: absolute;
  left: 8px;
  right: 8px;
  height: 3px;
  border-radius: 2px;
  background: var(--fluent-color-fill-accent);
  box-shadow: 0 0 0 1px
    color-mix(in srgb, var(--fluent-color-fill-accent) 35%, transparent);
  pointer-events: none;
  z-index: 3;
}

.group--drop-before::before {
  top: -1px;
}

.group--drop-after::after {
  bottom: -1px;
}

.group--landed {
  animation: list-item-land 280ms ease-out;
}

@keyframes list-item-land {
  0% {
    transform: translateY(-3px) scale(1.02);
  }
  100% {
    transform: none;
  }
}

.group:active {
  cursor: grabbing;
}

.list-drag-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-md);
  box-sizing: border-box;
  box-shadow: var(--fluent-shadow-flyout);
  opacity: 0.96;
  pointer-events: none;
  will-change: transform;
}

.list-drag-ghost .group-top {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-width: 0;
}

.list-drag-ghost .group-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-width: 0;
  flex: 1;
}

.list-drag-ghost .group-head strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-drag-ghost .fluent-page-meta {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 当前打开的标签：拖动排序 + 拖到成员整区追加成员 ---- */

.tab-card-shell {
  position: relative;
  display: flex;
  min-width: 0;
}

/* 已打开标签卡片：虚线描边 + 左侧抓手点阵，悬停抬起，明示可拖动。 */
.path-card--sortable {
  position: relative;
  cursor: grab;
  touch-action: none;
  user-select: none;
  border-style: dashed;
  border-color: color-mix(
    in srgb,
    var(--fluent-color-fill-accent) 38%,
    var(--fluent-color-stroke-divider)
  );
  background: color-mix(
    in srgb,
    var(--fluent-color-fill-accent) 4%,
    var(--fluent-color-fill-control)
  );
  transition:
    border-color 0.12s ease,
    background 0.12s ease,
    box-shadow 0.12s ease,
    transform 0.12s ease;
}

.path-card--sortable:hover {
  border-color: var(--fluent-color-fill-accent);
  background: color-mix(
    in srgb,
    var(--fluent-color-fill-accent) 8%,
    var(--fluent-color-fill-control)
  );
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.1);
  transform: translateY(-1px);
}

.path-card--sortable:active {
  cursor: grabbing;
}

.path-card--sortable .path-card-path {
  -webkit-user-select: none;
  user-select: none;
}

.path-card-drag-grip {
  flex-shrink: 0;
  align-self: center;
  width: 10px;
  height: 18px;
  background-image: radial-gradient(
    circle,
    var(--fluent-color-text-secondary) 1.15px,
    transparent 1.35px
  );
  background-size: 5px 5px;
  opacity: 0.55;
  transition: opacity 0.12s ease;
}

.path-card--sortable:hover .path-card-drag-grip {
  opacity: 1;
}

.path-card--sortable.path-card--tab-dragging {
  opacity: 0.4;
  transform: none;
  box-shadow: none;
  background: color-mix(
    in srgb,
    var(--fluent-color-fill-subtle-secondary) 80%,
    transparent
  );
}

.path-card--tab-dragging > * {
  visibility: hidden;
}

.path-card--tab-drop-over {
  outline: 2px solid var(--fluent-color-fill-accent);
  outline-offset: -2px;
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 12%, transparent);
}

/* 成员区整体是单一拖放目标（非单个成员卡片）：整区撑满整行，
   多行时覆盖到最后一行尾部空白。 */
.wg-member-drop-zone {
  position: relative;
  width: 100%;
  min-height: 3.5rem;
  border-radius: var(--fluent-radius-md);
  box-sizing: border-box;
  transition: background 0.12s ease;
}

.wg-member-drop-hint {
  position: absolute;
  top: 4px;
  right: 8px;
  z-index: 1;
  margin: 0;
  padding: 2px 8px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  font-size: var(--fluent-font-size-caption);
  pointer-events: none;
}

.wg-member-drop-zone .path-card-grid {
  width: 100%;
}

.wg-member-drop-empty {
  display: flex;
  align-items: center;
  min-height: 3.25rem;
  margin: 0;
}

.wg-member-drop-zone--ready {
  outline: 2px dashed var(--fluent-color-fill-accent);
  outline-offset: 3px;
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 6%, transparent);
  cursor: copy;
}

.wg-member-drop-zone--over {
  outline-style: solid;
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 12%, transparent);
}

.create,
.row,
.actions {
  display: flex;
  gap: var(--fluent-space-sm);
  flex-wrap: wrap;
}

.create {
  flex-shrink: 0;
}

.create .fluent-control:first-child,
.row .fluent-control:first-child {
  flex: 1;
}

.detail {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
  min-height: 0;
  overflow: auto;
}

.detail h2,
.detail h3 {
  margin: 0;
}

@media (max-width: 960px) {
  .layout {
    grid-template-columns: 1fr;
    overflow: auto;
  }

  .master-list {
    max-height: min(40vh, 20rem);
  }
}
</style>
