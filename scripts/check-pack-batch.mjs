// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Packs 分区「批量更新/重装」的 surface gate —— ADR 0025 baseline。
 *
 * 覆盖三层：
 * 1. FE 纯逻辑：src/components/extensions/packBatch.ts 保持纯函数（无 invoke / 无响应式）；
 * 2. FE↔BE 名称奇偶：批量执行器复用行内同套命令——
 *    extension_host_install_pack_from_feed / managed_dependency_upgrade / managed_dependency_ensure
 *    与 commands.rs 定义、lib.rs 注册逐字成对（重命名 = 静默断连）；
 * 3. 行为单元：spawn scripts/pack-batch-checks.ts（资格判定 + 选择过滤 + 全选有更新）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pure = read("src/components/extensions/packBatch.ts");
const view = read("src/components/extensions/ExtensionsPacksSection.vue");
const extCommands = read("src-tauri/src/extension_host/commands.rs");
const mdCommands = read("src-tauri/src/managed_dependency/commands.rs");
const lib = read("src-tauri/src/lib.rs");
const zhCN = read("src/i18n/locales/zh-CN.json");

// --- 1. 纯模块：导出齐全且真纯 ---
assert.ok(pure.includes("export function batchEligibleIds"), "batchEligibleIds must be exported");
assert.ok(pure.includes("export function updatableIds"), "updatableIds must be exported");
assert.ok(!pure.includes("invoke("), "packBatch must not call invoke (stays pure)");
assert.ok(!pure.includes(".value"), "packBatch must not read refs (stays pure)");

// --- 2. Vue 接线：选择状态 + 批量执行器 + 进度横幅 ---
assert.ok(
  view.includes("import { batchEligibleIds, updatableIds, type PackBatchMode }"),
  "ExtensionsPacksSection must import the pure batch module",
);
assert.ok(
  view.includes("const selectedIds = ref<Set<string>>(new Set())"),
  "selection state must be a Set of row ids",
);
assert.ok(view.includes("async function runBatch(mode: PackBatchMode)"), "runBatch must exist");
assert.ok(
  view.includes("@change=\"toggleBatchSelect(row.id, $event)\""),
  "each row must carry a selection checkbox",
);
assert.ok(view.includes("@click=\"selectAllUpdates\""), "batch bar must offer select-all-updates");
assert.ok(view.includes("@click=\"runBatch('primary')\""), "batch bar must run the primary batch");
assert.ok(view.includes("@click=\"runBatch('reinstall')\""), "batch bar must run the reinstall batch");
assert.ok(view.includes("@click=\"clearBatchSelection\""), "batch bar must clear the selection");
assert.ok(
  view.includes("v-if=\"batchProgress\""),
  "a live progress banner must render during batch execution",
);
assert.ok(
  view.includes("v-if=\"busyRow && !batchProgress\""),
  "the single-row busy banner must not duplicate the batch progress banner",
);
assert.ok(
  view.includes(":disabled=\"busyId !== null || batchRunning\""),
  "row controls must be disabled while a batch runs",
);

// --- 3. FE↔BE 名称奇偶（批量复用行内命令，逐字） ---
// FE 调用点（runBatch 内）
assert.ok(
  view.includes('"extension_host_install_pack_from_feed"'),
  "runBatch must invoke extension_host_install_pack_from_feed",
);
assert.ok(view.includes('"managed_dependency_upgrade"'), "runBatch must invoke managed_dependency_upgrade");
assert.ok(view.includes('"managed_dependency_ensure"'), "runBatch must invoke managed_dependency_ensure");
// BE 定义
assert.ok(
  extCommands.includes("pub async fn extension_host_install_pack_from_feed"),
  "backend must define extension_host_install_pack_from_feed",
);
assert.ok(mdCommands.includes("pub async fn managed_dependency_ensure"), "backend must define managed_dependency_ensure");
assert.ok(mdCommands.includes("pub async fn managed_dependency_upgrade"), "backend must define managed_dependency_upgrade");
// BE 注册
assert.ok(
  lib.includes("extension_host::extension_host_install_pack_from_feed,"),
  "lib.rs must register extension_host_install_pack_from_feed in invoke_handler",
);
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_ensure,"),
  "lib.rs must register managed_dependency_ensure in invoke_handler",
);
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_upgrade,"),
  "lib.rs must register managed_dependency_upgrade in invoke_handler",
);

// --- i18n：批量 key 存在（跨 locale 奇偶由 test:i18n 把守） ---
for (const key of [
  "batchBarLabel",
  "batchSelected",
  "batchSelectUpdates",
  "batchRunPrimary",
  "batchRunReinstall",
  "batchClear",
  "batchProgress",
  "batchDone",
  "batchFailed",
]) {
  assert.ok(zhCN.includes(`"${key}"`), `zh-CN must define extensions.${key}`);
}

// --- 行为单元 ---
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/pack-batch-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "pack-batch behavior checks failed");

console.log("pack-batch OK: pure eligibility + Vue wiring + FE/BE command parity + i18n keys.");
