// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `src/state/thumbRequestPlan.ts` 的行为契约（层 2，真执行）。
 *
 * 钉的是两条用户可见行为，抽取前它们只存在于 NavigatorView 的编排里：
 * - C′：冷生成期请求窗只覆盖严格可见屏，可见屏结算后恢复 1 行超扫预取；
 * - H：中心优先下发（同距按行序、行内左→右、不拆散整行）。
 */
import assert from "node:assert/strict";
import {
  isCancelStorm,
  planThumbRequestSync,
  strictThumbWindow,
  thumbCancelWindow,
  thumbCenterRow,
  thumbRequestWindow,
  thumbScreenSettled,
  orderThumbIndices,
  pathsLeavingWindow,
  THUMB_REQUEST_WINDOW_MAX_ITEMS,
  type ThumbPlanEntry,
  type ThumbWindowBase,
} from "../src/state/thumbRequestPlan.ts";
import {
  THUMB_REQUEST_CANCEL_OVERSCAN_ROWS,
  THUMB_REQUEST_COLD_OVERSCAN_ROWS,
  THUMB_REQUEST_OVERSCAN_ROWS,
} from "../src/state/listVirtualWindow.ts";

const ROW_HEIGHT = 100;
const VIEWPORT = 400; // 可见行 = ceil(400/100)+1 = 5
const COLS = 4;

function entriesOf(total: number): ThumbPlanEntry[] {
  return Array.from({ length: total }, (_, i) => ({ path: `/e/${i}`, kind: "file" }));
}

function base(total = 40, scrollTop = 0, columns = COLS): ThumbWindowBase {
  return {
    total,
    scrollTop,
    viewportHeight: VIEWPORT,
    rowHeight: ROW_HEIGHT,
    columns,
    mode: "icons",
  };
}

// --- 常量与不变式 ---
assert.equal(THUMB_REQUEST_COLD_OVERSCAN_ROWS, 0, "冷期超扫必须为 0（只请求可见屏）");
assert.ok(
  THUMB_REQUEST_COLD_OVERSCAN_ROWS <= THUMB_REQUEST_OVERSCAN_ROWS &&
    THUMB_REQUEST_OVERSCAN_ROWS < THUMB_REQUEST_CANCEL_OVERSCAN_ROWS,
  "窗口宽度序必须是 cold ≤ 请求窗 < 取消窗",
);

// --- C′：冷期收窗 / warm 恢复 ---
{
  const geometry = base();
  const strict = strictThumbWindow(geometry);
  assert.equal(strict.startIndex, 0, "scrollTop=0 时严格可见屏从第 0 项起");
  assert.equal(strict.endIndex, 5 * COLS, "严格可见屏 = 5 行 × 4 列");

  const coldWin = thumbRequestWindow(geometry, true);
  assert.deepEqual(coldWin, strict, "冷期请求窗必须等于严格可见屏（无屏外超扫行）");

  const warmWin = thumbRequestWindow(geometry, false);
  assert.equal(
    warmWin.endIndex,
    strict.endIndex + THUMB_REQUEST_OVERSCAN_ROWS * COLS,
    "结算后请求窗向下恢复 1 行超扫预取",
  );
  assert.ok(warmWin.endIndex > strict.endIndex);
}

// --- 取消窗恒 ⊇ 请求窗（边缘行反复重载的根因保护） ---
{
  for (const scrollTop of [0, 137, 200, 3333]) {
    const geometry = base(40, scrollTop);
    const cold = thumbRequestWindow(geometry, true);
    const warm = thumbRequestWindow(geometry, false);
    const cancel = thumbCancelWindow(geometry);
    for (const win of [cold, warm]) {
      assert.ok(
        cancel.startIndex <= win.startIndex && cancel.endIndex >= win.endIndex,
        `取消窗必须覆盖请求窗（scrollTop=${scrollTop}）`,
      );
    }
  }
}

