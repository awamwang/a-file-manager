// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Promise-based dialog state for the Quick Tools (ADR 0046):
 * - Flatten confirm dialog (`FlattenDialogHost.vue`) — Counts preview + 拼原路径 + 深度上限.
 * - Merge preview dialog (`MergeDialogHost.vue`) — editable folder names, per-group
 *   cancel, 剥离前缀, existing-folder merge hints, empty state.
 * Pure helpers stay headless-testable; the hosts only render and call setters.
 */

import { ref } from "vue";
import type { FlattenScan } from "./flatten.ts";
import { clampFlattenDepth } from "./flatten.ts";
import {
  stripCommonPrefix,
  validateFolderName,
  type PrefixEntry,
  type FolderNameProblem,
} from "./prefixMerge.ts";

// ---------------------------------------------------------------- Flatten ----

export type FlattenDialogRequest = {
  scan: FlattenScan;
  prefixParent: boolean;
  /** 0 = unlimited, 1..=5 */
  depthLimit: number;
  rescanning: boolean;
};

export type FlattenDialogResult =
  | { confirmed: false }
  | { confirmed: true; prefixParent: boolean; depthLimit: number };

export const flattenDialogOpen = ref(false);
export const flattenDialogRequest = ref<FlattenDialogRequest | null>(null);

let flattenResolve: ((result: FlattenDialogResult) => void) | null = null;

function settleFlatten(result: FlattenDialogResult): void {
  const resolve = flattenResolve;
  flattenResolve = null;
  flattenDialogOpen.value = false;
  flattenDialogRequest.value = null;
  resolve?.(result);
}

export function openFlattenDialog(request: FlattenDialogRequest): Promise<FlattenDialogResult> {
  if (flattenResolve) settleFlatten({ confirmed: false });
  flattenDialogRequest.value = { ...request };
  flattenDialogOpen.value = true;
  return new Promise<FlattenDialogResult>((resolve) => {
    flattenResolve = resolve;
  });
}

export function setFlattenDialogPrefixParent(value: boolean): void {
  const request = flattenDialogRequest.value;
  if (!request) return;
  request.prefixParent = value;
}

export function setFlattenDialogDepthLimit(value: number): void {
  const request = flattenDialogRequest.value;
  if (!request) return;
  request.depthLimit = clampFlattenDepth(value);
}

export function setFlattenDialogScan(scan: FlattenScan): void {
  const request = flattenDialogRequest.value;
  if (!request) return;
  request.scan = scan;
}

export function setFlattenDialogRescanning(rescanning: boolean): void {
  const request = flattenDialogRequest.value;
  if (!request) return;
  request.rescanning = rescanning;
}

export function flattenDialogCanConfirm(): boolean {
  const request = flattenDialogRequest.value;
  return Boolean(request && !request.rescanning && request.scan.items.length > 0);
}

export function resolveFlattenDialog(confirmed: boolean): void {
  const request = flattenDialogRequest.value;
  if (!request || !flattenDialogOpen.value) return;
  if (confirmed && !flattenDialogCanConfirm()) return;
  settleFlatten(
    confirmed
      ? { confirmed: true, prefixParent: request.prefixParent, depthLimit: request.depthLimit }
      : { confirmed: false },
  );
}

// ------------------------------------------------------------------ Merge ----

export type MergeDialogGroup = {
  prefix: string;
  folderName: string;
  /** Cancelled groups stay in place and are not moved. */
  cancelled: boolean;
  /** A folder with `folderName` already exists in the target → merged into. */
  existing: boolean;
  entries: PrefixEntry[];
};

export type MergeDialogRequest = {
  targetDir: string;
  stripPrefix: boolean;
  groups: MergeDialogGroup[];
  /** Lowercased immediate-child names of the target folder → kind, from the
   *  active listing snapshot; drives the "will merge into existing folder" hint
   *  and the same-name-file validation. */
  existingKinds: Record<string, "dir" | "file">;
};

export type MergeDialogResult =
  | { confirmed: false }
  | {
      confirmed: true;
      stripPrefix: boolean;
      groups: Array<{ prefix: string; folderName: string; entries: PrefixEntry[] }>;
    };

