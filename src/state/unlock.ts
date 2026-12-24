// SPDX-License-Identifier: GPL-3.0-or-later
/** Lock detection & release flow (Windows Restart Manager backend).
 *
 * 两条入口共用本模块：
 *   1. 右键「解除占用」→ `runUnlockFlow()`
 *   2. 删除失败弹框的「解除占用」按钮 → `runUnlockFlow()`
 *
 * 删除失败时先检测失败原因（`file_ops_find_lockers`），只有确实检测到占用
 * 才在失败弹框显示「解除占用」按钮；用户确认后按占用程序清单执行解除：
 * 先优雅关闭（WM_CLOSE），未响应时再二次确认强制结束。
 *
 * 与 `transferError.ts` 一致：弹框状态是单次调用、纯内存，不持久化。
 */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { localizeFileOpError } from "./fileOpsError.ts";
import { deleteEntries, type FileOpsResult } from "./fileClipboard.ts";
import { showToast } from "./toast.ts";

export type LockHolder = {
  pid: number;
  name: string;
  exePath: string;
  serviceShortName: string | null;
  appType: string;
  restartable: boolean;
  lockedFiles: string[];
};

export type LockersResult = {
  ok: boolean;
  holders: LockHolder[];
  error: string | null;
};

export type ReleaseLocksResult = {
  ok: boolean;
  closedPids: number[];
  remaining: LockHolder[];
  error: string | null;
};

export type ForceUnlockResult = {
  ok: boolean;
  closedHandles: number;
  remaining: LockHolder[];
  error: string | null;
};

export type DeleteFailureChoice = "retry" | "cancel" | "unlock";

