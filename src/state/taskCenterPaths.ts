// SPDX-License-Identifier: GPL-3.0-or-later
/** Pure path decisions for the task-center ledger (headless-testable). */
import { joinFsPath } from "./fsPath.ts";

/**
 * FIL-70 migration: old completed records had no `resultPaths`; rebuild the
 * single expected result as `destDir + firstSourceName`. The separator must
 * come from the path itself — a hardcoded `\` makes every macOS record point
 * at a path that does not exist.
 */
export function legacyResultPath(destDir: string, firstName: string): string {
  return joinFsPath(destDir, firstName);
}
