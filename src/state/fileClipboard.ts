// SPDX-License-Identifier: GPL-3.0-or-later
/** Shell file clipboard (CF_HDROP) so copy/cut/paste works with File Explorer. */

import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { resetNameConflictBatch, resolveNameConflictChoice } from "./nameConflict.ts";
import {
  isRetryableTransferErrorClass,
  resolveTransferErrorChoice,
  type TransferErrorClass,
} from "./transferError.ts";
import { normalizePathKey } from "./pathKey.ts";
import { dedupeDescendantSources } from "./transferDedup.ts";
import { createdPaths, type TransferChange } from "./fileUndo/stack.ts";
import {
  beginLongTask,
  finishLongTask,
  type BeginLongTaskOptions,
  type LongTaskKind,
} from "./taskCenter.ts";
import { showToast } from "./toast.ts";
import { i18n } from "../i18n/index.ts";
import { isMacPlatform } from "../config/platform.ts";

/**
 * TR-203: `link` is an app-local clipboard mode ("Copy as link" context entry)
 * — the system CF_HDROP clipboard has no link semantics, so it is never synced
 * and paste routes it to shortcut creation instead of a copy.
 */
export type ClipboardMode = "copy" | "cut" | "link";

export type FileOpsResult = {
  ok: boolean;
  paths: string[];
  changes?: TransferChange[];
  error: string | null;
  /** Localized-error contract (`file_ops/mod.rs::classify_error` / `err_code`):
   *  a machine-readable code the frontend maps to `fileOps.error.<code>`.
   *  Null/undefined for successes and hard refusals that keep the raw `error`. */
  errorCode?: string | null;
  /** Named placeholders (e.g. `name`, `path`) interpolated into the localized
   *  line for `errorCode`. */
  errorParams?: Record<string, string> | null;
  /** LC-006/LC-007/LC-008 per-item error class from the backend
   *  (`file_ops/mod.rs::classify_transfer_error`): `in-use` / `access-denied` /
   *  `disk-full` for a retryable single-item failure, else null/undefined for
   *  successes and hard refusals. */
  errorClass?: string | null;
  /** LC-005: true when the user cancelled a tracked copy/move. Partial work was
   *  rolled back (plain copy delete / plain move back); distinct from a failure. */
  cancelled?: boolean;
};

export const clipboardPaths = ref<string[]>([]);
export const clipboardMode = ref<ClipboardMode | null>(null);
/** 远程/虚拟文件剪贴板：paths 是描述符文件名，粘贴前要先 materialize。 */
export const clipboardVirtual = ref(false);

export const hasClipboard = computed(
  () => clipboardPaths.value.length > 0 && clipboardMode.value !== null,
);

/** 剪切态路径键集合；非 cut 时为 null，供列表项半透明判断复用。 */
const cutPathKeys = computed(() => {
  if (clipboardMode.value !== "cut" || !clipboardPaths.value.length) return null;
  return new Set(
    clipboardPaths.value.map((path) => normalizePathKey(path)).filter(Boolean),
  );
});

/** 该项是否处于待剪切（cut clipboard）状态。 */
export function isClipboardCutPath(path: string): boolean {
  const keys = cutPathKeys.value;
  if (!keys) return false;
  const key = normalizePathKey(path);
  return Boolean(key) && keys.has(key);
}

export function setClipboard(paths: string[], mode: ClipboardMode): void {
  clipboardPaths.value = [...paths];
  clipboardMode.value = mode;
  clipboardVirtual.value = false;
  // TR-203: link 模式是应用内状态（CF_HDROP 无链接语义），不写系统剪贴板。
  if (mode === "link") return;
  void invoke("file_ops_clipboard_set", { paths, mode }).catch(() => undefined);
}

export function clearClipboard(): void {
  clipboardPaths.value = [];
  clipboardMode.value = null;
  clipboardVirtual.value = false;
  void invoke("file_ops_clipboard_clear").catch(() => undefined);
}

type ShellClipboardPayload = {
  paths: string[];
  mode: ClipboardMode | null;
  virtualFiles?: boolean;
};

