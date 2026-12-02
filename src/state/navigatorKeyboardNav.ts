// SPDX-License-Identifier: GPL-3.0-or-later
/** Arrow-key selection movement for Navigator listings (Explorer-like). */

export type ArrowDirection = "up" | "down" | "left" | "right";

export type ArrowSelectionState = {
  selectedPaths: string[];
  selectionAnchor: string | null;
};

/** Min column widths mirroring `.list--icons-*` CSS minmax values (px @ 16px rem). */
export const ICON_COL_MIN_PX: Record<string, number> = {
  iconsExtraLarge: 288, // 18rem
  iconsLarge: 120, // 7.5rem
  iconsMedium: 96, // 6rem
  iconsSmall: 80, // 5rem
};

/**
 * `.list__canvas` 左右 padding（2 × --fluent-space-sm）：canvas 是 grid 容器，
 * 轨道从 padding 内侧开始铺，列数估算必须先扣掉。
 */
export const LIST_CANVAS_HPAD_PX = 16;
/** 网格列间距（`.list__canvas` 的 column-gap / gap = --fluent-space-sm）。 */
export const LIST_COL_GAP_PX = 8;

/**
 * `repeat(auto-fill, minmax(colMin, 1fr))` 在 containerWidth 下实际铺出的列数：
 * N 列占宽 = N·colMin + (N-1)·gap，再叠加 canvas 左右 padding。
 *
 * 2026-11-28 真机 bug：分组网格把该估算写进显式 `repeat(N, ...)`（非 auto-fill），
 * 旧公式 `floor(w / colMin)` 不扣 padding/gap，N 偏大 → grid 最小内容宽超出
 * 容器 → `.list`（overflow:auto）冒出横向滚动条。修复后公式与浏览器
 * auto-fill 的解析口径一致（含 gap/padding），显式列数永不溢出。
 */
export function fitGridColumns(containerWidth: number, colMin: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 1;
  const usable = containerWidth - LIST_CANVAS_HPAD_PX + LIST_COL_GAP_PX;
  return Math.max(1, Math.floor(usable / (colMin + LIST_COL_GAP_PX)));
}

export function estimateIconColumns(
  containerWidth: number,
  mode: string,
): number {
  if (!mode.startsWith("icons")) return 1;
  const min = ICON_COL_MIN_PX[mode] ?? 96;
  return fitGridColumns(containerWidth, min);
}

export function nextIndexForArrow(
  currentIndex: number,
  direction: ArrowDirection,
  count: number,
  columns: number,
): number {
  if (count <= 0) return -1;
  const cols = Math.max(1, columns);
  if (currentIndex < 0) {
    return direction === "up" || direction === "left" ? count - 1 : 0;
  }
  const row = Math.floor(currentIndex / cols);
  const col = currentIndex % cols;
  const lastRow = Math.floor((count - 1) / cols);

  switch (direction) {
    case "left":
      if (cols === 1) return Math.max(0, currentIndex - 1);
      return currentIndex > 0 ? currentIndex - 1 : currentIndex;
    case "right":
      if (cols === 1) return Math.min(count - 1, currentIndex + 1);
      return currentIndex < count - 1 ? currentIndex + 1 : currentIndex;
    case "up": {
      if (row <= 0) return currentIndex;
      return (row - 1) * cols + col;
    }
    case "down": {
      if (row >= lastRow) return currentIndex;
      const next = (row + 1) * cols + col;
      return next < count ? next : currentIndex;
    }
  }
}

export function primarySelectionIndex(
  orderedPaths: string[],
  selected: string[],
  anchor: string | null,
): number {
  if (!orderedPaths.length || !selected.length) return -1;
  if (anchor && selected.includes(anchor)) {
    return orderedPaths.indexOf(anchor);
  }
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const idx = orderedPaths.indexOf(selected[i]!);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * 列表容器级 Enter 的激活目标：焦点不在行上（框选、外部跳转定位后焦点仍
 * 留在列表容器/画布）时，回车应激活当前主选中项，与行内 Enter
 * （`@keydown.enter` → onActivate）同语义。无选中返回 null（容器不消费）。
 */
export function enterActivatePath(
  orderedPaths: string[],
  selected: string[],
  anchor: string | null,
): string | null {
  const index = primarySelectionIndex(orderedPaths, selected, anchor);
  if (index < 0) return null;
  return orderedPaths[index] ?? null;
}

export function rangePaths(
  orderedPaths: string[],
  fromPath: string,
  toPath: string,
): string[] {
  const fromIndex = orderedPaths.indexOf(fromPath);
  const toIndex = orderedPaths.indexOf(toPath);
  if (fromIndex < 0 || toIndex < 0) return [toPath];
  const start = Math.min(fromIndex, toIndex);
  const end = Math.max(fromIndex, toIndex);
  return orderedPaths.slice(start, end + 1);
}

/** Shift+方向键的范围选择（公开给分组网格路径复用）。 */
export function selectionRangePaths(
  orderedPaths: string[],
  fromPath: string,
  toPath: string,
): string[] {
  return rangePaths(orderedPaths, fromPath, toPath);
}

/**
 * Pure arrow-step selection. Caller writes the returned state into refs.
 */
export function moveSelectionByArrow(
  orderedPaths: string[],
  direction: ArrowDirection,
  columns: number,
  extend: boolean,
  state: ArrowSelectionState,
): { path: string; state: ArrowSelectionState } | null {
  if (!orderedPaths.length) return null;
  const from = primarySelectionIndex(
    orderedPaths,
    state.selectedPaths,
    state.selectionAnchor,
  );
  const next = nextIndexForArrow(from, direction, orderedPaths.length, columns);
  if (next < 0) return null;
  const path = orderedPaths[next]!;
  if (extend) {
    let anchor = state.selectionAnchor;
    if (!anchor || !orderedPaths.includes(anchor)) {
      anchor = from >= 0 ? orderedPaths[from]! : path;
    }
    return {
      path,
      state: {
        selectedPaths: rangePaths(orderedPaths, anchor, path),
        selectionAnchor: anchor,
      },
    };
  }
  return {
    path,
    state: {
      selectedPaths: [path],
      selectionAnchor: path,
    },
  };
}

export function arrowDirectionFromKey(key: string): ArrowDirection | null {
  switch (key.toLowerCase()) {
    case "arrowup":
      return "up";
    case "arrowdown":
      return "down";
    case "arrowleft":
      return "left";
    case "arrowright":
      return "right";
    default:
      return null;
  }
}
