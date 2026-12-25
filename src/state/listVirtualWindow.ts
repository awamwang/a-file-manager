// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Navigator 列表窗口化：大目录只挂载视口附近行，避免全量 DOM。
 * 纯模块（无 Vue），供 Node strip-types 检查与视图共用。
 */

import {
  estimateRowHeightPx,
  LIST_ROW_HEIGHT_PX,
  type PlaceholderViewMode,
} from "./listPlaceholders.ts";
import { estimateIconColumns, fitGridColumns } from "./navigatorKeyboardNav.ts";

/** 低于该条数时不做窗口化，避免小目录额外滚动同步开销。 */
export const LIST_VIRTUALIZE_MIN_ENTRIES = 80;
/** 视口上下各多挂载的行数，减轻快速滚动露白。 */
export const LIST_VIRTUAL_OVERSCAN_ROWS = 8;
/**
 * 缩略图请求相对可视行的额外行数（按行高换算，而非固定 px）。
 * 过小时滚动手感冷、过大则慢速外部缩略图器时取消粒度变差。
 */
export const THUMB_REQUEST_OVERSCAN_ROWS = 1;
/**
 * 冷生成期（当前严格可见屏的内容缩略图尚未全部命中缓存）的内容缩略图请求窗超扫。
 * 前端 flushQueue 串行 + 后端批内串行（AIA-278 防 COM 争用），冷首次生成时若仍按
 * 正常超扫请求，屏外那 1 行会和可见行抢同一条串行管线、把可见行的补齐往后推，放大
 * 「逐行扫描」感。冷期收到 0（只请求可见屏），可见屏补满（转 warm）后再恢复
 * `THUMB_REQUEST_OVERSCAN_ROWS` 做预取。取消窗（宽）不受影响，warm 回滚保护不变。
 */
export const THUMB_REQUEST_COLD_OVERSCAN_ROWS = 0;
/**
 * 「取消（离开视口）」判定相对可视行的额外行数——必须 ≥ `THUMB_REQUEST_OVERSCAN_ROWS`。
 * 请求窗窄（进得快、控住甩动期 IPC 量），取消窗宽（边缘行在请求窗上/下沿反复
 * 进出时不被 cancel/soft）。否则静止落点贴近行边界会让某几行 soft→字节淘汰→
 * 冷重请，表现为「停在屏幕仍逐行反复重载」。
 */
export const THUMB_REQUEST_CANCEL_OVERSCAN_ROWS = 3;
/** 视口高度尚未量到时，按列数估算的兜底行数（偏一屏，避免未 layout 时扫到第二屏）。 */
export const THUMB_REQUEST_FALLBACK_ROWS = 6;
/** 与 `--fluent-list-row-height-compact` 对齐。 */
export const COMPACT_LIST_ROW_HEIGHT_PX = 24;
/** `.list--tiles` 的 `gap`；图标视图仅 `column-gap`（`row-gap: 0`）。 */
export const LIST_GRID_GAP_PX = 8;
/** `.list--tiles` 的 `minmax(14rem, 1fr)` @ 16px。 */
export const TILES_COL_MIN_PX = 224;

export type ListVirtualWindow = {
  /** 是否启用窗口化（未达阈值或入参无效时为 false，切片为全集）。 */
  active: boolean;
  startIndex: number;
  /** 半开区间终点。 */
  endIndex: number;
  offsetBeforePx: number;
  offsetAfterPx: number;
};

export function estimateListColumns(
  mode: PlaceholderViewMode | string,
  containerWidth: number,
): number {
  if (typeof mode === "string" && mode.startsWith("icons")) {
    return estimateIconColumns(containerWidth, mode);
  }
  if (mode === "tiles") {
    // 与 icons 同口径：扣 canvas padding、按 (colMin+gap) 分摊列间距，
    // 否则显式列数（分组网格）最小内容宽超出容器 → 横向滚动条。
    return fitGridColumns(containerWidth, TILES_COL_MIN_PX);
  }
  return 1;
}

export function resolveListRowHeightPx(
  mode: PlaceholderViewMode,
  compactListDensity: boolean,
): number {
  if (compactListDensity && (mode === "list" || mode === "details")) {
    return COMPACT_LIST_ROW_HEIGHT_PX;
  }
  return estimateRowHeightPx(mode);
}

