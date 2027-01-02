// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Folder Flatten pure helpers (ADR 0046) — headless-testable.
 *
 * Flatten lifts files from nested subfolders of a source folder into the
 * folder's root (in place). Root-level files never move nor rename; the
 * optional "prefix with parent folder" rename turns `a\b\file.txt` into
 * `b_file.txt` (`<direct parent>_<name>`).
 */

import { isPosixAbsolute, toNativeFsPath } from "../fsPath.ts";
import { copyCandidateName } from "./prefixMerge.ts";

/** Hard ceiling for the flatten depth limit (mirrors `MAX_DRILL_DEPTH`). */
export const MAX_FLATTEN_DEPTH = 5;

/** 0 = unlimited; anything finite above 0 is clamped to 1..=MAX_FLATTEN_DEPTH. */
export function clampFlattenDepth(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_FLATTEN_DEPTH, Math.trunc(value));
}

/** Flatten "拼原路径": `<direct parent folder>_<original name>`. */
export function parentPrefixedName(parentName: string, name: string): string {
  if (!parentName) return name;
  return `${parentName}_${name}`;
}

/**
 * Flatten conflict "keep both" (保留两者): first try the parent-prefixed name
 * (`父目录_原名`), then the shared `x - Copy.ext` / `x - Copy (2).ext` series.
 */
export function flattenKeepCandidates(parentName: string, name: string): string[] {
  const prefixed = parentPrefixedName(parentName, name);
  const out = prefixed !== name ? [prefixed] : [];
  for (let attempt = 1; attempt <= 10_000; attempt += 1) {
    const candidate = copyCandidateName(prefixed, attempt);
    out.push(candidate);
  }
  return out;
}

/** True only for classic local filesystem paths (drive / UNC / POSIX absolute). */
export function isLocalOsPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  const native = toNativeFsPath(trimmed);
  if (/^[a-zA-Z]:[\\/]/.test(native)) return true;
  if (/^\\\\[^\\]+\\[^\\]+/.test(native)) return true;
  return isPosixAbsolute(native);
}

/** Wire shape returned by `file_ops_flatten_scan` (serde camelCase). */
export type FlattenScanItem = {
  folder: string;
  source: string;
  name: string;
  parentName: string;
  depth: number;
};

export type FlattenFolderStat = {
  folder: string;
  fileCount: number;
  dirCount: number;
};

export type FlattenScan = {
  folders: FlattenFolderStat[];
  items: FlattenScanItem[];
  removableDirs: string[];
};

/** Wire shape of `file_ops_flatten_apply`'s `ops` argument. */
export type FlattenOp = { source: string; dest: string; replace: boolean };

/** Totals shown in the Flatten confirm dialog preview. */
export function flattenScanTotals(scan: FlattenScan | null | undefined): {
  files: number;
  dirs: number;
} {
  if (!scan) return { files: 0, dirs: 0 };
  return {
    files: scan.items.length,
    dirs: scan.removableDirs.length,
  };
}
