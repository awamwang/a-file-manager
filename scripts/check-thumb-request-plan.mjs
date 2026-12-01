// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * H（中心优先下发）+ C′（冷生成期收窗）的契约门禁。
 *
 * 这两条行为原先只写在 NavigatorView 的编排里、没有任何回归基线：改了排序或窗口
 * 宽窄都不会有门禁失败，只会让缩略图「逐行扫描 / 中间空白很久」悄悄回来。
 * 现在策略在 `src/state/thumbRequestPlan.ts`，这里同时钉：
 *   1) 纯模块行为（spawn `thumb-request-plan-checks.ts` 真执行）；
 *   2) 视图确实用了它，且不再把窗口/排序写回原地（负针）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const view = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");
const plan = readFileSync(join(root, "src/state/thumbRequestPlan.ts"), "utf8");
const pkg = readFileSync(join(root, "package.json"), "utf8");

// --- 模块职责：两条策略都在这里，不在视图里 ---
assert.ok(plan.includes("THUMB_REQUEST_COLD_OVERSCAN_ROWS"), "C′: 冷期超扫常量必须由计划模块消费");
assert.ok(plan.includes("THUMB_REQUEST_CANCEL_OVERSCAN_ROWS"), "取消窗（宽）由计划模块派生");
assert.ok(plan.includes("export function planThumbRequestSync"), "一次同步的完整计划");
assert.ok(plan.includes("export function thumbScreenSettled"), "C′ 结算判定");
assert.ok(plan.includes("export function orderThumbIndices"), "H 排序");
assert.ok(plan.includes("export function pathsLeavingWindow"), "取消窗 diff");

// --- 视图接线：用模块，且不再内联 ---
assert.ok(view.includes("planThumbRequestSync"), "NavigatorView 必须走计划模块");
assert.ok(view.includes("thumbScreenSettled"), "冷期判定必须走纯模块");
assert.ok(view.includes("strictThumbWindow"), "严格可见屏窗必须走纯模块");
assert.ok(view.includes('order: "center-first"') || view.includes('"center-first" : "top-down"'),
  "下发顺序必须显式声明（中心优先或按视图回退自上而下）",
);
// H 的适用面：只有图标/平铺一行多条才有「慢行堵住其后整行」的问题；
// 列表/详情的契约是自上而下，中心序越界会让列表出现明显跳序。
assert.ok(
  /order:\s*\n?\s*isIconView\.value\s*\|\|\s*isTilesView\.value\s*\?\s*"center-first"\s*:\s*"top-down"/.test(
    view,
  ),
  "H: 中心优先只对图标/平铺生效，列表/详情必须自上而下",
);
assert.ok(
  view.includes("if (plan.leavingPaths.length) cancelShellIconRequests(plan.leavingPaths, size)"),
  "cancel 必须取计划里的 leavingPaths（离开宽窗才 cancel）",
);

// 负针：内联排序/窗口计算不得回到视图（回去就绕过基线）。
assert.ok(!view.includes("orderedRequests"), "H 排序不得内联回 NavigatorView");
assert.ok(!view.includes("rowDistance"), "行距计算不得内联回 NavigatorView");
assert.ok(
  !view.includes("Math.floor(i / columns)"),
  "中心行换算不得内联回 NavigatorView",
);

// --- 门禁接线：孤儿门禁不跑等于没有 ---
assert.ok(pkg.includes("test:thumb-request-plan"), "package.json 必须注册 test:thumb-request-plan");

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/thumb-request-plan-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.status, 0, "thumb-request-plan 单元检查失败");

console.log("thumb-request-plan gate OK");
