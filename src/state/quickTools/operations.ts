// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Quick Tools orchestration (ADR 0046): selection → scan / prefix detection →
 * dialog → conflict dialogs → kernel command → single undo record → refresh.
 *
 * Shared by the toolbar panel, the context-menu submenu and the Command Panel.
 */

import { invoke } from "@tauri-apps/api/core";
import { showToast, toastError } from "../toast.ts";
import { i18n } from "../../i18n/index.ts";
import { afterFileMutation } from "../fileMutation.ts";
import { recordArrangeUndo } from "../fileUndo/index.ts";
import type { TransferChange } from "../fileUndo/stack.ts";
import type { FileOpsResult } from "../fileClipboard.ts";
import { normalizePathKey } from "../pathKey.ts";
import { joinFsPath } from "../fsPath.ts";
import { listing, secondaryListing, type NavigatorEntry } from "../navigatorBrowse.ts";
import { activePane, activePath, dualPaneEnabled } from "../dualPane/index.ts";
import { primaryDrill } from "../navigatorDrill.ts";
import { selectedPaths } from "../navigatorSelection.ts";
import { resetNameConflictBatch, resolveNameConflictChoice } from "../nameConflict.ts";
import { dedupeDescendantSources } from "../transferDedup.ts";
import {
  clampFlattenDepth,
  flattenKeepCandidates,
  flattenScanTotals,
  isLocalOsPath,
  parentPrefixedName,
  type FlattenOp,
  type FlattenScan,
  type FlattenScanItem,
} from "./flatten.ts";
import { copyCandidateName, detectPrefixGroups, type PrefixEntry } from "./prefixMerge.ts";
import {
  mergeEntryFinalName,
  openFlattenDialog,
  openMergeDialog,
  setFlattenDialogRescanning,
  setFlattenDialogScan,
  type MergeDialogGroup,
} from "./dialogs.ts";
import { ensureQuickToolPrefsLoaded, flattenDepthLimit, flattenPrefixParent, mergeStripPrefix, persistQuickToolPrefs } from "./prefs.ts";

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? i18n.global.t(key, params) : i18n.global.t(key);

type NameConflictInfo = { exists: boolean; typeMismatch: boolean };

type FlattenApplyResult = {
  ok: boolean;
  paths: string[];
  changes: TransferChange[];
  removedDirs: string[];
  error: string | null;
};

// ------------------------------------------------------------ selection ----

/** Entries currently visible in the active pane (incl. drill-through rows). */
export function activePaneEntries(): NavigatorEntry[] {
  const secondary = dualPaneEnabled.value && activePane.value === "secondary";
  if (secondary) return secondaryListing.value?.entries ?? [];
  if (primaryDrill.enabled.value) return primaryDrill.entries.value;
  return listing.value?.entries ?? [];
}

/** Selected entries in the active pane, in listing order. */
export function selectedNavigatorEntries(): NavigatorEntry[] {
  const selected = new Set(selectedPaths.value);
  if (!selected.size) return [];
  return activePaneEntries().filter((entry) => selected.has(entry.path));
}

function flattenFoldersForSelection(): string[] {
  const folders = selectedNavigatorEntries()
    .filter((entry) => entry.kind === "dir" && !entry.isLink && isLocalOsPath(entry.path))
    .map((entry) => entry.path);
  return dedupeDescendantSources(folders);
}

/** 拆解 enabled when the selection contains at least one local folder. */
export function canRunFlatten(): boolean {
  return flattenFoldersForSelection().length > 0;
}

/** 合并 enabled when at least two local entries are selected. */
export function canRunMerge(): boolean {
  const entries = selectedNavigatorEntries();
  return entries.length >= 2 && entries.every((entry) => isLocalOsPath(entry.path));
}

export function canRunMergeInDir(targetDir: string): boolean {
  return canRunMerge() && isLocalOsPath(targetDir);
}

// -------------------------------------------------------------- helpers ----

async function nameConflictInfo(
  destDir: string,
  name: string,
  source: string,
): Promise<NameConflictInfo> {
  try {
    return await invoke<NameConflictInfo>("file_ops_name_conflict_info", {
      destDir,
      name,
      source,
    });
  } catch {
    return { exists: false, typeMismatch: false };
  }
}

