// SPDX-License-Identifier: GPL-3.0-or-later
// 版本一致性门禁：四个版本源（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）
// 必须同时对齐，且发版提交必须把 Cargo.lock 带上。
//
// 为什么单独设门禁：Cargo.lock 那条错得最沉默。`cargo build` 会自己把它改回来，本地怎么看
// 都正常；只有带 `--locked` 的构建会失败，而错误信息只说「锁文件需要更新」，不说是包自身
// 版本号差了一格。真实症状是有人在干净 check-out 上跑 `cargo --locked` 直接撞墙。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// ── 1. 纯函数行为基线（真执行） ─────────────────────────────────
const runner = join(root, "scripts", "version-sync-checks.ts");
const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
const result = spawnSync(
  process.execPath,
  ["--import", registerUrl, "--experimental-strip-types", runner],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);

// ── 2. 真实仓库四处对齐 ────────────────────────────────────────
const pkgVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const tauriVersion = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"))
  .version;

const cargoToml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
const crateName = cargoToml.match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m)?.[1];
const cargoVersion = cargoToml.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
if (!crateName || !cargoVersion) fail("src-tauri/Cargo.toml 缺少 [package] name/version");

const lock = readFileSync(join(root, "src-tauri", "Cargo.lock"), "utf8");
const escaped = crateName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lockVersion = lock.match(
  new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${escaped}"\\r?\\nversion = "([^"]+)"`),
)?.[1];
if (!lockVersion) fail(`src-tauri/Cargo.lock 里找不到 "${crateName}" 的 [[package]] 记录`);

const sources = {
  "package.json": pkgVersion,
  "src-tauri/tauri.conf.json": tauriVersion,
  "src-tauri/Cargo.toml": cargoVersion,
  "src-tauri/Cargo.lock": lockVersion,
};
const distinct = [...new Set(Object.values(sources))];
if (distinct.length > 1) {
  fail(
    [
      "版本号在各版本源之间不一致：",
      ...Object.entries(sources).map(([file, ver]) => `  ${file.padEnd(26)} ${ver}`),
      `统一到其中一个：npm run sync-version ${pkgVersion}`,
      "（Cargo.lock 落后时，`cargo --locked` 会报 ",
      ' "cannot update the lock file ... because --locked was passed"，指不到真因。）',
    ].join("\n"),
  );
}

// ── 3. 发版提交必须把 Cargo.lock 一起带上 ──────────────────────
// 只在本地改而不提交，下一个人 check-out 出来仍然是不一致的仓库。
const prep = readFileSync(join(root, "scripts", "prepare-release.mjs"), "utf8");
if (!prep.includes("src-tauri/Cargo.lock")) {
  fail("scripts/prepare-release.mjs 的 git add 名单缺少 src-tauri/Cargo.lock（版本 bump 会被提交漏掉）");
}

console.log(
  `check-version-sync: ok (${pkgVersion} · package/tauri/cargo/lock 一致，发版提交含 lock)`,
);
