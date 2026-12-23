// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regression baseline for the switchable macOS Release runner + feed-only repair
 * mode (2026-12-23). Layers:
 *   1. pure unit assertions on runner-switch.mjs / draft-release-assets.mjs;
 *   2. static wiring assertions on release.yml (dispatch inputs, prepare outputs,
 *      runs-on expressions, per-job mode gating, finalize asset precondition).
 *
 * The architecture invariant is the point: arm64 work must never be routed to
 * an Intel runner, and a feed-only run must never publish an incomplete Release.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";
import {
  ARM_RUNNER_ALIASES,
  ARM_RUNNER_ALLOWLIST,
  INTEL_RUNNER_ALIASES,
  INTEL_RUNNER_ALLOWLIST,
  resolveReleaseMode,
  resolveRunner,
} from "./runner-switch.mjs";
import { canonicalAssetNames, missingCanonicalAssets } from "./draft-release-assets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(read("package.json"));
const release = read(".github/workflows/release.yml");

// ── 1. Pure resolver units ────────────────────────────────────────────────────
const arm = (input, repoVar) =>
  resolveRunner({
    input,
    repoVar,
    fallback: "macos-latest",
    allowlist: ARM_RUNNER_ALLOWLIST,
    aliases: ARM_RUNNER_ALIASES,
  });
const intel = (input, repoVar) =>
  resolveRunner({
    input,
    repoVar,
    fallback: "macos-15-intel",
    allowlist: INTEL_RUNNER_ALLOWLIST,
    aliases: INTEL_RUNNER_ALIASES,
  });

assert.equal(arm("", ""), "macos-latest", "tag push defaults to macos-latest");
assert.equal(arm(undefined, "macos-26"), "macos-26", "repo variable overrides default");
assert.equal(arm("macos-15", "macos-26"), "macos-15", "dispatch input overrides repo variable");
assert.equal(arm("self-hosted-arm64", ""), "afm-macos-arm64", "self-hosted alias resolves");
assert.equal(intel("", ""), "macos-15-intel", "Intel defaults to macos-15-intel");
assert.equal(intel("self-hosted-intel", ""), "afm-macos-intel", "Intel self-hosted alias resolves");
assert.throws(() => arm("macos-15-intel", ""), /Illegal runner/, "arm64 must reject Intel labels");
assert.throws(() => intel("macos-latest", ""), /Illegal runner/, "Intel must reject arm64 labels");
assert.throws(() => arm("self-hosted,macos", ""), /Illegal runner/, "arbitrary labels are rejected");
assert.ok(
  ARM_RUNNER_ALLOWLIST.every((l) => !l.includes("intel")),
  "arm64 allowlist contains no Intel runner",
);
assert.equal(resolveReleaseMode(""), "full");
assert.equal(resolveReleaseMode("feed-only"), "feed-only");
assert.throws(() => resolveReleaseMode("skip-everything"), /Illegal release mode/);

const v = "0.6.0";
const all = canonicalAssetNames(v);
assert.deepEqual(missingCanonicalAssets(all, v), [], "complete asset set passes");
assert.deepEqual(
  missingCanonicalAssets(all.filter((n) => n !== `A.File.Manager_${v}_aarch64.dmg`), v),
  [`A.File.Manager_${v}_aarch64.dmg`],
  "missing installer is detected",
);

// ── 2. Static workflow wiring ─────────────────────────────────────────────────
assert.ok(isGateWired(pkg, "test:runner-switch"), "test:runner-switch must run under npm test");

const between = (from, to) => {
  const a = release.indexOf(from);
  const b = release.indexOf(to);
  assert.ok(a >= 0 && b > a, `cannot locate ${from} / ${to} in release.yml`);
  return release.slice(a, b);
};
const job = (name) => {
  const start = release.indexOf(`  ${name}:\n`);
  assert.ok(start >= 0, `missing job ${name}`);
  const tail = release.slice(start + 3);
  const next = tail.search(/^  [a-z0-9-]+:\s*$/m);
  return release.slice(start, next < 0 ? release.length : start + 3 + next);
};

