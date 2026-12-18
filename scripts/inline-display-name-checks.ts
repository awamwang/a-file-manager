// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  checkDisplayName,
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

console.log("inline display-name pure checks OK.");