function nameKey(folder: string, name: string): string {
  return normalizePathKey(joinFsPath(folder, name));
}

// ------------------------------------------------------------ flatten ------

let flattenInFlight = false;

async function scanFolders(folders: string[], depthLimit: number): Promise<FlattenScan> {
  return invoke<FlattenScan>("file_ops_flatten_scan", {
    folders,
    depthLimit: depthLimit > 0 ? depthLimit : null,
  });
}

/** Re-run the preview scan when the dialog's depth limit changes. */
export async function rescanFlattenDialog(folders: string[], depthLimit: number): Promise<void> {
  setFlattenDialogRescanning(true);
  try {
    const scan = await scanFolders(folders, depthLimit);
    setFlattenDialogScan(scan);
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
  } finally {
    setFlattenDialogRescanning(false);
  }
}

/** Full Flatten flow: scan → confirm dialog → conflict planning → apply. */
export async function runFlattenDialog(): Promise<void> {
  if (flattenInFlight) return;
  const folders = flattenFoldersForSelection();
  if (!folders.length) {
    showToast(t("quickTools.flatten.noFolders"), "info");
    return;
  }
  await ensureQuickToolPrefsLoaded();
  const depthLimit = clampFlattenDepth(flattenDepthLimit.value);
  let scan: FlattenScan;
  try {
    scan = await scanFolders(folders, depthLimit);
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
    return;
  }
  flattenInFlight = true;
  try {
    const choice = await openFlattenDialog({
      scan,
      prefixParent: flattenPrefixParent.value,
      depthLimit,
      rescanning: false,
    });
    if (!choice.confirmed) return;
    await persistQuickToolPrefs({
      flattenPrefixParent: choice.prefixParent,
      flattenDepthLimit: choice.depthLimit,
    });
    await executeFlatten(folders, choice.depthLimit, choice.prefixParent);
  } finally {
    flattenInFlight = false;
  }
}

async function executeFlatten(
  folders: string[],
  depthLimit: number,
  prefixParent: boolean,
): Promise<void> {
  let scan: FlattenScan;
  try {
    // Re-scan with the confirmed depth so the executed plan matches the preview.
    scan = await scanFolders(folders, depthLimit);
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
    return;
  }
  if (!scan.items.length) {
    showToast(t("quickTools.flatten.nothing"), "info");
    return;
  }
  resetNameConflictBatch();
  const ops: FlattenOp[] = [];
  // Names this batch will have created in each folder root (conflict planning
  // between items of the same batch, e.g. a\x.txt and b\x.txt → root\x.txt).
  const planned = new Set<string>();

  const isTaken = async (item: FlattenScanItem, candidate: string): Promise<boolean> => {
    if (planned.has(nameKey(item.folder, candidate))) return true;
    const info = await nameConflictInfo(item.folder, candidate, item.source);
    return info.exists;
  };

  for (const item of scan.items) {
    const desired = prefixParent ? parentPrefixedName(item.parentName, item.name) : item.name;
    const info = await nameConflictInfo(item.folder, desired, item.source);
    const plannedClash = planned.has(nameKey(item.folder, desired));
    if (!info.exists && !plannedClash) {
      ops.push({ source: item.source, dest: joinFsPath(item.folder, desired), replace: false });
      planned.add(nameKey(item.folder, desired));
      continue;
    }
    const choice = await resolveNameConflictChoice(desired, info.exists && info.typeMismatch);
    if (choice === "cancel") {
      showToast(t("quickTools.flatten.cancelled"), "info");
      return;
    }
    if (choice === "skip") continue;
    if (choice === "replace") {
      ops.push({ source: item.source, dest: joinFsPath(item.folder, desired), replace: true });
      planned.add(nameKey(item.folder, desired));
      continue;
    }
    // 保留两者 (keep both) for Flatten = 父目录_原名 first, then the x - Copy series.
    let finalName: string | null = null;
    for (const candidate of flattenKeepCandidates(item.parentName, item.name)) {
      if (!(await isTaken(item, candidate))) {
        finalName = candidate;
        break;
      }
    }
    if (finalName === null) {
      showToast(t("quickTools.flatten.noFreeName", { name: item.name }), "error");
      return;
    }
    ops.push({ source: item.source, dest: joinFsPath(item.folder, finalName), replace: false });
    planned.add(nameKey(item.folder, finalName));
  }

  if (!ops.length) {
    showToast(t("quickTools.flatten.nothing"), "info");
    return;
  }

  let result: FlattenApplyResult;
  try {
    result = await invoke<FlattenApplyResult>("file_ops_flatten_apply", {
      ops,
      removableDirs: scan.removableDirs,
    });
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
    return;
  }
  // Record the whole batch as ONE undo step even when it failed midway
  // (already-committed moves are still restorable from the record).
  recordArrangeUndo(result.changes ?? [], [], result.removedDirs ?? []);
  await afterFileMutation({
    invalidateEntryPaths: scan.items.map((item) => item.source),
    invalidateDirs: folders,
  });
  if (result.ok) {
    showToast(
      t("quickTools.flatten.done", {
        moved: result.changes.length,
        dirs: result.removedDirs.length,
      }),
      "success",
    );
  } else {
    toastError(result.error ?? t("quickTools.opFailed"));
  }
}

