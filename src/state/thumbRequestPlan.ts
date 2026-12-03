// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Navigator 缩略图请求计划（纯模块，无 Vue / 无状态）。
 *
 * 把原先直接写在 `NavigatorView.vue` 里的三件事抽出来，供视图与 Node
 * strip-types 检查共用：
 *
 * - **请求窗 / 取消窗**：按滚动几何算窄请求窗与宽取消窗（FIL-33/FIL-50）；
 * - **C′ 冷生成期收窗**：严格可见屏未结算时请求窗超扫收到
 *   `THUMB_REQUEST_COLD_OVERSCAN_ROWS`，把串行 COM 吞吐全留给可见行；
 * - **H 中心优先下发**：扁平图标/平铺视图按「行距视口中心的距离」由内向外排序，
 *   串行管线被慢文件堵住时先补齐用户正在看的中间行。
 *
 * 策略见 `docs/shell-icon-thumbnail-loading.md` §4.3/§4.4。
 * 契约脚本：`scripts/check-thumb-request-plan.mjs`。
 */

import {
  computeThumbRequestWindow,
  THUMB_REQUEST_CANCEL_OVERSCAN_ROWS,
  THUMB_REQUEST_COLD_OVERSCAN_ROWS,
  THUMB_REQUEST_OVERSCAN_ROWS,
  type ThumbRequestWindow,
} from "./listVirtualWindow.ts";

/** 计划只关心「要请求哪个路径」，kind 原样透传（视图要拿它判是否需要内容缩略图）。 */
export type ThumbPlanEntry = { path: string; kind?: string };

/** `computeThumbRequestWindow` 的几何入参；两个窗由同一份几何派生，避免口径漂移。 */
export type ThumbWindowBase = {
  total: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  columns: number;
  mode: string;
};

/** 下发顺序：中心优先（图标/平铺）或自上而下（列表/详情、分组视图）。 */
export type ThumbRequestOrder = "center-first" | "top-down";

export type ThumbRequestPlan = {
  /** 窄窗：本轮要请求内容缩略图的条目范围。 */
  requestWindow: ThumbRequestWindow;
  /** 宽窗：只有离开它才 cancel / soft，消除边缘行反复重载。 */
  cancelWindow: ThumbRequestWindow;
  /** 按下发顺序排好的条目（仍指向入参数组里的同一批对象）。 */
  orderedEntries: ThumbPlanEntry[];
  /** 请求窗内路径集合（视口固定集 FIL-68）。 */
  requestPaths: Set<string>;
  /** 取消窗内路径集合。 */
  retainedPaths: Set<string>;
  /** 上一轮在取消窗内、本轮不在的路径（需 cancel）。 */
  leavingPaths: string[];
};

/** C′：严格可见屏（overscan=COLD）窗——用于判断可见屏是否已结算。 */
export function strictThumbWindow(base: ThumbWindowBase): ThumbRequestWindow {
  return computeThumbRequestWindow({
    ...base,
    overscanRows: THUMB_REQUEST_COLD_OVERSCAN_ROWS,
  });
}

/**
 * 请求窗：冷生成期收到 COLD（只请求可见屏），可见屏结算后恢复 OVERSCAN 做预取。
 * 取消窗不受此影响（warm 回滚保护不变）。
 */
export function thumbRequestWindow(
  base: ThumbWindowBase,
  coldStart: boolean,
): ThumbRequestWindow {
  if (coldStart) return strictThumbWindow(base);
  return computeThumbRequestWindow({
    ...base,
    overscanRows: THUMB_REQUEST_OVERSCAN_ROWS,
  });
}

/** 取消窗（宽）：恒比请求窗宽，与冷期无关。 */
export function thumbCancelWindow(base: ThumbWindowBase): ThumbRequestWindow {
  return computeThumbRequestWindow({
    ...base,
    overscanRows: THUMB_REQUEST_CANCEL_OVERSCAN_ROWS,
  });
}

