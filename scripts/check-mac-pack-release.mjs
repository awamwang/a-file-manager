// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0022 / 2026-11-24：三个 Feature Pack 的 macOS 发布链路门禁。
 *
 * 防止「CI 注释宣称 Mac 不可行 → 平台 slice 容错 → manifest 静默缺 Mac 条目」
 * 这一类纸面接通、实际空壳的回归。只做静态断言（配置 + 构建器能力），
 * 不跑网络、不做 PyInstaller 冻结；真实冻结由 CI 的三平台矩阵承担。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pkg = JSON.parse(read("package.json"));
// 不绑定具体换行：Windows checkout 可能是 CRLF，字面量 "\n" 会误杀
// （check-virtual-entry-info.mjs 同款约定）。
const release = read(".github/workflows/release.yml").replace(/\r\n/g, "\n");
const builder = read("scripts/build_pack_feed.py");

// 1. Gate itself must be wired — an orphan gate protects nothing (AGENTS.md / H8).
assert.equal(pkg.scripts["test:mac-pack-release"], "node scripts/check-mac-pack-release.mjs");
assert.ok(
  isGateWired(pkg, "test:mac-pack-release"),
  "test:mac-pack-release must be executed by npm test (aggregated chain or run-gates runner)",
);

// 2. Job slices. Slice by job id so a needle in an unrelated job cannot satisfy us.
const between = (from, to) => {
  const a = release.indexOf(from);
  const b = release.indexOf(to);
  assert.ok(a >= 0 && b > a, `cannot locate ${from} / ${to} in release.yml`);
  return release.slice(a, b);
};
const sharedJob = between("  build-pack-feed:\n", "  build-pack-feed-intel:");
const intelJob = between("  build-pack-feed-intel:\n", "  merge-pack-feed:");
// 右界必须是 merge 之后的那个 job，不是 finalize：merge 与 finalize 之间还排着若干
// 通道同步 / 镜像推送 job，它们各自带 `if: always()`；按 finalize 切会把别人的条件算进
// merge 的正文，于是这条断言永远失败、且失败原因与 merge 无关。新增 job 时把右界钉在
// merge 之后的第一个 job 上，不要钉在 finalize 上。
const mergeJob = between("  merge-pack-feed:\n", "  sync-release-channel-manifest:");

assert.ok(sharedJob.includes("os: macos-latest"), "Apple Silicon runner present");
assert.ok(sharedJob.includes("platform: macos-aarch64"), "aarch64 feed key present");
assert.ok(intelJob.includes("os: macos-15-intel"), "Intel slice uses the public macOS runner");
assert.ok(intelJob.includes("platform: macos-x86_64"), "Intel feed key present");
assert.ok(intelJob.includes('name_suffix: "-x64"'), "Intel artifact name must not collide with arm64");
assert.ok(!release.includes("enable_mac_intel"), "Intel slice must not be opt-in / skippable");

// 3. Fail loud: a release with a missing platform is worse than no release.
// Match config lines only — prose in the job comments explains the removed
// setting and must not trip the gate (AGENTS.md: gates fail on behavior, not words).
const hasKey = (job, key) => new RegExp(`^\\s*${key}\\s*:`, "m").test(job);
assert.ok(
  !hasKey(sharedJob, "continue-on-error") && !hasKey(intelJob, "continue-on-error"),
  "pack feed builds must block the release when any platform fails",
);
assert.ok(
  !/^\s*if:\s*always\(\)/m.test(mergeJob),
  "merge must not publish a partial manifest",
);
assert.ok(
  mergeJob.includes("if: needs.prepare.outputs.want_feature_pack == 'true'"),
  "merge relies on the default all-needs-succeeded rule",
);

// 4. Every platform slice builds all three onefile backends — one missing pack is a silent hole.
// ditto 是纯 stdlib 的 in-place 扩展，没有 PyInstaller onefile，故不在此列；它的源 zip
// 由下面的 pack-dir 断言覆盖。
for (const [label, job] of [["shared", sharedJob], ["intel", intelJob]]) {
  for (const id of ["awam.tool-runtime", "awam.file-gateway", "awam.knowledge"]) {
    assert.ok(job.includes(`--pack-id ${id}`), `${label} slice is missing ${id}`);
  }
}

// 4b. 源 zip（商店实际安装的东西）必须覆盖全部四个 pack。pack-dir 只在 shared job 的
// Windows slice 跑一次，平台无关；ditto 在这里入列。
for (const id of ["awam.tool-runtime", "awam.file-gateway", "awam.knowledge", "awam.ditto"]) {
  assert.ok(sharedJob.includes(`--pack-id ${id}`), `pack-dir slice is missing ${id}`);
}
assert.ok(
  sharedJob.includes("VER_DITTO=") && sharedJob.includes("packs/ditto/pack.json"),
  "VER_DITTO must be read from ditto's pack.json",
);
// 商店安装的是 pack-dir zip；页面产物不入库，Windows slice 必须先编 ui 再打包。
const feedNpmCiAt = sharedJob.indexOf("npm ci");
const feedPackUiAt = sharedJob.indexOf("npm run build:pack-ui");
const feedPackDirAt = sharedJob.indexOf("scripts/build_pack_feed.py pack-dir");
assert.ok(feedNpmCiAt >= 0, "build-pack-feed Windows slice 必须 npm ci");
assert.ok(feedPackUiAt >= 0, "build-pack-feed Windows slice 必须跑 npm run build:pack-ui");
assert.ok(feedPackDirAt >= 0, "build-pack-feed 必须调用 pack-dir");
assert.ok(
  feedNpmCiAt < feedPackUiAt && feedPackUiAt < feedPackDirAt,
  "feed pack-dir 顺序必须是 npm ci → build:pack-ui → pack-dir",
);

// 5. Builder contract: platform-keyed entries + ad-hoc signature on macOS.
assert.ok(builder.includes("def artifact_platform_key("), "builder normalizes host platform keys");
assert.ok(builder.includes('os_key = "macos"'), "builder recognizes macOS hosts");
assert.ok(builder.includes("def adhoc_sign_macos("), "Mac artifacts must be ad-hoc signed");
assert.ok(
  builder.includes('if platform_key.startswith("macos-")'),
  "signing must be keyed to Mac entries",
);
assert.ok(
  builder.includes('(e.get("packId"), e.get("platform") or "")'),
  "feed merge dedups by (packId, platform), never by packId alone",
);

console.log("mac-pack-release OK (3 onefile backends × Windows / Apple Silicon / Intel + 4 source packs; no partial manifest).");
