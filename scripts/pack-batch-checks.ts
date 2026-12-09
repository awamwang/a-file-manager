// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Packs 分区「批量更新/重装」的行为单元 —— ADR 0025 baseline。
 * 被 scripts/check-pack-batch.mjs spawn 运行（node --experimental-strip-types）。
 */
import assert from "node:assert/strict";
import {
  batchEligibleIds,
  classifyJobCompletion,
  updatableIds,
  type PackBatchRowInfo,
  type PackInstallJobLike,
} from "../src/components/extensions/packBatch.ts";

function row(overrides: Partial<PackBatchRowInfo>): PackBatchRowInfo {
  return {
    id: "pack-a",
    status: "enabled",
    installed: true,
    updateKind: null,
    source: "both",
    ...overrides,
  };
}

// --- primary（更新/安装）：status=update 或 available 的行可执行 ---
const feedUpdate = row({ id: "feed-update", status: "update", updateKind: "feed" });
const managedUpdate = row({ id: "managed-update", status: "update", updateKind: "managed" });
const available = row({ id: "available", status: "available", installed: false, source: "feed" });
const enabled = row({ id: "enabled", status: "enabled" });
const disabled = row({ id: "disabled", status: "disabled" });
const installed = row({ id: "installed", status: "installed" });
const crashed = row({ id: "crashed", status: "crashed" });
const localOnly = row({ id: "local-only", status: "installed", source: "local" });

const allRows = [crashed, feedUpdate, enabled, managedUpdate, available, disabled, installed, localOnly];
const allSelected = new Set(allRows.map((r) => r.id));

assert.deepEqual(
  batchEligibleIds(allRows, allSelected, "primary"),
  ["feed-update", "managed-update", "available"],
  "primary batch = update rows (feed or managed) + available rows, in rows order",
);

// --- reinstall（重装）：已装 + 非托管 + source=both（local-only 无文件夹选择器，不进批量） ---
// crashed 行与行内一致可重装（重装正是修崩溃包的路径）。
assert.deepEqual(
  batchEligibleIds(allRows, allSelected, "reinstall"),
  ["crashed", "feed-update", "enabled", "disabled", "installed"],
  "reinstall batch = installed non-managed rows present in the feed (source=both, crashed included); managed/local-only excluded",
);

// 托管升级行不可重装（其「更新」走 managed_dependency_upgrade，覆盖安装语义不同）。
const managedOnly = [managedUpdate];
assert.deepEqual(
  batchEligibleIds(managedOnly, new Set(["managed-update"]), "reinstall"),
  [],
  "managed-upgrade rows must not be reinstalled in batch",
);

// --- 选择过滤：未勾选的行即使状态匹配也不执行 ---
assert.deepEqual(
  batchEligibleIds(allRows, new Set(["available"]), "primary"),
  ["available"],
  "only selected rows run",
);
assert.deepEqual(batchEligibleIds(allRows, new Set<string>(), "primary"), [], "empty selection runs nothing");
// 勾选了不存在的 id（行已刷新消失）→ 安全忽略。
assert.deepEqual(
  batchEligibleIds(allRows, new Set(["ghost", "available"]), "primary"),
  ["available"],
  "selection ids without a matching row are ignored",
);

// --- updatableIds（「全选有更新」）：只收 status=update，含托管升级行 ---
assert.deepEqual(updatableIds(allRows), ["feed-update", "managed-update"]);
assert.deepEqual(updatableIds([enabled, available]), []);

// available-only 选择的重装按钮不可用（无已装行）。
assert.deepEqual(
  batchEligibleIds([available], new Set(["available"]), "reinstall"),
  [],
  "not-installed rows cannot be reinstalled",
);

// --- classifyJobCompletion：异步安装 job 终态判定（单装与批量共用语义） ---
const job = (overrides: Partial<PackInstallJobLike>): PackInstallJobLike => ({
  status: "done",
  error: null,
  ensureError: null,
  ...overrides,
});

// done + 无 ensure 错误 → 干净完成。
assert.deepEqual(
  classifyJobCompletion(job({})),
  { kind: "done", ensureDeferred: false },
  "a clean done job classifies as done",
);
// done + ensureError → 完成但服务被推迟（ensure 失败不算安装失败）。
assert.deepEqual(
  classifyJobCompletion(job({ ensureError: "spawn failed" })),
  { kind: "done", ensureDeferred: true },
  "ensure failure must NOT flip a done install into a failure",
);
// failed → 带错误信息。
assert.deepEqual(
  classifyJobCompletion(job({ status: "failed", error: "sha256 mismatch" })),
  { kind: "failed", error: "sha256 mismatch" },
  "a failed job carries its error",
);
// failed 且无错误信息 → 兜底文案，不是空串。
assert.deepEqual(
  classifyJobCompletion(job({ status: "failed", error: null })),
  { kind: "failed", error: "pack install failed" },
  "a failed job without error text falls back to a non-empty message",
);

console.log("pack-batch checks OK: eligibility (primary/reinstall), selection filtering, select-all-updates, job completion verified.");
