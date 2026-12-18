// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Work Group 详情页「当前打开的标签」拖拽排序 / 拖到成员区 的纯逻辑。
 *
 * 交互（指针拖动、虚线提示、IPC 调用）留在 WorkGroupsView.vue；
 * 这里只负责把标签 id 映射到 Open State 页组下标、判断标签能否追加为成员，
 * 便于用无头单元测试锁住行为。
 */

export type OpenStateTabLike = { id: string };
export type OpenStateGroupLike = ReadonlyArray<OpenStateTabLike>;

export type LiveTabLike = {
  id: string;
  path?: string;
  type?: string;
};

/** 标签所在的页组下标；找不到返回 -1（固定标签/幽灵标签同理）。 */
export function groupIndexForTabId(
  groups: ReadonlyArray<OpenStateGroupLike>,
  tabId: string,
): number {
  if (!tabId) return -1;
  return groups.findIndex((group) => group.some((tab) => tab.id === tabId));
}

/**
 * 把「拖起标签 id → 落点标签 id」换算成 Navigator 页组重排下标。
 * from === to 或任一标签不在当前 Open State 中时返回 null（不触发重排）。
 */
export function reorderTabGroupIndices(
  groups: ReadonlyArray<OpenStateGroupLike>,
  fromTabId: string,
  toTabId: string,
): { from: number; to: number } | null {
  const from = groupIndexForTabId(groups, fromTabId);
  const to = groupIndexForTabId(groups, toTabId);
  if (from < 0 || to < 0 || from === to) return null;
  return { from, to };
}

/** 只有普通文件夹标签能作为固定成员（guide / 回收站 / provider 不是文件夹）。 */
export function isDirectoryTab(tab: { type?: string } | null | undefined): boolean {
  return !!tab && (tab.type || "directory") === "directory";
}

/**
 * 打开的标签能否拖到成员区并追加为固定成员：
 * 普通文件夹标签，且当前还不是该工作组的固定成员。
 */
export function canDropTabToMembers(
  tab: LiveTabLike | null | undefined,
  isMemberPath: (path: string) => boolean,
): boolean {
  if (!tab) return false;
  if (!isDirectoryTab(tab)) return false;
  const path = (tab.path ?? "").trim();
  if (!path) return false;
  return !isMemberPath(path);
}
