// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Shared wiring predicate for gates that pin "this gate is part of npm test".
 *
 * `npm test` used to be one long literal `npm run test:* && npm run test:* ...` chain, so
 * every gate asserted that its own key appeared in `pkg.scripts.test` as a substring. The
 * aggregated command is now `node scripts/run-gates.mjs`, which discovers every `test:*`
 * key automatically (except the explicit release-only allowlist below). Those assertions
 * must therefore accept either form:
 *   1. the legacy serial chain still naming `npm run <key>` (kept for compatibility), or
 *   2. the runner command, in which case `test:<key>` exists and is not release-only.
 * Keeping the predicate in one place means a future change to the aggregated command only
 * has to be made here.
 */

/** The aggregated `npm test` command that runs gates through the parallel runner. */
export const GATE_RUNNER = "node scripts/run-gates.mjs";

/**
 * Release-time gates that deliberately stay OUT of `npm test` (network / platform artifact
 * checks; ADR 0025 forbids network-dependent checks in the deterministic gate chain).
 * Shared by `run-gates.mjs` (so it skips them) and `check-test-hygiene.mjs` (so it exempts
 * them from the orphan invariant). Adding an exemption requires updating the gate's own
 * header comment too.
 */
export const RELEASE_ONLY_TEST_KEYS = ["test:online-feed"];

/**
 * @param {{ scripts?: Record<string, string> }} pkg parsed package.json
 * @param {string} key `test:*` script key, e.g. "test:app-update"
 * @returns {boolean} whether the key is guaranteed to run under `npm test`
 */
export function isGateWired(pkg, key) {
  const aggregated = String(pkg?.scripts?.test ?? "");
  if (aggregated.includes(`npm run ${key}`)) return true;
  if (aggregated.trim() !== GATE_RUNNER) return false;
  return Boolean(pkg?.scripts?.[key]) && !RELEASE_ONLY_TEST_KEYS.includes(key);
}
