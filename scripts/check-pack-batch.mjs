// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Packs 分区「批量更新/重装」+「异步安装 job」的 surface gate —— ADR 0025 baseline。
 *
 * 覆盖四层：
 * 1. FE 纯逻辑：src/components/extensions/packBatch.ts 保持纯函数（无 invoke / 无响应式）；
 * 2. FE 接线：选择状态 + 并行批量执行器 + job 进度横幅/相位文案；
 * 3. FE↔BE 名称奇偶：
 *    - 异步安装：state/packInstallJobs.ts 的命令名 / 事件名与 commands.rs / install_job.rs
 *      逐字成对（重命名 = 静默断断）；
 *    - 批量复用行内命令：managed_dependency_upgrade / managed_dependency_ensure；
 * 4. 行为单元：spawn scripts/pack-batch-checks.ts（资格判定 + 选择过滤 + 全选有更新
 *    + job 终态分类）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Fold CRLF：多行 needle 必须与 checkout 的 EOL 无关（见 check-gate-eol-robustness.mjs）。
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const pure = read("src/components/extensions/packBatch.ts");
const view = read("src/components/extensions/ExtensionsPacksSection.vue");
const jobStore = read("src/state/packInstallJobs.ts");
const extCommands = read("src-tauri/src/extension_host/commands.rs");
const extJobRust = read("src-tauri/src/extension_host/install_job.rs");
const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
const mdCommands = read("src-tauri/src/managed_dependency/commands.rs");
const lib = read("src-tauri/src/lib.rs");
const zhCN = read("src/i18n/locales/zh-CN.json");

// --- 1. 纯模块：导出齐全且真纯 ---
assert.ok(pure.includes("export function batchEligibleIds"), "batchEligibleIds must be exported");
assert.ok(pure.includes("export function updatableIds"), "updatableIds must be exported");
assert.ok(pure.includes("export function classifyJobCompletion"), "classifyJobCompletion must be exported");
assert.ok(!pure.includes("invoke("), "packBatch must not call invoke (stays pure)");
assert.ok(!pure.includes(".value"), "packBatch must not read refs (stays pure)");

// --- 2. Vue 接线：选择状态 + 并行批量执行器 + job 进度 ---
assert.ok(
  view.includes(
    "import {\n  batchEligibleIds,\n  classifyJobCompletion,\n  updatableIds,\n  type PackBatchMode,\n} from \"./packBatch.ts\"",
  ),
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
  view.includes("v-if=\"busyRow && !batchProgress && !runningJobs.length\""),
  "the single-row busy banner must not duplicate the batch/job banners",
);
assert.ok(
  view.includes('v-for="job in runningJobs"'),
  "each running async install job must render its own progress banner",
);
assert.ok(
  view.includes(":disabled=\"busyId !== null || batchRunning\""),
  "selection controls must be disabled while a synchronous op or batch runs",
);
assert.ok(
  view.includes(":disabled=\"rowBusy(row.id)\""),
  "row actions must follow per-row busyness (async installs only lock their own row)",
);
assert.ok(
  view.includes("const anyBusy = computed("),
  "global controls must share one anyBusy definition (sync op / batch / running jobs)",
);
assert.ok(
  view.includes("void ensurePackInstallJobsStarted();"),
  "the section must restore + subscribe to install jobs on mount",
);
assert.ok(
  view.includes("watch(packInstallJobs,"),
  "terminal install jobs must be handled through the reactive job store",
);

// --- 3. FE↔BE 名称奇偶（逐字） ---
// 3a. 异步安装 job：FE store ↔ BE 命令/事件
assert.ok(
  jobStore.includes('"extension_host_install_pack_from_feed_async"'),
  "packInstallJobs must invoke extension_host_install_pack_from_feed_async",
);
assert.ok(
  jobStore.includes('"extension_host_install_jobs"'),
  "packInstallJobs must query extension_host_install_jobs to restore snapshots",
);
assert.ok(
  jobStore.includes('"extension-host:install-job"'),
  "packInstallJobs must subscribe to the extension-host:install-job event",
);
assert.ok(
  extJobRust.includes('pub const EXTENSION_INSTALL_EVENT: &str = "extension-host:install-job";'),
  "backend event name must match the FE literal exactly",
);
assert.ok(
  extCommands.includes("pub async fn extension_host_install_pack_from_feed_async"),
  "backend must define extension_host_install_pack_from_feed_async",
);
assert.ok(
  extCommands.includes("pub fn extension_host_install_jobs()"),
  "backend must define extension_host_install_jobs",
);
assert.ok(
  lib.includes("extension_host::extension_host_install_pack_from_feed_async,"),
  "lib.rs must register extension_host_install_pack_from_feed_async in invoke_handler",
);
assert.ok(
  lib.includes("extension_host::extension_host_install_jobs,"),
  "lib.rs must register extension_host_install_jobs in invoke_handler",
);
// 扩展页面（webview）不得自装自更：两个新命令必须在禁止清单测试里。
assert.ok(
  webviewApi.includes('"extension_host_install_pack_from_feed_async"') &&
    webviewApi.includes('"extension_host_install_jobs"'),
  "webview forbidden-command test must cover the two new install commands",
);
// 3b. 批量复用行内命令（runBatch / 行内共用）
assert.ok(view.includes('"managed_dependency_upgrade"'), "runBatch must invoke managed_dependency_upgrade");
assert.ok(view.includes('"managed_dependency_ensure"'), "enable/local-install paths must invoke managed_dependency_ensure");
assert.ok(mdCommands.includes("pub async fn managed_dependency_ensure"), "backend must define managed_dependency_ensure");
assert.ok(mdCommands.includes("pub async fn managed_dependency_upgrade"), "backend must define managed_dependency_upgrade");
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_ensure,"),
  "lib.rs must register managed_dependency_ensure in invoke_handler",
);
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_upgrade,"),
  "lib.rs must register managed_dependency_upgrade in invoke_handler",
);

// --- i18n：批量/job key 存在（跨 locale 奇偶由 test:i18n 把守） ---
for (const key of [
  "batchBarLabel",
  "batchSelected",
  "batchSelectUpdates",
  "batchRunPrimary",
  "batchRunReinstall",
  "batchClear",
  "batchProgressParallel",
  "batchDone",
  "batchFailed",
  "installPhaseDownloading",
  "installPhaseInstalling",
  "installPhaseEnsuring",
]) {
  assert.ok(zhCN.includes(`"${key}"`), `zh-CN must define extensions.${key}`);
}

// --- 4. 行为单元 ---
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/pack-batch-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "pack-batch behavior checks failed");

console.log("pack-batch OK: pure eligibility + async job wiring + FE/BE command parity + i18n keys.");
