// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 本地快速安装包契约：
 * - 正式 release profile 保持 Tauri 推荐的 fat LTO / codegen-units=1
 * - --fast 只覆盖本地 Cargo 环境，不改官方发版，也不走 --debug
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  FAST_PACK_CARGO_ENV,
  hostBundleList,
} from "./fast-pack-profile.mjs";
import { isGateWired } from "./gate-wiring.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const pkg = JSON.parse(read("package.json"));
const cargo = read("src-tauri/Cargo.toml");
const releaseYml = read(".github/workflows/release.yml");
const flavor = read("scripts/build-flavor.mjs");
const wrapper = read("scripts/tauri-build.mjs");

assert.match(cargo, /\[profile\.release\][\s\S]*codegen-units\s*=\s*1/, "official release keeps codegen-units=1");
assert.match(cargo, /\[profile\.release\][\s\S]*lto\s*=\s*true/, "official release keeps fat LTO");
assert.match(cargo, /\[profile\.release\][\s\S]*opt-level\s*=\s*3/, "official release keeps opt-level=3");

assert.equal(pkg.scripts["tauri:build"], "node scripts/tauri-build.mjs");
assert.equal(pkg.scripts["tauri:build:fast"], "node scripts/tauri-build.mjs --fast");
assert.ok(wrapper.includes("--fast"), "wrapper must accept --fast");
assert.ok(wrapper.includes("--print-plan"), "wrapper must expose --print-plan for the gate");
assert.ok(flavor.includes("--fast"), "flavor bundler must accept --fast");
assert.ok(flavor.includes("applyFastPackEnv"), "flavor --fast must reuse the shared Cargo overrides");

assert.equal(FAST_PACK_CARGO_ENV.CARGO_PROFILE_RELEASE_LTO, "false");
assert.equal(FAST_PACK_CARGO_ENV.CARGO_PROFILE_RELEASE_CODEGEN_UNITS, "16");
assert.equal(FAST_PACK_CARGO_ENV.CARGO_PROFILE_RELEASE_INCREMENTAL, "true");

assert.ok(!releaseYml.includes("--fast"), "CI release must not use the local --fast path");
assert.ok(releaseYml.includes('build-flavor.mjs "${{ matrix.flavor }}" --bundle'), "Windows CI still builds official bundles");

function plan(args) {
  const result = spawnSync(process.execPath, [join(root, "scripts", "tauri-build.mjs"), ...args, "--print-plan"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || "print-plan failed");
  return JSON.parse(result.stdout);
}

const official = plan([]);
assert.equal(official.fast, false);
assert.equal(official.debug, false);
assert.deepEqual(official.args, ["build"]);
assert.deepEqual(official.env, {});

const fast = plan(["--fast"]);
assert.equal(fast.fast, true);
assert.equal(fast.debug, false);
assert.ok(!fast.args.includes("--debug"), "fast pack must stay a release build");
assert.deepEqual(fast.args, ["build", "--bundles", hostBundleList()]);
assert.equal(fast.env.CARGO_PROFILE_RELEASE_LTO, "false");
assert.equal(fast.env.CARGO_PROFILE_RELEASE_CODEGEN_UNITS, "16");
assert.equal(fast.env.CARGO_PROFILE_RELEASE_INCREMENTAL, "true");

const fastExplicit = plan(["--fast", "--bundles", "nsis"]);
assert.deepEqual(fastExplicit.args, ["build", "--bundles", "nsis"]);

const rejected = spawnSync(
  process.execPath,
  [join(root, "scripts", "tauri-build.mjs"), "--fast", "--debug", "--print-plan"],
  { cwd: root, encoding: "utf8" },
);
assert.notEqual(rejected.status, 0, "--fast --debug must be rejected");

const flavorNeedsBundle = spawnSync(
  process.execPath,
  [join(root, "scripts", "build-flavor.mjs"), "ai", "--fast"],
  { cwd: root, encoding: "utf8" },
);
assert.notEqual(flavorNeedsBundle.status, 0, "flavor --fast without --bundle must be rejected");

assert.ok(isGateWired(pkg, "test:local-fast-pack"), "local fast pack gate must run under npm test");

console.log("local-fast-pack: ok");
