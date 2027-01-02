// SPDX-License-Identifier: GPL-3.0-or-later
/** Single-step undo for Explorer-like file ops (Ctrl+Z). */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  deleteEntries,
  renameEntry,
  type FileOpsResult,
} from "../fileClipboard.ts";
import { restoreRecyclePaths } from "../recycle/bin.ts";
import {
  arrangeUndoRecord,
  dirsAffectedByUndo,
  isContaminated,
  committedUndoPlan,
  moveUndoRecord,
  popRecord,
  pushRecord,
  renameUndoRecord,
  restoreMovedItems,
  type Fingerprint,
  type TransferChange,
  type UndoRecord,
} from "./stack.ts";
import { showToast } from "../toast.ts";
import { i18n } from "../../i18n/index.ts";

export type { UndoRecord };
export { dirsAffectedByUndo };

const stack = ref<UndoRecord[]>([]);

function pushUndo(record: UndoRecord): void {
  stack.value = pushRecord(stack.value, record);
}

/** UN-008: capture the record-time baseline so a later Ctrl+Z can refuse when a
 * foreign program touched the target. Fire-and-forget: while the capture is in
 * flight (or when it fails) the record simply has no baseline and undo proceeds. */
function attachFingerprints(record: UndoRecord, paths: string[]): void {
  void invoke<Array<Fingerprint | null>>("file_ops_fingerprints", { paths })
    .then((fingerprints) => {
      if (record.kind === "copy" || record.kind === "create" || record.kind === "arrange") {
        record.fingerprints = fingerprints;
      }
    })
    .catch(() => undefined);
}

/** UN-008: re-fingerprint now and compare against the record-time baseline. */
async function contaminationCheck(
  record: UndoRecord,
  paths: string[],
): Promise<boolean> {
  if (record.kind !== "copy" && record.kind !== "create" && record.kind !== "arrange") {
    return false;
  }
  const stored =
    record.kind === "copy" || record.kind === "create" || record.kind === "arrange"
      ? record.fingerprints
      : undefined;
  if (!stored) return false;
  try {
    const current = await invoke<Array<Fingerprint | null>>(
      "file_ops_fingerprints",
      { paths },
    );
    return isContaminated(stored, current);
  } catch {
    return false;
  }
}

/** UN-008 refusal: localized toast, no forced delete, no silent skip. The
 * contaminated record is popped so later Ctrl+Z still reach earlier records
 * (UN-006 LIFO discipline: one poisoned record must not strand the stack). */
function contaminatedRefusal(): FileOpsResult & { undone: UndoRecord | null } {
  showToast(i18n.global.t("fileOps.undoContaminated"), "error");
  return { ok: false, paths: [], error: null, undone: null };
}

let undoInFlight = false;
export async function undoLast(): Promise<FileOpsResult & { undone: UndoRecord | null }> {
  if (undoInFlight) return { ok: false, paths: [], error: null, undone: null };
  undoInFlight = true;
  try {
    return await undoTop();
  } finally {
    undoInFlight = false;
  }
}