/** Totals helper re-exported for the dialog host. */
export { flattenScanTotals };

// -------------------------------------------------------------- merge ------

let mergeInFlight = false;

type MergeExecutionGroup = { prefix: string; folderName: string; entries: PrefixEntry[] };

/** Full Prefix-Merge flow: detect groups → editable preview → move into folders. */
export async function runMergeDialog(): Promise<void> {
  if (mergeInFlight) return;
  const selected = selectedNavigatorEntries();
  if (selected.length < 2) {
    showToast(t("quickTools.merge.needSelection"), "info");
    return;
  }
  if (!selected.every((entry) => isLocalOsPath(entry.path))) {
    showToast(t("quickTools.merge.localOnly"), "info");
    return;
  }
  const targetDir = activePath.value;
  if (!targetDir || !isLocalOsPath(targetDir)) {
    showToast(t("quickTools.merge.localOnly"), "info");
    return;
  }
  // A selected folder already covers its selected descendants — moving both
  // would fail on the descendant once the folder moved away.
  const dedupedPaths = new Set(dedupeDescendantSources(selected.map((entry) => entry.path)));
  const entries: PrefixEntry[] = selected
    .filter((entry) => dedupedPaths.has(entry.path))
    .map((entry) => ({ path: entry.path, name: entry.name, kind: entry.kind }));

  await ensureQuickToolPrefsLoaded();
  const existingKinds: Record<string, "dir" | "file"> = {};
  for (const entry of activePaneEntries()) {
    existingKinds[entry.name.toLowerCase()] = entry.kind === "dir" ? "dir" : "file";
  }
  const groups: MergeDialogGroup[] = detectPrefixGroups(entries).map((group) => ({
    ...group,
    cancelled: false,
    existing: existingKinds[group.folderName.toLowerCase()] === "dir",
  }));

  mergeInFlight = true;
  try {
    const choice = await openMergeDialog({
      targetDir,
      stripPrefix: mergeStripPrefix.value,
      groups,
      existingKinds,
    });
    if (!choice.confirmed) return;
    await persistQuickToolPrefs({ mergeStripPrefix: choice.stripPrefix });
    await executeMerge(targetDir, choice.groups, choice.stripPrefix);
  } finally {
    mergeInFlight = false;
  }
}