// --- H：中心行取严格可见屏中线 ---
{
  assert.equal(thumbCenterRow(strictThumbWindow(base()), COLS), 2);
  // scrollTop=200 → 首行 2，可见行 2..6，中线 4。
  assert.equal(thumbCenterRow(strictThumbWindow(base(40, 200)), COLS), 4);
}

// --- H：中心优先顺序（同距按行序、行内左→右、不拆散整行） ---
{
  const geometry = base();
  const plan = planThumbRequestSync({
    entries: entriesOf(40),
    base: geometry,
    coldStart: true,
    order: "center-first",
  });
  assert.deepEqual(
    plan.orderedEntries.slice(0, 4).map((entry) => entry.path),
    ["/e/8", "/e/9", "/e/10", "/e/11"],
    "中线所在行（行 2）必须最先下发",
  );
  assert.deepEqual(
    plan.orderedEntries.slice(4, 8).map((entry) => entry.path),
    ["/e/4", "/e/5", "/e/6", "/e/7"],
    "同距（行 1/行 3）按行序：上行先于下行",
  );
  // 行内始终左→右，且整行连续——不得拆散。
  const rowOf = (index: number) => Math.floor(index / COLS);
  const rows: number[][] = [];
  for (const entry of plan.orderedEntries) {
    const index = Number(entry.path.split("/").pop());
    const row = rowOf(index);
    const last = rows[rows.length - 1];
    if (last && rowOf(last[0]) === row) last.push(index);
    else rows.push([index]);
  }
  for (const row of rows) {
    assert.equal(row.length, COLS, `行 ${rowOf(row[0])} 必须整行连续下发，不得被拆散`);
    const first = row[0];
    assert.deepEqual(row, [first, first + 1, first + 2, first + 3], "行内必须左→右");
  }
  // 覆盖完整请求窗，不丢项。
  assert.equal(plan.orderedEntries.length, 5 * COLS);
  assert.equal(new Set(plan.orderedEntries.map((entry) => entry.path)).size, 5 * COLS);
}

// --- H 的排序单元：中心行两侧同距时按行序，不 LIFO ---
{
  // columns=2、中线行 2 → 各行距中心 2/1/0/1，期望行 2 → 行 1 → 行 3 → 行 0。
  const ordered = orderThumbIndices([0, 1, 2, 3, 4, 5, 6, 7], 2, 2);
  assert.deepEqual(ordered, [4, 5, 2, 3, 6, 7, 0, 1], "同距按行序、行内左→右");
}

// --- 列表/详情（columns=1）默认自上而下 ---
{
  const geometry = base(40, 0, 1);
  const plan = planThumbRequestSync({
    entries: entriesOf(40),
    base: geometry,
    coldStart: true,
    order: "top-down",
  });
  const indices = plan.orderedEntries.map((entry) => Number(entry.path.split("/").pop()));
  assert.deepEqual(
    indices,
    [...indices].sort((a, b) => a - b),
    "top-down 必须严格升序（列表视图不得中途先出中间行）",
  );
}

// --- 结算判定（C′ 入口）：缓存 / 负缓存 / 非图标视图 ---
{
  const entries = entriesOf(8);
  const win = strictThumbWindow(base(8));
  const wantAll = () => true;
  const noneCached = () => false;
  assert.equal(
    thumbScreenSettled({
      enabled: false,
      entries,
      requestWindow: win,
      wantsContent: wantAll,
      isCached: noneCached,
      isKnownThumbless: noneCached,
    }),
    true,
    "非图标视图没有内容缩略图通道，直接视为已结算",
  );
  assert.equal(
    thumbScreenSettled({
      enabled: true,
      entries,
      requestWindow: win,
      wantsContent: wantAll,
      isCached: noneCached,
      isKnownThumbless: noneCached,
    }),
    false,
    "可见屏内有未结算的媒体条目 → 冷生成期",
  );
  assert.equal(
    thumbScreenSettled({
      enabled: true,
      entries,
      requestWindow: win,
      wantsContent: wantAll,
      isCached: noneCached,
      isKnownThumbless: () => true,
    }),
    true,
    "G 负缓存判定的项算已结算（否则 cold 永久卡死）",
  );
  assert.equal(
    thumbScreenSettled({
      enabled: true,
      entries,
      requestWindow: win,
      wantsContent: () => false,
      isCached: noneCached,
      isKnownThumbless: noneCached,
    }),
    true,
    "可见屏内没有需要缩略图的条目 → 不算冷",
  );
}

