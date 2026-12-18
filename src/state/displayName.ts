// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Shared normalization for user-authored display names (Work Group, Project,
 * AI Provider, MCP catalog entry). Kept pure and headless so every rename path
 * commits the same value; the Rust side enforces the same rules as the
 * authoritative layer (see src-tauri/src/name_rules.rs).
 */

export type DisplayNameProblem = "empty" | "control";

export type DisplayNameCheck =
  | { ok: true; value: string }
  | { ok: false; problem: DisplayNameProblem };

/** C0 controls + DEL. A display name is single-line: reject line breaks too. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function checkDisplayName(raw: string): DisplayNameCheck {
  const value = raw.trim();
  if (!value) return { ok: false, problem: "empty" };
  if (CONTROL_CHARS.test(value)) return { ok: false, problem: "control" };
  return { ok: true, value };
}

/** Returns the canonical value, or null when the input is not a valid name. */
export function normalizeDisplayName(raw: string): string | null {
  const check = checkDisplayName(raw);
  return check.ok ? check.value : null;
}