async function executeMerge(
  targetDir: string,
  groups: MergeExecutionGroup[],
  stripPrefix: boolean,
): Promise<void> {
  resetNameConflictBatch();
  const createdDirs: string[] = [];
  const touchedDirs = new Set<string>([targetDir]);
  const ops: FlattenOp[] = [];
  // Names this batch will have created inside each group folder
  // (case-insensitive, mirroring Windows collisions + batch-internal clashes).
  const planned = new Set<string>();
  let plannedMoved = 0;
  let firstError: string | null = null;
  let cancelled = false;
  let aborted = false;

  for (const group of groups) {
    if (aborted) break;
    const folderName = group.folderName.trim();
    const folderPath = joinFsPath(targetDir, folderName);
    // Existing target with the same name: merge into it when it is a folder,
    // refuse when it is a file.
    const probe = group.entries[0];
    if (!probe) continue;
    const folderInfo = await nameConflictInfo(targetDir, folderName, probe.path);
    if (folderInfo.exists) {
      const sourceIsDir = probe.kind === "dir";
      const existingIsDir = folderInfo.typeMismatch ? !sourceIsDir : sourceIsDir;
      if (!existingIsDir) {
        firstError = t("quickTools.merge.folderNameFileConflict", { name: folderName });
        break;
      }
    } else {
      const created = await invoke<FileOpsResult>("file_ops_create_dir", {
        parent: targetDir,
        name: folderName,
      }).catch((error): FileOpsResult => ({ ok: false, paths: [], error: String(error) }));
      if (!created.ok) {
        firstError = created.error ?? t("quickTools.opFailed");
        break;
      }
      createdDirs.push(folderPath);
    }
    touchedDirs.add(folderPath);

    for (const entry of group.entries) {
      const finalName = mergeEntryFinalName(entry, group.prefix, stripPrefix);
      const info = await nameConflictInfo(folderPath, finalName, entry.path);
      const plannedClash = planned.has(nameKey(folderPath, finalName));
      let destName = finalName;
      let replace = false;
      if (info.exists || plannedClash) {
        const answer = await resolveNameConflictChoice(finalName, info.exists && info.typeMismatch);
        if (answer === "cancel") {
          cancelled = true;
          aborted = true;
          break;
        }
        if (answer === "skip") continue;
        if (answer === "replace") {
          replace = true;
        } else {
          // 保留两者 → shared x - Copy.ext / x - Copy (2).ext series.
          let free: string | null = null;
          for (let attempt = 1; attempt <= 10_000; attempt += 1) {
            const candidate = copyCandidateName(finalName, attempt);
            if (planned.has(nameKey(folderPath, candidate))) continue;
            if (!(await nameConflictInfo(folderPath, candidate, entry.path)).exists) {
              free = candidate;
              break;
            }
          }
          if (free === null) {
            firstError = t("quickTools.flatten.noFreeName", { name: finalName });
            aborted = true;
            break;
          }
          destName = free;
        }
      }
      // `file_ops_move` cannot rename while moving; the arrange kernel's apply
      // command moves source → dest (directory + final name) and reports the receipt.
      ops.push({
        source: entry.path,
        dest: joinFsPath(folderPath, destName),
        replace,
      });
      planned.add(nameKey(folderPath, destName));
      plannedMoved += 1;
    }
  }

  let changes: TransferChange[] = [];
  let applyError: string | null = null;
  if (ops.length) {
    try {
      const applied = await invoke<FlattenApplyResult>("file_ops_flatten_apply", {
        ops,
        removableDirs: [],
      });
      changes = applied.changes ?? [];
      if (!applied.ok) applyError = applied.error ?? t("quickTools.opFailed");
    } catch (error) {
      applyError = error instanceof Error ? error.message : String(error);
    }
  }

  if (changes.length || createdDirs.length) {
    recordArrangeUndo(changes, createdDirs, []);
  }
  await afterFileMutation({
    invalidateEntryPaths: [
      ...changes.flatMap((change) => [change.from, change.to]),
      ...groups.flatMap((group) => group.entries.map((entry) => entry.path)),
    ],
    invalidateDirs: [...touchedDirs],
  });

  if (cancelled) {
    showToast(t("quickTools.merge.cancelled", { moved: changes.length }), "info");
    return;
  }
  if (firstError || applyError) {
    toastError(firstError ?? applyError ?? t("quickTools.opFailed"));
    return;
  }
  showToast(
    t("quickTools.merge.done", { moved: changes.length || plannedMoved, groups: groups.length }),
    "success",
  );
}