/**
 * C′ 判定：严格可见屏内「需要内容缩略图」的条目是否全部结算。
 * 结算 = 命中缓存 **或** 已被 G 负缓存判定无缩略图；否则一个永远取不到图的文件
 * 会把 cold 永久卡死、预取再也回不来。
 *
 * 非图标视图没有内容缩略图通道，直接视为已结算（`enabled=false`）。
 */
export function thumbScreenSettled(args: {
  enabled: boolean;
  entries: readonly ThumbPlanEntry[];
  requestWindow: ThumbRequestWindow;
  wantsContent: (entry: ThumbPlanEntry) => boolean;
  isCached: (entry: ThumbPlanEntry) => boolean;
  isKnownThumbless: (entry: ThumbPlanEntry) => boolean;
}): boolean {
  if (!args.enabled) return true;
  for (const index of thumbWindowIndices(args.entries, args.requestWindow)) {
    const entry = args.entries[index];
    if (!entry?.path) continue;
    if (!args.wantsContent(entry)) continue;
    if (!args.isCached(entry) && !args.isKnownThumbless(entry)) return false;
  }
  return true;
}

/** 窗口内实际有 path 的条目下标（升序）。空槽位跳过，保持与视图渲染序一致。 */
export function thumbWindowIndices(
  entries: readonly ThumbPlanEntry[],
  requestWindow: ThumbRequestWindow,
): number[] {
  const indices: number[] = [];
  const start = Math.max(0, Math.min(requestWindow.startIndex, entries.length));
  const end = Math.max(start, Math.min(requestWindow.endIndex, entries.length));
  for (let i = start; i < end; i += 1) {
    if (!entries[i]?.path) continue;
    indices.push(i);
  }
  return indices;
}

/**
 * H 的中心行：取**严格可见屏**的中线（用户盯着的是可见区，不是超扫后的请求窗）。
 * 半开区间下 `endIndex - 1` 才是最后可见条目。
 */
export function thumbCenterRow(
  visibleWindow: ThumbRequestWindow,
  columns: number,
): number {
  const cols = Math.max(1, Math.floor(columns) || 1);
  const firstVisibleRow = Math.floor(visibleWindow.startIndex / cols);
  const lastVisibleRow = Math.max(
    firstVisibleRow,
    Math.floor(Math.max(0, visibleWindow.endIndex - 1) / cols),
  );
  return (firstVisibleRow + lastVisibleRow) / 2;
}

/**
 * H：按「行距视口中心的距离」由内向外排下标；同距按行序、行内左→右（不拆散整行）。
 * 理由：串行管线（一次一批在途 + `BATCH_THUMB`）遇个别慢文件会队头阻塞，自上而下时
 * 慢行之后的整段都空白；中心优先保证被堵住时先补齐的是中间行。
 */
export function orderThumbIndices(
  indices: readonly number[],
  columns: number,
  centerRow: number,
): number[] {
  const cols = Math.max(1, Math.floor(columns) || 1);
  return [...indices].sort((a, b) => {
    const distanceA = Math.abs(Math.floor(a / cols) - centerRow);
    const distanceB = Math.abs(Math.floor(b / cols) - centerRow);
    return distanceA - distanceB || a - b;
  });
}

/** 上一轮在取消窗内、本轮不在的路径。 */
export function pathsLeavingWindow(
  previous: ReadonlySet<string>,
  next: Iterable<string>,
): string[] {
  const nextSet = next instanceof Set ? next : new Set(next);
  const leaving: string[] = [];
  for (const path of previous) {
    if (!nextSet.has(path)) leaving.push(path);
  }
  return leaving;
}

