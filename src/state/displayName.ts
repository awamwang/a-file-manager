// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Shared normalization for user-authored display names (Work Group, Project,
 * AI Provider, MCP catalog entry). Kept pure and headless so every rename path
 * commits the same value; the Rust side enforces the same rules as the
 * authoritative layer (see src-tauri/src/name_rules.rs).
 */

export type DisplayNameProblem = "empty" | "control" | "too-long";

export type DisplayNameCheck =
  | { ok: true; value: string }
  | { ok: false; problem: DisplayNameProblem };

/** Per-name character caps. Count Unicode code points, not UTF-16 units. */
export const DISPLAY_NAME_LIMITS = {
  workGroup: 40,
  project: 60,
  provider: 40,
  mcpCatalog: 60,
} as const;

/** C0 controls + DEL. A display name is single-line: reject line breaks too. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function checkDisplayName(
  raw: string,
  maxChars: number = Math.max(...Object.values(DISPLAY_NAME_LIMITS)),
): DisplayNameCheck {
  const value = raw.trim();
  if (!value) return { ok: false, problem: "empty" };
  if (CONTROL_CHARS.test(value)) return { ok: false, problem: "control" };
  if (Array.from(value).length > maxChars) return { ok: false, problem: "too-long" };
  return { ok: true, value };
}

/** Returns the canonical value, or null when the input is not a valid name. */
export function normalizeDisplayName(raw: string, maxChars?: number): string | null {
  const check = checkDisplayName(raw, maxChars);
  return check.ok ? check.value : null;
}

/**
 * i18n key + interpolation for an invalid name. Empty input is a silent cancel
 * (the user just backed out); control chars and over-length names get a toast.
 */
export function invalidNameMessage(
  raw: string,
  maxChars: number,
): { key: string; values?: Record<string, number> } | null {
  const check = checkDisplayName(raw, maxChars);
  if (check.ok || check.problem === "empty") return null;
  if (check.problem === "too-long") {
    return { key: "common.nameTooLong", values: { max: maxChars } };
  }
  return { key: "common.nameInvalidChars" };
}