export function rowStridePx(rowHeight: number, columns: number, mode: string): number {
  // 图标格行间无 gap，步进即行高；平铺/多列仍计入 LIST_GRID_GAP_PX。
  if (mode.startsWith("icons")) return rowHeight;
  const usesGap = columns > 1 || mode === "tiles";
  return rowHeight + (usesGap ? LIST_GRID_GAP_PX : 0);
}

/**
 * 定高列表：把第 index 项（0 基）换算为应滚动到的 scrollTop。
 * 与 `computeListVirtualWindow` 使用同一 stride，保证行落在视口附近，
 * 触发虚拟窗口重算后再由视图聚焦目标行。供键入定位命中远项时使用。
 */
export function scrollTopForIndex(args: {
  index: number;
  columns: number;
  mode: string;
  rowHeight: number;
}): number {
  if (args.index <= 0) return 0;
  const cols = Math.max(1, Math.floor(args.columns) || 1);
  const stride = rowStridePx(Math.max(1, args.rowHeight), cols, args.mode);
  const row = Math.floor(args.index / cols);
  return row * stride;
}

/**
 * 变高列表（分组纵向）：累加第 index 项之前的项高，得到应滚动到的 scrollTop。
 * `heights` 来自 `virtItemHeightPx`，与 `computeVariableListVirtualWindow` 的前缀和一致。
 */
export function scrollTopForVirtIndex(
  heights: readonly number[],
  index: number,
): number {
  if (index <= 0) return 0;
  const end = Math.min(index, heights.length);
  let top = 0;
  for (let i = 0; i < end; i += 1) top += Math.max(0, heights[i] ?? 0);
  return top;
}

/**
 * 按滚动位置计算应挂载的条目窗口（列对齐），并给出前后占位高度。
 */
export function computeListVirtualWindow(args: {
  total: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  columns: number;
  mode: string;
  overscanRows?: number;
  minTotal?: number;
}): ListVirtualWindow {
  const total = Math.max(0, Math.floor(args.total));
  const columns = Math.max(1, Math.floor(args.columns) || 1);
  const minTotal = args.minTotal ?? LIST_VIRTUALIZE_MIN_ENTRIES;
  const overscanRows = args.overscanRows ?? LIST_VIRTUAL_OVERSCAN_ROWS;
  const rowHeight = Math.max(1, args.rowHeight);
  const viewportHeight = Math.max(0, args.viewportHeight);
  const scrollTop = Math.max(0, args.scrollTop);

  if (total <= minTotal || viewportHeight <= 0) {
    return {
      active: false,
      startIndex: 0,
      endIndex: total,
      offsetBeforePx: 0,
      offsetAfterPx: 0,
    };
  }

  const stride = rowStridePx(rowHeight, columns, args.mode);
  const totalRows = Math.ceil(total / columns);
  // 切标签 / 切视图模式后内容总高可能骤缩，而恢复的 scrollTop 仍停在旧视图
  // 的深度（甚至超过新列表总高）。不 clamp 会让 firstVisibleRow 越过 totalRows，
  // 进而 startIndex > endIndex → 窗口切片为空 + offsetBeforePx 撑出巨大 spacer，
  // 表现为「目录里所有文件都不展示」且 F5 不动滚动无法自愈。clamp 到末行，
  // 保证窗口永不为空并挂载可视尾部行。
  const firstVisibleRow = Math.min(
    Math.max(0, Math.floor(scrollTop / stride)),
    Math.max(0, totalRows - 1),
  );
  const visibleRows = Math.ceil(viewportHeight / stride) + 1;
  const startRow = Math.max(0, firstVisibleRow - overscanRows);
  const endRow = Math.min(totalRows, firstVisibleRow + visibleRows + overscanRows);
  const startIndex = startRow * columns;
  const endIndex = Math.min(total, endRow * columns);
  const offsetBeforePx = startRow * stride;
  const remainingRows = Math.max(0, totalRows - endRow);
  const offsetAfterPx = remainingRows * stride;

  return {
    active: true,
    startIndex,
    endIndex,
    offsetBeforePx,
    offsetAfterPx,
  };
}

export type ThumbRequestWindow = {
  startIndex: number;
  /** 半开区间终点。 */
  endIndex: number;
  /** 窗口内条目数（含 overscan）。 */
  visibleCount: number;
};

/**
 * 按滚动几何计算缩略图/壳图标应请求的条目窗口。
 * 始终覆盖整屏可视行（+ 少量按行高 overscan），不与 IPC 批大小挂钩。
 */
