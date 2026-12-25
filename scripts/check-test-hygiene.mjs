// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Test-suite hygiene meta-gate (ADR 0025 baseline maintenance).
 *
 * A gate that is defined but never wired protects nothing. This suite has twice accumulated
 * "orphan" gates that sat outside the aggregated `npm test` chain (5 found by H8), and the
 * same drift could hit check-*.mjs scripts without a `test:*` key or behavior units no .mjs
 * spawns. This gate pins the three structural invariants so the suite cannot silently rot:
 *   1. every `test:*` script key is executed by `npm test` — either the legacy
 *      serial `test` chain names it, or `test` is the parallel runner
 *      (`node scripts/run-gates.mjs`), which auto-discovers every non-release-only
 *      `test:*` key (releasing-only gates in `RELEASE_ONLY_TEST_KEYS` — see ADR 0025
 *      no-network rule — are exempt by design);
 *   2. every `scripts/check-*.mjs` is wired through some `test:*` key — except the explicit
 *      `DEV_HELPER_CHECK_SCRIPTS` allowlist (non-deterministic dev helpers such as the
 *      pre-commit cargo quick check), which must instead be wired to a non-`test:` npm script;
 *   3. every `scripts/*-checks.ts` behavior unit is spawned by some `check-*.mjs`.
 * Pure reads of package.json + scripts/ — no execution, no network.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GATE_RUNNER, RELEASE_ONLY_TEST_KEYS, isGateWired } from "./gate-wiring.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scriptsDir = join(root, "scripts");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const chain = String(pkg.scripts.test ?? "").trim();
const files = readdirSync(scriptsDir);

/**
 * `scripts/check-*.mjs` helpers that deliberately stay OUT of the deterministic
 * `npm test` chain (ADR 0025: the chain must be deterministic). They are still
 * required to be wired to a non-`test:` npm script so they cannot rot unused.
 *
 * `check-rust-quick.mjs` is the pre-commit incremental `cargo check` helper: it has a
 * wall-clock budget (default 12s) and aborts on a cold target or a held cargo build
 * lock, so it is inherently non-deterministic and cannot be a stable gate. Wired as
 * `npm run check:rust` + `.git/hooks/pre-commit`.
 */
const DEV_HELPER_CHECK_SCRIPTS = ["check-rust-quick.mjs"];
const usesRunner = chain === GATE_RUNNER;
if (usesRunner) {
  assert.ok(existsSync(join(scriptsDir, "run-gates.mjs")), "aggregated test points at run-gates.mjs but the script is missing");
}

// 1) no `test:*` key left unexecuted by `npm test`
const testKeys = Object.keys(pkg.scripts).filter((k) => k.startsWith("test:") && k !== "test");
const orphanKeys = testKeys.filter(
  (k) => !isGateWired(pkg, k) && !RELEASE_ONLY_TEST_KEYS.includes(k),
);
assert.deepEqual(orphanKeys, [], `test:* keys defined but not executed by "npm test" (never runs):\n  ${orphanKeys.join("\n  ")}`);

// 2) every check-*.mjs on disk is wired by some test:* key
const wiredMjs = new Set(
  Object.entries(pkg.scripts)
    .filter(([k, v]) => k.startsWith("test:") && typeof v === "string")
    .map(([, v]) => v.match(/check-[a-z0-9-]+\.mjs/)?.[0])
    .filter(Boolean),
);
const checkMjs = files.filter((f) => /^check-.*\.mjs$/.test(f));

// 2b) dev-helper exemptions must exist on disk, be wired to a non-test npm script,
//     and must not contradict the exemption by also sitting in the test:* chain.
const devHelperWired = new Set(
  Object.entries(pkg.scripts)
    .filter(([k, v]) => !k.startsWith("test:") && k !== "test" && typeof v === "string")
    .map(([, v]) => v.match(/check-[a-z0-9-]+\.mjs/)?.[0])
    .filter(Boolean),
);
const badDevHelpers = DEV_HELPER_CHECK_SCRIPTS.filter(
  (f) => !checkMjs.includes(f) || !devHelperWired.has(f) || wiredMjs.has(f),
);
assert.deepEqual(
  badDevHelpers,
  [],
  `DEV_HELPER_CHECK_SCRIPTS entries must exist on disk, be wired to a non-test npm script, and not be wired into test:* (contradiction):\n  ${badDevHelpers.join("\n  ")}`,
);
const devHelperSet = new Set(DEV_HELPER_CHECK_SCRIPTS);
const orphanMjs = checkMjs.filter((f) => !wiredMjs.has(f) && !devHelperSet.has(f));
assert.deepEqual(orphanMjs, [], `check-*.mjs scripts on disk with no test:* wiring (never runs):\n  ${orphanMjs.join("\n  ")}`);

// 3) every *-checks.ts behavior unit is spawned by some check-*.mjs
const mjsText = checkMjs.map((f) => readFileSync(join(scriptsDir, f), "utf8")).join("\n");
const checksTs = files.filter((f) => /-checks\.ts$/.test(f));
const orphanTs = checksTs.filter((f) => !mjsText.includes(f));
assert.deepEqual(orphanTs, [], `*-checks.ts behavior units never spawned by any check-*.mjs (dead coverage):\n  ${orphanTs.join("\n  ")}`);

console.log(
  `test-hygiene checks OK (${testKeys.length} test:* all wired via ${usesRunner ? "run-gates runner" : "test chain"}; ${checkMjs.length} check-*.mjs all wired; ${DEV_HELPER_CHECK_SCRIPTS.length} dev-helper check script(s) exempted + npm-script-wired; ${checksTs.length} *-checks.ts all spawned).`,
);
