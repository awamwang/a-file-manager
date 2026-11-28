// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 标签级滚动位置运行态记忆（session 内存，不落盘）：
 * - 切换标签：保存旧标签 scrollTop，恢复新标签上次位置；
 * - 标签内导航（同一标签换路径）：滚动归零；
 * - 刷新/重列（路径与标签都不变）：不动滚动。
 * 决策逻辑 `planTabScroll` 为纯函数，由 scripts/navigator-tab-scroll-checks.ts 钉住。
 */

export type TabScrollPlan =
  | {
      kind: "tabSwitch";
      saveTabId: string | null;
      restoreTabId: string | null;
      restoreScrollTop: number;
    }
  | { kind: "navigation"; resetScrollTop: 0 }
  | { kind: "none" };

/** 运行态滚动记忆：tabId → 上次 scrollTop。 */
const tabScrollMemory = new Map<string, number>();

export function saveTabScroll(tabId: string, scrollTop: number): void {
  if (!Number.isFinite(scrollTop)) return;
  tabScrollMemory.set(tabId, Math.max(0, scrollTop));
}

/** 读取（不清除）标签记忆的 scrollTop；无记忆返回 0。 */
export function takeTabScroll(tabId: string): number {
  return tabScrollMemory.get(tabId) ?? 0;
}

/** 标签关闭时清掉记忆，防泄漏。 */
export function forgetTabScrolls(tabIds: string[]): void {
  for (const id of tabIds) {
    tabScrollMemory.delete(id);
  }
}

export function tabScrollMemorySize(): number {
  return tabScrollMemory.size;
}

/** 测试重置用。 */
export function clearTabScrollMemory(): void {
  tabScrollMemory.clear();
}

/**
 * 判定一次「活动标签 / 当前路径变化」应如何处理主栏滚动：
 * - 活动标签 id 变化 → tabSwitch：保存旧标签当前 scrollTop，恢复新标签记忆值（无记忆为 0）；
 * - 标签不变但路径变化 → navigation：滚动归零（资源管理器惯例：进入新目录回顶部）；
 * - 均未变化（如 F5 刷新）→ none：保持当前滚动。
 */
export function planTabScroll(args: {
  prevOwnerTabId: string | null;
  nextOwnerTabId: string | null;
  pathChanged: boolean;
}): TabScrollPlan {
  if (args.prevOwnerTabId === args.nextOwnerTabId) {
    return args.pathChanged
      ? { kind: "navigation", resetScrollTop: 0 }
      : { kind: "none" };
  }
  return {
    kind: "tabSwitch",
    saveTabId: args.prevOwnerTabId,
    restoreTabId: args.nextOwnerTabId,
    restoreScrollTop: args.nextOwnerTabId
      ? takeTabScroll(args.nextOwnerTabId)
      : 0,
  };
}