export async function findLockers(paths: string[]): Promise<LockersResult> {
  if (!paths.length) return { ok: true, holders: [], error: null };
  try {
    return await invoke<LockersResult>("file_ops_find_lockers", { paths });
  } catch (err) {
    return {
      ok: false,
      holders: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function releaseLocks(
  paths: string[],
  pids: number[],
  force: boolean,
): Promise<ReleaseLocksResult> {
  try {
    return await invoke<ReleaseLocksResult>("file_ops_release_locks", {
      paths,
      pids,
      force,
    });
  } catch (err) {
    return {
      ok: false,
      closedPids: [],
      remaining: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function forceUnlock(
  paths: string[],
): Promise<ForceUnlockResult> {
  if (!paths.length) return { ok: true, closedHandles: 0, remaining: [], error: null };
  try {
    return await invoke<ForceUnlockResult>("file_ops_force_unlock", { paths });
  } catch (err) {
    return {
      ok: false,
      closedHandles: 0,
      remaining: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Pure: PIDs we may ask the backend to close (exclude system services — they
 *  cannot be terminated here and must be stopped by the user / SCM). */
export function closeablePids(holders: LockHolder[]): number[] {
  const pids = new Set<number>();
  for (const h of holders) {
    if (h.appType === "service" || h.pid <= 4) continue;
    pids.add(h.pid);
  }
  return [...pids].sort((a, b) => a - b);
}

/** Pure: whether a release attempt still has holders we can act on. */
export function hasActionableLocks(holders: LockHolder[]): boolean {
  return closeablePids(holders).length > 0;
}

// ---------------------------------------------------------------------------
// Delete-failure dialog (Windows Explorer style: confirm + retry + unlock)
// ---------------------------------------------------------------------------

export type DeleteFailureRequest = {
  name: string;
  reason: string;
  holders: LockHolder[];
  canUnlock: boolean;
};

export const deleteFailureOpen = ref(false);
export const deleteFailureRequest = ref<DeleteFailureRequest | null>(null);

let deleteFailureResolve: ((choice: DeleteFailureChoice) => void) | null = null;

export function openDeleteFailureDialog(
  request: DeleteFailureRequest,
): Promise<DeleteFailureChoice> {
  if (deleteFailureResolve) {
    const prev = deleteFailureResolve;
    deleteFailureResolve = null;
    prev("cancel");
  }
  deleteFailureRequest.value = request;
  deleteFailureOpen.value = true;
  return new Promise((resolve) => {
    deleteFailureResolve = resolve;
  });
}

export function resolveDeleteFailure(choice: DeleteFailureChoice): void {
  if (!deleteFailureOpen.value) return;
  const resolve = deleteFailureResolve;
  deleteFailureResolve = null;
  deleteFailureOpen.value = false;
  deleteFailureRequest.value = null;
  resolve?.(choice);
}

// ---------------------------------------------------------------------------
// Occupancy-info dialog (shows locking programs + asks confirm to close)
// ---------------------------------------------------------------------------

export type UnlockDialogStep = "graceful" | "force";
export type UnlockDialogChoice = "cancel" | "graceful" | "force" | "unlockHandles";
export type UnlockDialogRequest = {
  name: string;
  holders: LockHolder[];
  step: UnlockDialogStep;
};

export const unlockDialogOpen = ref(false);
export const unlockDialogRequest = ref<UnlockDialogRequest | null>(null);

let unlockDialogResolve: ((choice: UnlockDialogChoice) => void) | null = null;

export function openUnlockDialog(
  request: UnlockDialogRequest,
): Promise<UnlockDialogChoice> {
  if (unlockDialogResolve) {
    const prev = unlockDialogResolve;
    unlockDialogResolve = null;
    prev("cancel");
  }
  unlockDialogRequest.value = request;
  unlockDialogOpen.value = true;
  return new Promise((resolve) => {
    unlockDialogResolve = resolve;
  });
}

export function resolveUnlockDialog(choice: UnlockDialogChoice): void {
  if (!unlockDialogOpen.value) return;
  const resolve = unlockDialogResolve;
  unlockDialogResolve = null;
  unlockDialogOpen.value = false;
  unlockDialogRequest.value = null;
  resolve?.(choice);
}

export type RunUnlockResult = {
  released: boolean;
  cancelled: boolean;
  holders: LockHolder[];
};

type Translate = (key: string, named?: Record<string, unknown>) => string;

/** 强制解除（不关闭程序）：远程关闭占用句柄后报告结果。 */
async function finishForceUnlock(
  paths: string[],
  t: Translate,
): Promise<RunUnlockResult> {
  const result = await forceUnlock(paths);
  if (result.ok && !result.remaining.length) {
    showToast(t("dialog.unlockSuccess"), "success");
    return { released: true, cancelled: false, holders: [] };
  }
  if (result.error) {
    showToast(t("dialog.unlockFailed", { error: result.error }), "error");
  } else {
    showToast(t("dialog.unlockStillLocked"), "error");
  }
  return { released: false, cancelled: false, holders: result.remaining };
}

/** Full occupancy-release flow: detect → show holders → confirm → graceful close
 *  (or force-release handles without closing) → (if still locked) confirm force
 *  close → result. */
export async function runUnlockFlow(
  paths: string[],
  label: string,
  t: Translate,
): Promise<RunUnlockResult> {
  const probe = await findLockers(paths);
  if (!probe.ok) {
    showToast(t("dialog.unlockFailed", { error: probe.error ?? "" }), "error");
    return { released: false, cancelled: false, holders: [] };
  }
  if (!probe.holders.length) {
    showToast(t("dialog.unlockNoLockers"), "info");
    return { released: true, cancelled: false, holders: [] };
  }
  // 服务占用也弹框展示（确认按钮禁用），让用户知道是哪个服务占着。
  const graceful = await openUnlockDialog({
    name: label,
    holders: probe.holders,
    step: "graceful",
  });
  if (graceful === "cancel") {
    return { released: false, cancelled: true, holders: probe.holders };
  }
  if (graceful === "unlockHandles") {
    return finishForceUnlock(paths, t);
  }

  const pids = closeablePids(probe.holders);
  if (!pids.length) {
    // 只有系统服务占用：无法在此关闭，用户看清明细后只能取消。
    return { released: false, cancelled: true, holders: probe.holders };
  }
  let release = await releaseLocks(paths, pids, false);
  if (!release.ok && release.error) {
    showToast(t("dialog.unlockFailed", { error: release.error }), "error");
  }
  if (release.ok && !release.remaining.length) {
    showToast(t("dialog.unlockSuccess"), "success");
    return { released: true, cancelled: false, holders: [] };
  }

  const remaining = release.remaining.length
    ? release.remaining
    : (await findLockers(paths)).holders;
  if (!hasActionableLocks(remaining)) {
    showToast(t("dialog.unlockStillLocked"), "error");
    return { released: false, cancelled: false, holders: remaining };
  }

  const force = await openUnlockDialog({
    name: label,
    holders: remaining,
    step: "force",
  });
  if (force === "cancel") {
    return { released: false, cancelled: true, holders: remaining };
  }
  if (force === "unlockHandles") {
    return finishForceUnlock(paths, t);
  }

  release = await releaseLocks(paths, closeablePids(remaining), true);
  if (release.ok && !release.remaining.length) {
    showToast(t("dialog.unlockSuccess"), "success");
    return { released: true, cancelled: false, holders: [] };
  }
  showToast(t("dialog.unlockStillLocked"), "error");
  return { released: false, cancelled: false, holders: release.remaining };
}

export type DeleteWithRetryResult = FileOpsResult & {
  /** true when the failure dialog / unlock flow already reported the outcome
   *  to the user, so callers should not show a duplicate error toast. */
  failureDismissed?: boolean;
};

/** Delete with a Windows-style failure dialog: confirm + Retry / Cancel /
 *  (when the failure is a lock) Release locks → auto-retry. */
export async function deleteWithRetry(
  paths: string[],
  permanent: boolean,
  label: string,
  t: Translate,
): Promise<DeleteWithRetryResult> {
  const done: string[] = [];
  let remaining = [...paths];
  let failure: FileOpsResult | null = null;
  let request: DeleteFailureRequest | null = null;
  for (;;) {
    if (!request) {
      const result = await deleteEntries(remaining, permanent);
      if (result.ok) {
        return { ...result, paths: [...done, ...result.paths] };
      }
      failure = result;
      done.push(...result.paths);
      // 重试只针对尚未删除的条目，避免已删路径触发 path_missing。
      const succeeded = new Set(result.paths);
      remaining = remaining.filter((p) => !succeeded.has(p));
      if (!remaining.length) {
        return { ...result, ok: true, paths: done };
      }
      // 检测失败原因：只有真正检测到占用，才在失败弹框提供「解除占用」按钮。
      const probe = await findLockers(remaining);
      const holders = probe.ok ? probe.holders : [];
      request = {
        name: label,
        reason: localizeFileOpError(result, t, "contextMenu.opFailed"),
        holders,
        canUnlock: hasActionableLocks(holders),
      };
    }
    const choice = await openDeleteFailureDialog(request);
    if (choice === "cancel") {
      return { ...(failure as FileOpsResult), paths: done, failureDismissed: true };
    }
    if (choice === "unlock") {
      const unlocked = await runUnlockFlow(remaining, label, t);
      if (unlocked.released) {
        request = null; // 解除占用成功后自动重试删除。
        continue;
      }
      if (unlocked.cancelled) {
        continue; // 取消解除占用 → 回到失败弹框。
      }
      return { ...(failure as FileOpsResult), paths: done, failureDismissed: true };
    }
    request = null; // retry → 重新尝试删除。
  }
}
