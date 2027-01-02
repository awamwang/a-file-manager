// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Prefix Merge pure logic (ADR 0046) — headless-testable.
 *
 * A "common prefix" is the part of an entry name before the FIRST delimiter
 * (`_`, `-`, space, `.`). Same-prefix entries (case-sensitive, >= 2) form one
 * group whose prefix is the folder's full name. Moving an entry into the group
 * folder may strip the prefix + its delimiter from the name.
 */

export type PrefixEntry = {
  path: string;
  name: string;
  kind: "dir" | "file" | string;
};

/** Delimiter set; the first occurrence in the name ends the prefix. */
export const PREFIX_DELIMITERS = ["_", "-", " ", "."] as const;

export type PrefixSplit = { prefix: string; delimiter: string };

/** First-delimiter prefix; `null` when the name has no usable prefix. */
export function firstDelimiterPrefix(name: string): PrefixSplit | null {
  let best = -1;
  for (const delimiter of PREFIX_DELIMITERS) {
    const idx = name.indexOf(delimiter);
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  // Index 0 → the name starts with a delimiter → empty prefix is not a prefix.
  if (best <= 0) return null;
  return { prefix: name.slice(0, best), delimiter: name[best] as string };
}

export type PrefixGroup = {
  /** Detected common prefix — also the initial folder name. */
  prefix: string;
  /** Editable target folder name (defaults to the prefix). */
  folderName: string;
  entries: PrefixEntry[];
};

/**
 * Group entries by exact (case-sensitive) common prefix. Only prefixes shared
 * by at least two selected entries become groups; singletons and unprefixed
 * entries are left in place. Groups are ordered by prefix for a stable dialog.
 */
export function detectPrefixGroups(entries: readonly PrefixEntry[]): PrefixGroup[] {
  const groups = new Map<string, PrefixGroup>();
  for (const entry of entries) {
    const split = firstDelimiterPrefix(entry.name);
    if (!split) continue;
    let group = groups.get(split.prefix);
    if (!group) {
      group = { prefix: split.prefix, folderName: split.prefix, entries: [] };
      groups.set(split.prefix, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()]
    .filter((group) => group.entries.length >= 2)
    .sort((left, right) => left.prefix.localeCompare(right.prefix));
}

/**
 * Remove the group prefix plus the delimiter right after it:
 * `项目A_报告.docx` with prefix `项目A` → `报告.docx`. Never returns an empty
 * or dot-only name — those keep the original name instead (e.g. `A_`).
 */
export function stripCommonPrefix(name: string, prefix: string): string {
  if (!prefix || !name.startsWith(prefix)) return name;
  const rest = name.slice(prefix.length);
  if (!rest) return name;
  if (!(PREFIX_DELIMITERS as readonly string[]).includes(rest[0] as string)) return name;
  const stripped = rest.slice(1);
  if (!stripped.trim() || stripped === "." || stripped === "..") return name;
  return stripped;
}

/** Mirrors Rust `Path::file_stem` / `extension` split used by `unique_dest_path`. */
export function splitStemExt(fileName: string): { stem: string; ext: string } {
  const idx = fileName.lastIndexOf(".");
  // Leading-dot names (` .gitignore`) have no extension in Rust's file_stem.
  if (idx <= 0) return { stem: fileName, ext: "" };
  return { stem: fileName.slice(0, idx), ext: fileName.slice(idx) };
}

/**
 * Candidate name for the `attempt`-th "keep both" retry, identical to the
 * backend `unique_dest_path` series: `x - Copy.ext`, `x - Copy (2).ext`, …
 * (attempt 1 = first copy candidate, attempt 2 = `(2)`, …).
 */
export function copyCandidateName(name: string, attempt: number): string {
  const { stem, ext } = splitStemExt(name);
  const n = Math.max(1, Math.trunc(attempt));
  return n === 1 ? `${stem} - Copy${ext}` : `${stem} - Copy (${n})${ext}`;
}

/**
 * Sequential "keep both" name search: returns the first candidate for which
 * `isTaken` is false. `isTaken` is sync so this stays pure — callers pre-collect
 * disk/plan occupancy or drive an async wrapper.
 */
export function firstFreeCopyName(
  name: string,
  isTaken: (candidate: string) => boolean,
): string {
  for (let attempt = 1; attempt <= 10_000; attempt += 1) {
    const candidate = copyCandidateName(name, attempt);
    if (!isTaken(candidate)) return candidate;
  }
  return copyCandidateName(name, 10_000);
}

export type FolderNameProblem = "empty" | "invalid" | "reserved";

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * Validate an edited target folder name before the dialog enables Confirm.
 * Windows follows Win32 rules (illegal chars, reserved device names, trailing
 * dot/space); other platforms only forbid `/`. Mirrors `file_ops::validate_file_name`.
 */
export function validateFolderName(
  name: string,
  options: { windows?: boolean } = {},
): FolderNameProblem | null {
  const windows = options.windows !== false;
  if (!windows) {
    if (!name.trim()) return "empty";
    if (name.includes("/")) return "invalid";
    if (name === "." || name === "..") return "reserved";
    return null;
  }
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  if (/[\\/:*?"<>|]/.test(trimmed)) return "invalid";
  if (WINDOWS_RESERVED.test(trimmed)) return "reserved";
  const normalized = trimmed.replace(/[. ]+$/, "");
  if (!normalized || normalized === "." || normalized === "..") return "reserved";
  return null;
}
