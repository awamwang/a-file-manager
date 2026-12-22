// SPDX-License-Identifier: GPL-3.0-only
// Behavioral unit for the ADR 0036 task-center split rules. Pinned by scripts/check-task-center.mjs.
// Imports only pure logic — synthetic LongTask objects are written straight into the
// `tasks` ref, so no Tauri runtime or window.localStorage is touched.
import assert from "node:assert/strict";
import {
  activeTasks,
  hasRealProgress,
  progressUnit,
  recordTasks,
  shouldAutoExpand,
  taskPercent,
  taskRevealable,
  tasks,
  DEFAULT_CONFIG,
  clampMaxRecords,
  clampRetentionDays,
  MAX_MAX_RECORDS,
  MAX_RETENTION_DAYS,
  MIN_MAX_RECORDS,
  MIN_RETENTION_DAYS,
  type LongTask,
  type LongTaskKind,
  type TaskCenterConfig,
} from "../src/state/taskCenter.ts";

const mk = (over: Partial<LongTask> & { id: string; kind: LongTaskKind }): LongTask => ({
  status: "running",
  firstSourceName: "item",
  sourceCount: 1,
  destDir: "C:/dest",
  bytesDone: 0,
  bytesTotal: 0,
  itemsDone: 0,
  itemsTotal: 0,
  startedAt: 1,
  endedAt: null,
  error: null,
  resultCount: 0,
  resultPaths: [],
  ledger: true,
  ...over,
});

const cfg: TaskCenterConfig = { ...DEFAULT_CONFIG };

// 1) 进行中只装「正在跑且有真实进度」的操作：delete/restore 无进度 → 不在进行中。
tasks.value = [
  mk({ id: "copy-1", kind: "copy", bytesTotal: 100, bytesDone: 30 }),
  mk({ id: "del-1", kind: "delete", status: "running" }),
  mk({ id: "ren-1", kind: "rename", itemsTotal: 8, itemsDone: 2 }),
];
assert.equal(hasRealProgress(tasks.value[0] as LongTask), true);
assert.equal(hasRealProgress(tasks.value[1] as LongTask), false, "delete has no real progress");
assert.deepEqual(
  activeTasks.value.map((t) => t.id).sort(),
  ["copy-1", "ren-1"],
  "only real-progress running tasks are active",
);

// 2) 记录台账：已完成且 ledger=true；未完成 / 内部动作不进台账。
tasks.value = [
  mk({ id: "copy-done", kind: "copy", status: "completed", bytesTotal: 100, bytesDone: 100 }),
  mk({ id: "del-done", kind: "delete", status: "completed" }),
  mk({ id: "undo-clean", kind: "delete", status: "completed", ledger: false }),
  mk({ id: "running", kind: "copy", bytesTotal: 10 }),
];
assert.deepEqual(
  recordTasks.value.map((t) => t.id).sort(),
  ["copy-done", "del-done"],
  "finished ledger entries only",
);
assert.equal(
  recordTasks.value.some((t) => t.id === "undo-clean"),
  false,
  "internal (ledger=false) actions never appear in records",
);

// 3) 体量门槛：有真实进度但字节低于门槛 → 不自动展开。
const small = mk({ id: "tiny", kind: "copy", bytesTotal: 50, bytesDone: 10 });
assert.equal(shouldAutoExpand(small, cfg), true, "default threshold 0 always expands real progress");
assert.equal(
  shouldAutoExpand(small, { ...cfg, autoExpandMinBytes: 200 }),
  false,
  "below the byte threshold a task must not interrupt",
);
const noProgress = mk({ id: "del-run", kind: "delete" });
assert.equal(shouldAutoExpand(noProgress, cfg), false, "no-progress never auto-expands");

// 4) 进度百分比：传输按字节、压缩/重命名按条目；无分母 → null（不再 indeterminate 动画）。
assert.equal(taskPercent(mk({ id: "a", kind: "copy", bytesTotal: 200, bytesDone: 50 })), 25);
assert.equal(taskPercent(mk({ id: "b", kind: "rename", itemsTotal: 4, itemsDone: 1 })), 25);
assert.equal(taskPercent(mk({ id: "c", kind: "rename" })), null);
assert.equal(progressUnit("copy"), "bytes");
assert.equal(progressUnit("move"), "bytes");
assert.equal(progressUnit("compress"), "items");
assert.equal(progressUnit("extract"), "items");
assert.equal(progressUnit("rename"), "items");

// 5) 删除行不可跳转（D9），其余带目标/结果的行可跳转。
assert.equal(taskRevealable(mk({ id: "d", kind: "delete", status: "completed", resultPaths: ["C:/x"] })), false);
assert.equal(taskRevealable(mk({ id: "cp", kind: "copy", status: "completed", resultPaths: ["C:/x"] })), true);
assert.equal(taskRevealable(mk({ id: "rs", kind: "restore", status: "completed" })), true, "restore has destDir");

// 6) 可取消集合：copy/move/compress/extract/rename 可取消；delete/restore 后端无 token。
import { kindCancellable } from "../src/state/taskCenter.ts";
import { legacyResultPath } from "../src/state/taskCenterPaths.ts";

// 7) FIL-70 历史迁移：POSIX / Windows / UNC 各自用本地分隔符，不写死反斜杠。
assert.equal(legacyResultPath("/Users/me/Downloads/", "report.md"), "/Users/me/Downloads/report.md");
assert.equal(legacyResultPath("/Users/me/Downloads", "report.md"), "/Users/me/Downloads/report.md");
assert.equal(legacyResultPath("C:\\Data\\Out\\", "report.md"), "C:\\Data\\Out\\report.md");
assert.equal(legacyResultPath("\\\\server\\share\\", "report.md"), "\\\\server\\share\\report.md");
for (const kind of ["copy", "move", "compress", "extract", "rename"] as LongTaskKind[]) {
  assert.equal(kindCancellable(kind), true, `${kind} must be cancellable`);
}
for (const kind of ["delete", "restore"] as LongTaskKind[]) {
  assert.equal(kindCancellable(kind), false, `${kind} has no backend cancel token`);
}

// 8) 配置滑杆与数字框共用同一套夹取：越界回到上下限，非数字回到默认。
assert.equal(clampRetentionDays(1), MIN_RETENTION_DAYS);
assert.equal(clampRetentionDays(365), MAX_RETENTION_DAYS);
assert.equal(clampRetentionDays(0), MIN_RETENTION_DAYS);
assert.equal(clampRetentionDays(400), MAX_RETENTION_DAYS);
assert.equal(clampRetentionDays(Number.NaN), DEFAULT_CONFIG.retentionDays);
assert.equal(clampMaxRecords(10), MIN_MAX_RECORDS);
assert.equal(clampMaxRecords(1000), MAX_MAX_RECORDS);
assert.equal(clampMaxRecords(9), MIN_MAX_RECORDS);
assert.equal(clampMaxRecords(1001), MAX_MAX_RECORDS);
assert.equal(clampMaxRecords(Number.NaN), DEFAULT_CONFIG.maxRecords);

console.log("task-center-checks OK (active/record split, expand gating, units, reveal, cancel set).");