// --- 取消窗 diff：只 cancel 真正离开宽窗的路径 ---
{
  const geometry = base(40, 0);
  const first = planThumbRequestSync({ entries: entriesOf(40), base: geometry, coldStart: true });
  assert.deepEqual(first.leavingPaths, [], "首轮没有 previousRetained，不得 cancel 任何路径");
  const empty = planThumbRequestSync({
    entries: entriesOf(40),
    base: geometry,
    coldStart: true,
    previousRetained: new Set(),
  });
  assert.deepEqual(empty.leavingPaths, []);
  const previous = new Set(["/e/0", "/e/999"]);
  const leaving = pathsLeavingWindow(previous, first.retainedPaths);
  assert.deepEqual(leaving, ["/e/999"], "仍在取消窗内的路径不得被 cancel");
  // 视口固定集 = 请求窗内路径
  assert.equal(first.requestPaths.size, 5 * COLS);
}

// --- 退化窗护栏：几何失真帧不请求、不扩窗、不 cancel（2026-12-03 实测回归） ---
{
  const total = 2591;
  const entries = entriesOf(total);
  // 实测失真帧：win=0-2591（覆盖整目录）——用可复现的最小几何构造超阈值窗。
  const geometry = base(total, 0, COLS);
  const previous = new Set(entries.map((entry) => entry.path)); // 模拟退化帧已扩到整目录
  const degenerate = planThumbRequestSync({
    entries,
    base: { ...geometry, viewportHeight: 0, rowHeight: 1, columns: 9999 },
    coldStart: false,
    previousRetained: previous,
  });
  assert.ok(
    degenerate.requestWindow.visibleCount > THUMB_REQUEST_WINDOW_MAX_ITEMS,
    "构造的失真几何必须产生超阈值窗（护栏触发前提）",
  );
  assert.deepEqual(degenerate.orderedEntries, [], "退化帧不得下发请求（等下一帧几何恢复）");
  assert.equal(degenerate.requestPaths.size, 0, "退化帧不得扩 pinned");
  assert.deepEqual(
    [...degenerate.retainedPaths].sort(),
    [...previous].sort(),
    "退化帧 retained 冻结为上一轮，不得扩窗",
  );
  assert.deepEqual(degenerate.leavingPaths, [], "退化帧不得 cancel");
}

// --- cancel 风暴护栏：单帧 leaving 超过总量一半时跳过 cancel ---
{
  assert.equal(isCancelStorm(0, 2591), false);
  assert.equal(isCancelStorm(63, 100), false, "绝对下限内正常导航不触发");
  assert.equal(isCancelStorm(200, 2591), false, "整屏翻页量级（远小于总量一半）不触发");
  assert.equal(isCancelStorm(2321, 2591), true, "实测风暴量级必须触发");
  assert.equal(isCancelStorm(100, 120), true, "小目录里半数以上离开也触发");

  // 端到端：上一轮 retained 是整目录（退化帧遗留），本轮窗口恢复正常，
  // leaving 必然巨大 → 护栏跳过 cancel，pinned 保持上一轮不回缩。
  const total = 400;
  const entries = entriesOf(total);
  const previous = new Set(entries.map((entry) => entry.path));
  const plan = planThumbRequestSync({
    entries,
    base: base(total, 0),
    coldStart: false,
    previousRetained: previous,
  });
  assert.ok(plan.leavingPaths.length === 0, "风暴量级 leaving 必须被护栏吞掉");
  assert.ok(
    plan.retainedPaths.size > 0 && plan.retainedPaths.size < previous.size,
    "风暴帧 retained 正常更新为新取消窗；下一帧 diff 自然归零（cancel 仅延迟一帧）",
  );
}

console.log("thumb-request-plan checks OK");