async function undoTop(): Promise<FileOpsResult & { undone: UndoRecord | null }> {
  const record = stack.value[stack.value.length - 1];
  if (!record) {
    return { ok: false, paths: [], error: "Nothing to undo", undone: null };
  }
  const discard = () => {
    stack.value = stack.value[stack.value.length - 1] === record
      ? popRecord(stack.value).stack
      : stack.value.filter((entry) => entry !== record);
  };

  let result: FileOpsResult;
  switch (record.kind) {
    case "rename":
      result = await renameEntry(record.currentPath, record.previousName);
      break;
    case "move": {
      const before = [...record.items];
      // 撤销是一次性内部动作，不进台账（ADR 0036 D4）。
      result = await restoreMovedItems(record.items, (from, to) =>
        invoke<FileOpsResult>("file_ops_undo_move", { from, to }).catch((err) => ({
          ok: false, paths: [], error: String(err),
        })),
      );
      const restored = before.slice(record.items.length);
      if (result.ok) discard();
      return { ...result, undone: restored.length ? moveUndoRecord(restored) : null };
    }
    case "arrange": {
      // ADR 0046: one whole Flatten / Merge batch. Undo restores from the
      // recorded original paths (directory levels + names), never from naming
      // rules; the fingerprint baseline guards the moved-to targets.
      const targets = record.moves.map((item) => item.to);
      if (await contaminationCheck(record, targets)) {
        discard();
        return contaminatedRefusal();
      }
      type ArrangeUndoOutcome = {
        ok: boolean;
        changes?: TransferChange[];
        error?: string | null;
      };
      const outcome = await invoke<ArrangeUndoOutcome>("file_ops_arrange_undo", {
        moves: record.moves.map((item) => ({ current: item.to, original: item.from })),
        createdDirs: record.createdDirs,
        removedDirs: record.removedDirs,
      }).catch((err) => ({ ok: false, changes: [], error: String(err) }));
      const restoredCurrent = new Set((outcome.changes ?? []).map((change) => change.from));
      if (!outcome.ok) {
        // Partial restore: keep only the moves that are still un-restored in the
        // record (same order + matching fingerprint slots) and leave it on top.
        if (restoredCurrent.size) {
          const keepIndexes = record.moves
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => !restoredCurrent.has(item.to));
          record.moves = keepIndexes.map(({ item }) => item);
          if (record.fingerprints) {
            record.fingerprints = keepIndexes.map(({ index }) => record.fingerprints![index] ?? null);
          }
        }
        return { ok: false, paths: [], error: outcome.error ?? null, undone: null };
      }
      result = {
        ok: true,
        paths: (outcome.changes ?? []).map((change) => change.to),
        error: null,
      };
      break;
    }
    case "copy":
      // UN-008: refuse when a foreign program modified the created items since
      // the copy — deleting them would clobber those edits.
      if (await contaminationCheck(record, record.createdPaths)) {
        discard();
        return contaminatedRefusal();
      }
      result = await deleteEntries(record.createdPaths, false, { ledger: false });
      if (!result.ok && result.paths.length) {
        const count = result.paths.length;
        record.createdPaths.splice(0, count);
        record.fingerprints?.splice(0, count);
        return { ...result, undone: { kind: "copy", createdPaths: result.paths } };
      }
      break;
    case "create":
      // UN-008: same guard for created files/folders.
      if (await contaminationCheck(record, [record.path])) {
        discard();
        return contaminatedRefusal();
      }
      result = await deleteEntries([record.path], true, { ledger: false });
      break;
    case "delete":
      // 批量还原走 restoreRecyclePaths（任务中心 + Rust async worker）；
      // 撤销的还原属内部动作，不进台账（ADR 0036 D4）。
      result = await restoreRecyclePaths(record.originalPaths, { ledger: false });
      // 回收站里已无对应条目（已被还原/清空）：该记录失效，
      // 静默弹出并按“无可撤销”处理，避免报错且不阻塞更早的撤销。
      if (result.ok && !result.paths.length) {
        discard();
        return { ok: false, paths: [], error: "Nothing to undo", undone: null };
      }
      break;
  }

  if (result.ok) {
    discard();
    return { ...result, undone: record };
  }
  return { ...result, undone: null };
}

export function recordRenameUndo(fromPath: string, toPath: string): void {
  pushUndo(renameUndoRecord(fromPath, toPath));
}

export function recordTransferUndo(result: FileOpsResult): void {
  const plan = committedUndoPlan(result.changes);
  if (plan.moves.length) pushUndo({ kind: "move", items: plan.moves });
  else recordCopyUndo(plan.created);
}

export function recordCopyUndo(createdPaths: string[]): void {
  if (!createdPaths.length) return;
  const record: UndoRecord = { kind: "copy", createdPaths: [...createdPaths] };
  pushUndo(record);
  attachFingerprints(record, record.createdPaths);
}

export function recordCreateUndo(path: string): void {
  const record: UndoRecord = { kind: "create", path };
  pushUndo(record);
  attachFingerprints(record, [record.path]);
}

/** ADR 0046: record one whole Flatten / Prefix-Merge batch (single Ctrl+Z step). */
export function recordArrangeUndo(
  changes: readonly TransferChange[],
  createdDirs: readonly string[] = [],
  removedDirs: readonly string[] = [],
): void {
  const record = arrangeUndoRecord(changes, createdDirs, removedDirs);
  if (!record.moves.length && !record.createdDirs.length && !record.removedDirs.length) return;
  pushUndo(record);
  attachFingerprints(record, record.moves.map((item) => item.to));
}

export function recordDeleteUndo(originalPaths: string[]): void {
  if (!originalPaths.length) return;
  pushUndo({ kind: "delete", originalPaths: [...originalPaths] });
}