function applyShellClipboard(result: ShellClipboardPayload): void {
  clipboardPaths.value = result.paths ?? [];
  clipboardMode.value =
    result.mode === "copy" || result.mode === "cut" ? result.mode : null;
  clipboardVirtual.value = Boolean(result.virtualFiles);
  if (!clipboardPaths.value.length) {
    clipboardMode.value = null;
    clipboardVirtual.value = false;
  }
}

/** Read CF_HDROP so paste works for copies made in File Explorer. */
export async function refreshClipboardFromSystem(): Promise<void> {
  try {
    const result = await invoke<ShellClipboardPayload>("file_ops_clipboard_get");
    applyShellClipboard(result);
  } catch {
    /* keep the last local snapshot if the shell clipboard is busy */
  }
}

function samePath(left: string, right: string): boolean {
  const norm = (value: string) =>
    value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return norm(left) === norm(right);
}

function baseName(path: string): string {
  const norm = path.replace(/\//g, "\\").replace(/\\+$/, "");
  const idx = norm.lastIndexOf("\\");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/**
 * TR-203: the name chosen for a copy-as-link paste. Windows creates `.lnk`
 * shortcuts; macOS creates a symlink with `.link` so it stays distinguishable
 * from the source. Kept pure so both the FE contract and the platform split are
 * testable headlessly (mirrors `shortcut.rs::shortcut_file_name`).
 */
export function linkPasteName(sourceName: string, mac: boolean): string {
  return `${sourceName} - Shortcut.${mac ? "link" : "lnk"}`;
}

export async function pasteClipboard(destDir: string): Promise<FileOpsResult> {
  // TR-203: link 是应用内剪贴板模式，系统剪贴板刷新会把它覆盖成
  // copy/cut/null，粘贴前跳过刷新。
  if (clipboardMode.value !== "link") await refreshClipboardFromSystem();
  let paths = [...clipboardPaths.value];
  let mode = clipboardMode.value;
  if (!paths.length || !mode) {
    return { ok: false, paths: [], error: "Clipboard is empty" };
  }
  // 远程桌面剪贴板只有 FileGroupDescriptor + FileContents，先落到本机再复制。
  if (clipboardVirtual.value) {
    try {
      const materialized = await invoke<ShellClipboardPayload>(
        "file_ops_clipboard_materialize",
      );
      applyShellClipboard(materialized);
      paths = [...clipboardPaths.value];
      mode = clipboardMode.value;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, paths: [], error };
    }
    if (!paths.length || !mode) {
      return { ok: false, paths: [], error: "Clipboard is empty" };
    }
  }
  const result = await transferEntries(
    paths,
    destDir,
    mode === "link" ? "link" : mode === "copy" ? "copy" : "move",
  );
  if (result.ok && mode === "cut") clearClipboard();
  return result;
}

export async function transferEntries(
  sources: string[],
  destDir: string,
  mode: "copy" | "move" | "link",
  options: BeginLongTaskOptions = {},
): Promise<FileOpsResult> {
  // CF-003 / TR-014: a checked "Apply to all" choice lives only for this batch.
  // Reset at the top so the previous paste's remembered choice never leaks here.
  resetNameConflictBatch();
  // SEL-007 / SEL-011: drop a source already contained in another source so a folder and
  // one of its descendants are processed once, not double-handled in this transfer.
  sources = dedupeDescendantSources(sources);
  const command =
    mode === "copy"
      ? "file_ops_copy"
      : mode === "move"
        ? "file_ops_move"
        : "file_ops_create_shortcuts";
  // 复制/移动属于长任务：进入右下角任务列表并上报进度（FIL-70）。
  const trackedKind: LongTaskKind | null = mode === "copy" || mode === "move" ? mode : null;
  const taskId =
    trackedKind && sources.length ? beginLongTask(trackedKind, sources, destDir, options) : null;
  const changes: TransferChange[] = [];
  try {
    const result = await runTransferBatch(sources, destDir, mode, command, taskId, changes);
    const committed = changes.map((change) => change.to);
    if (taskId) {
      finishLongTask(taskId, result.ok, result.error, committed.length, committed, result.cancelled);
    }
    return { ...result, changes, paths: result.ok ? result.paths : committed };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const paths = changes.map((change) => change.to);
    if (taskId) finishLongTask(taskId, false, error, paths.length, paths);
    return { ok: false, paths, changes, error };
  }
}

async function runTransferBatch(
  sources: string[],
  destDir: string,
  mode: "copy" | "move" | "link",
  command: string,
  taskId: string | null,
  changes: TransferChange[],
): Promise<FileOpsResult> {
  const transferred: string[] = [];
  // CLIP-008 (已拍板 2026-11-22): cut/move sources removed externally while on the
  // clipboard are skipped silently — no dialog, batch continues, one toast at end.
  const skippedMissing: string[] = [];
  for (const source of sources) {
    const name =
      mode === "link"
        ? linkPasteName(baseName(source), isMacPlatform())
        : baseName(source);
    const destFile = `${destDir.replace(/[\\/]+$/, "")}\\${name}`;
    // 同目录粘贴：copy 仍走重名确认弹窗（「保留两者」可生成 - Copy 副本）；
    // cut 保持 Explorer 式无操作，link 的目标名不同不受影响。
    const selfPaste = samePath(source, destFile);
    let conflict = "keep";
    if (!selfPaste || mode === "copy") {
      const info = await invoke<{ exists: boolean; typeMismatch: boolean }>(
        "file_ops_name_conflict_info",
        { destDir, name, source },
      );
      const exists = selfPaste || info.exists;
      if (exists) {
        // TR-013 / CF-006: a file↔folder name clash gets a stronger warning in
        // the dialog; folder-into-folder merge is not a mismatch.
        const choice = await resolveNameConflictChoice(name, !selfPaste && info.typeMismatch);
        if (choice === "cancel") {
          return { ok: false, paths: transferred, error: "Cancelled", cancelled: true };
        }
        conflict = choice;
      }
    }
    const result = await invoke<FileOpsResult>(command, {
      sources: [source],
      destDir,
      conflict,
      taskId,
    });
    // CLIP-008: a move source that no longer exists (deleted/moved/renamed after
    // Ctrl+X) is skipped without a dialog; the backend tags it `path_missing`
    // (`file_ops/mod.rs::classify_error`). Copy keeps the raw error path.
    if (!result.ok && !result.changes?.length && mode === "move" && result.errorCode === "path_missing") {
      skippedMissing.push(source);
      continue;
    }
    // LC-006 / LC-007 / LC-008 (已拍板 2026-11-22): a per-item failure with a
    // recognized error class opens the Explorer-style Retry / Skip / Abort dialog
    // for THIS item. A hard refusal (no class — folder-into-itself, volume root,
    // validation) keeps the existing whole-batch abort.
    let outcome = result;
    while (!outcome.ok && isRetryableTransferErrorClass(outcome.errorClass)) {
      // 已部分提交的合并不能从头重试或按整项跳过。
      if (outcome.changes?.length) break;
      const errorClass = outcome.errorClass as TransferErrorClass;
      const choice = await resolveTransferErrorChoice(errorClass, name);
      if (choice === "retry") {
        outcome = await invoke<FileOpsResult>(command, {
          sources: [source],
          destDir,
          conflict,
          taskId,
        });
        continue;
      }
      if (choice === "skip") {
        // Skip this item, leave its source untouched, and continue the batch.
        outcome = { ok: true, paths: [], error: null };
        break;
      }
      // Abort the whole batch. LC-005 rollback semantics: the failed item's
      // partial destination was already scrubbed by safe_io staging, and for a
      // copy we drop the copies completed in this batch (source stays intact).
      // 回滚删掉的副本会从 changes 去掉，因此不会进入撤销。移动中止留下的已完成项仍可撤销。
      if (mode === "copy" && transferred.length) {
        // 复制中止回滚是传输自身的收尾，属系统内部动作，不进台账（ADR 0036 D4）。
        const rollback = createdPaths(changes);
        if (rollback.length) {
          const removed = await deleteEntries(rollback, true, { ledger: false });
          const deleted = new Set(removed.paths);
          let kept = 0;
          for (const change of changes) {
            if (!deleted.has(change.to)) changes[kept++] = change;
          }
          changes.length = kept;
          if (!removed.ok) return removed;
        }
      }
      return { ok: false, paths: [], error: outcome.error ?? "Aborted" };
    }
    for (const change of outcome.changes ?? []) changes.push(change);
    if (!outcome.ok) {
      // Backend cancel (LC-005): distinct from a failure — record as interrupted.
      return outcome;
    }
    for (const path of outcome.paths) transferred.push(path);
  }
  if (skippedMissing.length) {
    showToast(
      i18n.global.t("fileOps.skippedMissing", { count: skippedMissing.length }),
      "info",
    );
  }
  return { ok: true, paths: transferred, error: null };
}

export async function renameEntry(
  path: string,
  newName: string,
  replace = false,
): Promise<FileOpsResult> {
  return invoke<FileOpsResult>("file_ops_rename", { path, newName, replace });
}

/** A committed rename paired with its origin (backend `RenamedPair`). */
export type RenamedPair = { from: string; to: string };

/** Backend `RenameBatchResult` (ADR 0036 D6/D10). */
export type RenameBatchResult = {
  ok: boolean;
  cancelled: boolean;
  renamed: RenamedPair[];
  failedIndex: number | null;
  error: string | null;
};

/**
 * Batch rename in one IPC round-trip + one task-center entry (replaces the old
 * per-file `file_ops_rename` loop). Runs as a tracked long task so it reports
 * item progress and can be cancelled. Fail-stop: already-renamed items are kept
 * and returned so the caller can record undo for each (D10).
 */
export async function renameBatch(
  plan: { path: string; newName: string }[],
  destDir: string,
  options: BeginLongTaskOptions = {},
): Promise<RenameBatchResult> {
  const empty: RenameBatchResult = {
    ok: true,
    cancelled: false,
    renamed: [],
    failedIndex: null,
    error: null,
  };
  if (!plan.length) return empty;
  const taskId = beginLongTask(
    "rename",
    plan.map((item) => item.path),
    destDir,
    options,
  );
  try {
    const result = await invoke<RenameBatchResult>("file_ops_rename_batch", {
      renames: plan,
      taskId,
    });
    const destinations = result.renamed.map((pair) => pair.to);
    finishLongTask(
      taskId,
      result.ok,
      result.cancelled ? null : result.error,
      result.renamed.length,
      destinations,
      result.cancelled,
    );
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    finishLongTask(taskId, false, message, 0);
    throw err;
  }
}

/** Whether `name` already exists directly under `destDir` (case-insensitive on Windows). */
export async function nameExists(destDir: string, name: string): Promise<boolean> {
  try {
    return await invoke<boolean>("file_ops_name_exists", { destDir, name });
  } catch {
    return false;
  }
}

export async function createFolder(
  parent: string,
  name: string,
): Promise<FileOpsResult> {
  return invoke<FileOpsResult>("file_ops_create_dir", { parent, name });
}

export async function createFile(
  parent: string,
  name: string,
): Promise<FileOpsResult> {
  return invoke<FileOpsResult>("file_ops_create_file", { parent, name });
}

export async function deleteEntries(
  paths: string[],
  permanent = false,
  options: BeginLongTaskOptions = {},
): Promise<FileOpsResult> {
  const command = permanent ? "file_ops_delete_permanent" : "file_ops_delete";
  if (!paths.length) {
    return { ok: true, paths: [], error: null };
  }
  // 批量删除进入任务中心；Rust 侧已 async + spawn_blocking。
  // delete 后端不接收 taskId → 无真实进度 → 永不自动展开，只落台账（ADR 0036 D2）。
  const taskId = beginLongTask("delete", paths, "", options);
  try {
    const result = await invoke<FileOpsResult>(command, { paths });
    finishLongTask(
      taskId,
      result.ok,
      result.error,
      result.paths.length,
      result.paths,
    );
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    finishLongTask(taskId, false, message, 0);
    throw err;
  }
}

export async function pathsWithoutRecycle(paths: string[]): Promise<string[]> {
  return invoke<string[]>("file_ops_can_recycle", { paths });
}