export function computeThumbRequestWindow(args: {
  total: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  columns: number;
  mode: string;
  overscanRows?: number;
  fallbackRows?: number;
}): ThumbRequestWindow {
  const total = Math.max(0, Math.floor(args.total));
  const columns = Math.max(1, Math.floor(args.columns) || 1);
  const overscanRows = args.overscanRows ?? THUMB_REQUEST_OVERSCAN_ROWS;
  const fallbackRows = args.fallbackRows ?? THUMB_REQUEST_FALLBACK_ROWS;
  const rowHeight = Math.max(1, args.rowHeight);
  const viewportHeight = Math.max(0, args.viewportHeight);
  const scrollTop = Math.max(0, args.scrollTop);

  if (total === 0) {
    return { startIndex: 0, endIndex: 0, visibleCount: 0 };
  }

  // 列表尚未 layout 出高度时，先按兜底行数请求，避免空窗把已排队项全部 cancel。
  if (viewportHeight <= 0) {
    const endIndex = Math.min(total, columns * Math.max(1, fallbackRows));
    return { startIndex: 0, endIndex, visibleCount: endIndex };
  }

  const stride = rowStridePx(rowHeight, columns, args.mode);
  const totalRows = Math.ceil(total / columns);
  // 与 computeListVirtualWindow 同口径：切视图/切密度/面板开合后旧 scrollTop 可能
  // 远大于新内容总高。不 clamp 会让 startIndex > endIndex、visibleCount 为负，
  // thumbWindowIndices 夹成空集合 → 缩略图请求清零 + retained 归零 + 全量 cancel
  // （图标/平铺视图图标空白）。clamp 到末行保证请求窗恒非空且界内。
  const firstVisibleRow = Math.min(
    Math.max(0, Math.floor(scrollTop / stride)),
    Math.max(0, totalRows - 1),
  );
  const visibleRows = Math.max(1, Math.ceil(viewportHeight / stride) + 1);
  const startRow = Math.max(0, firstVisibleRow - overscanRows);
  const endRow = Math.min(totalRows, firstVisibleRow + visibleRows + overscanRows);
  const startIndex = startRow * columns;
  const endIndex = Math.min(total, endRow * columns);
  return {
    startIndex,
    endIndex,
    visibleCount: endIndex - startIndex,
  };
}

/**
 * 变高项窗口化（组头 + 行）。`heights[i]` 为第 i 项高度。
 * 前后 spacer 用精确前缀和，避免分组场景退回全量 DOM。
 */
export function computeVariableListVirtualWindow(args: {
  heights: readonly number[];
  scrollTop: number;
  viewportHeight: number;
  overscanItems?: number;
  minTotal?: number;
}): ListVirtualWindow {
  const total = args.heights.length;
  const minTotal = args.minTotal ?? LIST_VIRTUALIZE_MIN_ENTRIES;
  const overscan = args.overscanItems ?? LIST_VIRTUAL_OVERSCAN_ROWS;
  const viewportHeight = Math.max(0, args.viewportHeight);
  const scrollTop = Math.max(0, args.scrollTop);

  if (total <= minTotal || viewportHeight <= 0) {
    return {
      active: false,
      startIndex: 0,
      endIndex: total,
      offsetBeforePx: 0,
      offsetAfterPx: 0,
    };
  }

  const prefix = new Array<number>(total + 1);
  prefix[0] = 0;
  for (let i = 0; i < total; i += 1) {
    prefix[i + 1] = prefix[i]! + Math.max(0, args.heights[i] ?? 0);
  }
  const totalHeight = prefix[total]!;

  let startIndex = 0;
  while (startIndex < total && prefix[startIndex + 1]! < scrollTop) {
    startIndex += 1;
  }
  startIndex = Math.max(0, startIndex - overscan);

  const viewEnd = scrollTop + viewportHeight;
  let endIndex = startIndex;
  while (endIndex < total && prefix[endIndex]! < viewEnd) {
    endIndex += 1;
  }
  endIndex = Math.min(total, endIndex + overscan);

  return {
    active: true,
    startIndex,
    endIndex,
    offsetBeforePx: prefix[startIndex]!,
    offsetAfterPx: Math.max(0, totalHeight - prefix[endIndex]!),
  };
}

/** 便于测试：标准密度 details 行高。 */
export function standardDetailsRowHeight(): number {
  return LIST_ROW_HEIGHT_PX;
}