export const mergeDialogOpen = ref(false);
export const mergeDialogRequest = ref<MergeDialogRequest | null>(null);

let mergeResolve: ((result: MergeDialogResult) => void) | null = null;

function settleMerge(result: MergeDialogResult): void {
  const resolve = mergeResolve;
  mergeResolve = null;
  mergeDialogOpen.value = false;
  mergeDialogRequest.value = null;
  resolve?.(result);
}

export function openMergeDialog(request: MergeDialogRequest): Promise<MergeDialogResult> {
  if (mergeResolve) settleMerge({ confirmed: false });
  mergeDialogRequest.value = {
    targetDir: request.targetDir,
    stripPrefix: request.stripPrefix,
    existingKinds: { ...request.existingKinds },
    groups: request.groups.map((group) => ({ ...group, entries: [...group.entries] })),
  };
  mergeDialogOpen.value = true;
  return new Promise<MergeDialogResult>((resolve) => {
    mergeResolve = resolve;
  });
}

function targetKey(name: string): string {
  return name.trim().toLowerCase();
}

export function setMergeDialogGroupName(index: number, name: string): void {
  const request = mergeDialogRequest.value;
  const group = request?.groups[index];
  if (!request || !group) return;
  group.folderName = name;
  group.existing = request.existingKinds[targetKey(name)] === "dir";
}

export function setMergeDialogGroupCancelled(index: number, cancelled: boolean): void {
  const group = mergeDialogRequest.value?.groups[index];
  if (!group) return;
  group.cancelled = cancelled;
}

export function setMergeDialogStripPrefix(value: boolean): void {
  const request = mergeDialogRequest.value;
  if (!request) return;
  request.stripPrefix = value;
}

/** Per-group validation problem for the editable folder name (null = OK). */
export function mergeDialogGroupProblem(
  request: MergeDialogRequest,
  index: number,
  options: { windows?: boolean } = {},
): FolderNameProblem | "duplicate" | "fileConflict" | null {
  const group = request.groups[index];
  if (!group) return null;
  const nameProblem = validateFolderName(group.folderName, options);
  if (nameProblem) return nameProblem;
  const key = targetKey(group.folderName);
  if (request.existingKinds[key] === "file") return "fileConflict";
  const duplicate = request.groups.some(
    (other, otherIndex) =>
      otherIndex !== index &&
      !other.cancelled &&
      targetKey(other.folderName) === key,
  );
  if (duplicate) return "duplicate";
  return null;
}

/** True when at least one non-cancelled group is valid and the dialog may confirm. */
export function mergeDialogCanConfirm(options: { windows?: boolean } = {}): boolean {
  const request = mergeDialogRequest.value;
  if (!request) return false;
  const active = request.groups
    .map((_group, index) => index)
    .filter((index) => !request.groups[index]!.cancelled);
  if (!active.length) return false;
  return active.every((index) => mergeDialogGroupProblem(request, index, options) === null);
}

/** Name an entry will have inside its group folder (honours 剥离前缀). */
export function mergeEntryFinalName(
  entry: Pick<PrefixEntry, "name">,
  prefix: string,
  stripPrefix: boolean,
): string {
  return stripPrefix ? stripCommonPrefix(entry.name, prefix) : entry.name;
}

export function resolveMergeDialog(confirmed: boolean, options: { windows?: boolean } = {}): void {
  const request = mergeDialogRequest.value;
  if (!request || !mergeDialogOpen.value) return;
  if (confirmed && !mergeDialogCanConfirm(options)) return;
  settleMerge(
    confirmed
      ? {
          confirmed: true,
          stripPrefix: request.stripPrefix,
          groups: request.groups
            .filter((group) => !group.cancelled)
            .map((group) => {
              const trimmed = group.folderName.trim();
              // Windows strips trailing dots/spaces from folder names; mirror
              // that so the path recorded for undo matches what is created.
              const folderName =
                options.windows === false ? trimmed : trimmed.replace(/[. ]+$/, "");
              return {
                prefix: group.prefix,
                folderName,
                entries: [...group.entries],
              };
            }),
        }
      : { confirmed: false },
  );
}
