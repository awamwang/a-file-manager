// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  DISPLAY_NAME_LIMITS,
  checkDisplayName,
  invalidNameMessage,
  normalizeDisplayName,
} from "../src/state/displayName.ts";

// Trim is canonical; Unicode display names survive unchanged.
assert.deepEqual(checkDisplayName("  Project α  "), { ok: true, value: "Project α" });
assert.equal(normalizeDisplayName("  Work Group  "), "Work Group");
assert.equal(normalizeDisplayName("Café ☕"), "Café ☕");

// Empty / whitespace-only names are rejected before any IPC call.
assert.deepEqual(checkDisplayName(""), { ok: false, problem: "empty" });
assert.deepEqual(checkDisplayName(" \t "), { ok: false, problem: "empty" });
assert.equal(normalizeDisplayName("   "), null);

// Control characters (including line breaks) are rejected for inline names.
assert.deepEqual(checkDisplayName("a\nb"), { ok: false, problem: "control" });
assert.deepEqual(checkDisplayName("a\u0000b"), { ok: false, problem: "control" });
assert.equal(normalizeDisplayName("line\rbreak"), null);

// Length caps count Unicode code points (not UTF-16 units) and are per-domain.
assert.equal(DISPLAY_NAME_LIMITS.workGroup, 40);
assert.equal(DISPLAY_NAME_LIMITS.project, 60);
assert.equal(DISPLAY_NAME_LIMITS.provider, 40);
assert.equal(DISPLAY_NAME_LIMITS.mcpCatalog, 60);
const atLimit = "项".repeat(DISPLAY_NAME_LIMITS.workGroup);
const overLimit = "项".repeat(DISPLAY_NAME_LIMITS.workGroup + 1);
assert.equal(normalizeDisplayName(atLimit, DISPLAY_NAME_LIMITS.workGroup), atLimit);
assert.equal(normalizeDisplayName(overLimit, DISPLAY_NAME_LIMITS.workGroup), null);
assert.deepEqual(checkDisplayName(overLimit, DISPLAY_NAME_LIMITS.workGroup), {
  ok: false,
  problem: "too-long",
});
assert.equal(checkDisplayName(atLimit, DISPLAY_NAME_LIMITS.project).ok, true);

// Only actionable problems raise a toast; an empty draft is a silent cancel.
assert.equal(invalidNameMessage("", 40), null);
assert.deepEqual(invalidNameMessage(overLimit, 40), {
  key: "common.nameTooLong",
  values: { max: 40 },
});
assert.deepEqual(invalidNameMessage("a\nb", 40), { key: "common.nameInvalidChars" });

console.log("inline display-name pure checks OK.");