/**
 * 退化窗护栏（2026-12-03 实测）：排序/重挂载瞬间几何可能失真一帧，请求窗退化成
 * 覆盖整个目录（实测 win=0-2591）。正常视口即使 8K + 最小图标也远不到 512 项，
 * 超过即视为几何抖动：该帧不请求、不扩 retained/pinned、不 cancel，等下一帧恢复。
 * 否则整目录进 pinned，下一帧恢复后整目录被 cancel+soft（实测 2321 项），
 * 在 48MB 字节预算压力下把缓存成批冲掉（实测 cache 474→52），第一屏反复逐行重载。
 */
export const THUMB_REQUEST_WINDOW_MAX_ITEMS = 512;

/** cancel 风暴护栏：单帧 leaving 同时超过绝对下限与总量一半时视为重渲染抖动。 */
export const THUMB_CANCEL_STORM_MIN_LEAVING = 64;

export function isCancelStorm(leavingCount: number, total: number): boolean {
  return (
    leavingCount > THUMB_CANCEL_STORM_MIN_LEAVING &&
    leavingCount * 2 > Math.max(1, total)
  );
}

/**
 * 一次视口同步的完整计划：算两窗 → 切片 → 排序 → diff 出要 cancel 的路径。
 * 视图只负责「拿几何 / 判冷期 / 发 IPC」，几何与顺序全在这里，便于 headless 断言。
 */
export function planThumbRequestSync(args: {
  entries: readonly ThumbPlanEntry[];
  base: ThumbWindowBase;
  /** 严格可见屏是否已结算（视图按缓存 + 负缓存判定后传入）。 */
  coldStart: boolean;
  order?: ThumbRequestOrder;
  previousRetained?: ReadonlySet<string>;
}): ThumbRequestPlan {
  const columns = Math.max(1, Math.floor(args.base.columns) || 1);
  const requestWindow = thumbRequestWindow(args.base, args.coldStart);
  const cancelWindow = thumbCancelWindow(args.base);
  // 退化窗护栏：几何失真帧请求空窗（不请求、不扩窗、不 cancel），下一帧自愈。
  const degenerate =
    requestWindow.visibleCount > THUMB_REQUEST_WINDOW_MAX_ITEMS;
  const indices = degenerate
    ? []
    : thumbWindowIndices(args.entries, requestWindow);
  const orderedIndices =
    (args.order ?? "top-down") === "center-first"
      ? orderThumbIndices(
          indices,
          columns,
          thumbCenterRow(strictThumbWindow(args.base), columns),
        )
      : indices;
  const orderedEntries: ThumbPlanEntry[] = [];
  for (const index of orderedIndices) {
    const entry = args.entries[index];
    if (entry?.path) orderedEntries.push(entry);
  }
  const retainedIndices = degenerate
    ? []
    : thumbWindowIndices(args.entries, cancelWindow);
  // 退化帧 retained 冻结为上一轮（不扩窗），pinned 不被整目录污染。
  const retainedPaths = degenerate
    ? new Set<string>(args.previousRetained ?? [])
    : new Set<string>();
  if (!degenerate) {
    for (const index of retainedIndices) {
      const entry = args.entries[index];
      if (entry?.path) retainedPaths.add(entry.path);
    }
  }
  const requestPaths = new Set<string>();
  for (const entry of orderedEntries) requestPaths.add(entry.path);
  const leavingPaths = degenerate
    ? []
    : (() => {
        const leaving = pathsLeavingWindow(
          args.previousRetained ?? new Set(),
          retainedPaths,
        );
        // cancel 风暴护栏：单帧 leaving 异常巨大（重排序/重挂载残留）时跳过本轮
        // cancel，只保留 pin，下一帧 retained 自然对齐（leaving 归零）。整目录被
        // cancel+soft 会在字节预算压力下引发成批淘汰 → 可见缩略图反复冷重请。
        return isCancelStorm(leaving.length, args.base.total) ? [] : leaving;
      })();
  return {
    requestWindow,
    cancelWindow,
    orderedEntries,
    requestPaths,
    retainedPaths,
    leavingPaths,
  };
}
