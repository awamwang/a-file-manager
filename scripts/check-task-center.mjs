// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0036 wiring gate: the two-list task center, real-progress auto-expand, the
 * ledger opt-out, cancel wiring, item+byte progress, and six-locale copy.
 * Pure reads + one behavioral unit (task-center-checks.ts). Run: node scripts/check-task-center.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const taskCenter = read("src/state/taskCenter.ts");
const host = read("src/components/shell/TaskCenterHost.vue");
const clip = read("src/state/fileClipboard.ts");
const undo = read("src/state/fileUndo/index.ts");
const recycle = read("src/state/recycle/bin.ts");
const menu = read("src/components/navigator/NavigatorContextMenu.vue");
const progress = read("src-tauri/src/file_ops/progress.rs");
const lib = read("src-tauri/src/lib.rs");

// --- state model ------------------------------------------------------------
assert.match(taskCenter, /LongTaskKind\s*=[\s\S]*?"compress"[\s\S]*?"extract"[\s\S]*?"rename"/, "new kinds added to LongTaskKind");
assert.ok(taskCenter.includes("autoExpandMinBytes"), "config carries the byte auto-expand threshold");
assert.ok(taskCenter.includes("ledger"), "LongTask records whether it enters the ledger");
assert.ok(
  /activeTasks[\s\S]*?status === "running"[\s\S]*?hasRealProgress/.test(taskCenter),
  "进行中 = running AND has real progress",
);
assert.ok(
  /recordTasks[\s\S]*?status !== "running"[\s\S]*?ledger/.test(taskCenter),
  "记录 = finished AND ledger",
);
assert.ok(
  /shouldAutoExpand[\s\S]*?hasRealProgress[\s\S]*?bytesTotal >= /.test(taskCenter),
  "auto-expand gated on real progress + byte threshold",
);
assert.ok(
  /if \(!task\.ledger\) \{[\s\S]*?tasks\.value = tasks\.value\.filter/.test(taskCenter),
  "finishing a non-ledger task removes it instead of recording",
);
assert.ok(
  taskCenter.includes('invoke<boolean>("file_ops_cancel"'),
  "cancelLongTask wires up the backend file_ops_cancel command",
);
assert.ok(
  taskCenter.includes("legacyResultPath(destDir, firstName)") &&
    !taskCenter.includes("destDir.replace("),
  "FIL-70 legacy resultPaths must use the platform-aware join, not a hardcoded backslash",
);
assert.ok(
  taskCenter.includes("itemsDone") && taskCenter.includes("itemsTotal"),
  "progress payload carries item counters",
);
assert.ok(
  taskCenter.includes('kind === "delete"') && taskCenter.includes("taskRevealable"),
  "delete rows are marked non-revealable",
);

// --- component wiring -------------------------------------------------------
assert.ok(host.includes('tabActive') && host.includes('tabRecords'), "panel has the two tabs");
assert.ok(host.includes("shouldAutoExpand"), "component consults the auto-expand rule");
assert.ok(host.includes("cancelLongTask") && host.includes("kindCancellable"), "cancel button wired");
assert.ok(host.includes("taskRevealable") && host.includes("canReveal"), "reveal gated per task");
assert.ok(host.includes('pillMode') && host.includes("task-pill--records"), "records capsule is distinct + minimal");
assert.ok(host.includes("progressUnit"), "progress rendered by per-kind unit");
assert.ok(host.includes("task-config-slider"), "retention and max-records use sliders");
assert.equal(
  (host.match(/class="task-config-slider"/g) ?? []).length,
  2,
  "only retention days and max records get sliders",
);
assert.ok(host.includes("onRetentionSlider") && host.includes("onMaxRecordsSlider"), "slider drafts stay in range");
assert.ok(
  host.includes("autoExpandMbDraft") && host.includes('type="number"'),
  "the auto-expand threshold stays a number field",
);

// --- frontend call sites ----------------------------------------------------
assert.ok(clip.includes("renameBatch") && clip.includes('invoke<RenameBatchResult>("file_ops_rename_batch"'), "renameBatch single backend call");
assert.ok(/beginLongTask\([\s\S]*?options\)/.test(clip), "transfer/delete pass options into beginLongTask");
assert.ok(clip.includes('{ ledger: false }'), "copy-abort rollback delete is not ledged");
assert.ok(
  recycle.includes("BeginLongTaskOptions") &&
    /beginLongTask\("restore"[\s\S]*?options\)/.test(recycle),
  "restore forwards the ledger option into beginLongTask",
);
assert.ok(menu.includes('beginLongTask("compress"') && menu.includes('beginLongTask("extract"'), "archive enters the task center");
assert.ok(/archive_compress_zip[\s\S]*?taskId/.test(menu) && /archive_extract_zip[\s\S]*?taskId/.test(menu), "archive invokes pass a taskId");
assert.ok(undo.includes('"file_ops_undo_move"') && !/beginLongTask\(|transferEntries\(/.test(undo) &&
  /restoreRecyclePaths\([^)]*\{ ledger: false \}/.test(undo), "undo paths opt out of the ledger");
assert.match(clip, /finishLongTask\(taskId, result\.ok, result\.error, committed\.length, committed, result\.cancelled\)/);
assert.match(clip, /finishLongTask\(taskId, false, error, paths\.length, paths\)/);

// --- backend ----------------------------------------------------------------
assert.ok(progress.includes("items_done") && progress.includes("with_totals") && progress.includes("fn on_item"), "ProgressEmitter reports item counts");
assert.ok(lib.includes("file_ops::file_ops_cancel"), "file_ops_cancel registered");

// --- six-locale copy --------------------------------------------------------
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const NEW_KEYS = [
  "tabActive",
  "tabRecords",
  "kindCompress",
  "kindExtract",
  "kindRename",
  "cancelTask",
  "activeEmpty",
  "autoExpandMin",
  "autoExpandMinHint",
];
for (const id of LOCALES) {
  const json = JSON.parse(read(`src/i18n/locales/${id}.json`));
  for (const key of NEW_KEYS) {
    assert.ok(
      typeof json?.taskCenter?.[key] === "string" && json.taskCenter[key].trim().length > 0,
      `taskCenter.${key} missing/empty in ${id}`,
    );
  }
}

// --- behavioral unit --------------------------------------------------------
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/task-center-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "task-center behavior checks failed");

console.log(
  "Task center checks OK (ADR 0036: active/record split, real-progress expand gating, ledger opt-out, cancel wiring, item+byte progress, six-locale copy).",
);