for (const key of ["mode:", "arm_runner:", "intel_runner:"]) {
  assert.ok(
    between("  workflow_dispatch:\n", "permissions:").includes(key),
    `workflow_dispatch must expose ${key}`,
  );
}
const prepare = between("  prepare:\n", "  build-app:\n");
for (const key of ["mode", "arm_runner", "intel_runner"]) {
  assert.ok(
    prepare.includes(`      ${key}: \${{ steps.meta.outputs.${key} }}`),
    `prepare must output ${key}`,
  );
  assert.ok(prepare.includes(`echo "${key}=`), `prepare.meta must resolve ${key}`);
}
assert.ok(prepare.includes("vars.FEED_MAC_ARM_RUNNER"), "arm runner must be switchable via repo variable");
assert.ok(prepare.includes("vars.FEED_MAC_INTEL_RUNNER"), "intel runner must be switchable via repo variable");
assert.ok(prepare.includes("INPUT_ARM_RUNNER"), "arm runner must accept dispatch input");
assert.ok(prepare.includes("INPUT_INTEL_RUNNER"), "intel runner must accept dispatch input");

const feedJob = between("  build-pack-feed:\n", "  build-pack-feed-intel:\n");
const intelJob = between("  build-pack-feed-intel:\n", "  merge-pack-feed:\n");
assert.ok(
  feedJob.includes("needs.prepare.outputs.arm_runner"),
  "arm64 feed slice must honor the switchable runner",
);
assert.ok(
  intelJob.includes("needs.prepare.outputs.intel_runner"),
  "Intel feed slice must honor the switchable runner",
);
assert.ok(
  feedJob.includes("os: macos-latest") && intelJob.includes("os: macos-15-intel"),
  "matrix defaults stay visible to existing macOS gates",
);

// Feed-only dispatch skips installer jobs but keeps the complete feed chain.
const feedChain = new Set([
  "prepare",
  "build-pack-feed",
  "build-pack-feed-intel",
  "merge-pack-feed",
  "verify-online-feed",
  "finalize",
]);
const jobsBody = release.slice(release.indexOf("jobs:\n"));
const jobNames = [...jobsBody.matchAll(/^  ([a-z0-9-]+):\s*$/gm)].map((m) => m[1]);
const nonFeedJobs = jobNames.filter((n) => !feedChain.has(n));
assert.ok(nonFeedJobs.length >= 8, "expected the full release job set");
for (const name of nonFeedJobs) {
  assert.ok(
    job(name).includes("needs.prepare.outputs.mode != 'feed-only'"),
    `${name} must be skipped in feed-only mode`,
  );
}
for (const name of ["build-pack-feed", "build-pack-feed-intel", "merge-pack-feed", "verify-online-feed"]) {
  assert.ok(
    !job(name).includes("mode != 'feed-only'"),
    `${name} must run in feed-only mode`,
  );
}
for (const name of ["build-pack-feed", "build-pack-feed-intel", "merge-pack-feed"]) {
  assert.ok(
    job(name).includes("ref: \${{ needs.prepare.outputs.checkout_ref }}"),
    `${name} must check out the resolved release tag (no master HEAD skew in feed-only)`,
  );
}
// Release-tooling jobs run the workflow's own scripts (e.g. draft-release-assets.mjs,
// fixed check-online-feed.mjs), which do not exist in older tags like v0.6.0.
for (const name of ["verify-online-feed", "finalize"]) {
  assert.ok(
    !job(name).includes("ref: \${{ needs.prepare.outputs.checkout_ref }}"),
    `${name} must check out the workflow branch, not the target tag`,
  );
}
const finalize = job("finalize");
assert.ok(
  finalize.includes("scripts/draft-release-assets.mjs"),
  "feed-only finalize must verify existing installer assets before undrafting",
);
assert.ok(
  finalize.includes("needs.prepare.outputs.mode == 'feed-only'"),
  "asset precondition must be gated to feed-only mode",
);

console.log("runner-switch OK (arm64/Intel allowlists, dispatch+var selector, feed-only repair mode, draft asset guard).");
