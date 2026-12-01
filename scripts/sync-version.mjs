// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 将语义化版本同步到 package.json / tauri.conf.json / Cargo.toml / Cargo.lock。
 *
 * Cargo.lock 也在名单里：它是**提交进仓库**的文件，而 `cargo --locked` 比较的正是本包那条
 * `[[package]]` 记录的版本号。漏掉它时 `cargo build` 会顺手把 lock 改回去，本地完全看不出问题，
 * 但任何带 `--locked` 的构建都会直接失败。
 *
 * Usage:
 *   node scripts/sync-version.mjs 0.2.0
 *   node scripts/sync-version.mjs v0.2.0
 *   node scripts/sync-version.mjs --from-tag   # 读当前 git 精确 tag（CI 用）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @param {string} raw */
export function normalizeVersion(raw) {
  const v = String(raw || "").trim().replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v)) {
    throw new Error(`非法版本号: ${raw}`);
  }
  return v;
}

/** @param {string} version */
export function isPrerelease(version) {
  return /-(?:alpha|beta|rc|pre|dev)(?:[.-]|$)/i.test(version) || /-\d/.test(version);
}

function read(rel, rootDir = root) {
  return readFileSync(join(rootDir, rel), "utf8");
}

function write(rel, text, rootDir = root) {
  writeFileSync(join(rootDir, rel), text, "utf8");
}

const LOCK_FILE = "src-tauri/Cargo.lock";

/** 读 Cargo.toml 的 `[package] name`——Cargo.lock 里本包那条记录靠它定位。 */
export function cargoCrateName(rootDir = root) {
  const cargo = read("src-tauri/Cargo.toml", rootDir);
  const m = cargo.match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m);
  if (!m) throw new Error("未能从 src-tauri/Cargo.toml 读到 [package] name");
  return m[1];
}

/**
 * 把 Cargo.lock 里本包（`[[package]]` 的 name 等于 crate 名）的 version 对齐。
 *
 * 只改这一行、不动依赖图，所以不需要调用 cargo；`cargo --locked` 报的
 * "cannot update the lock file ... because --locked was passed" 差的往往就是这一行。
 *
 * 返回 `{ previous, current, changed }`；Cargo.lock 尚不存在（首次构建前）时返回 null，
 * 交给 cargo 自己生成。定位不到本包记录则抛错——那说明锁文件结构和预期不符，静默跳过
 * 等于把这个 bug 藏回去。
 */
export function syncCargoLockVersion(version, rootDir = root) {
  const ver = normalizeVersion(version);
  const lockAbs = join(rootDir, LOCK_FILE);
  if (!existsSync(lockAbs)) return null;

  const lock = readFileSync(lockAbs, "utf8");
  const crate = cargoCrateName(rootDir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 锚定「段首 + 名字 + 紧随其后的 version」，避免误中同名前缀的依赖或别处的字符串。
  const pattern = new RegExp(
    `(\\[\\[package\\]\\]\\r?\\nname = "${crate}"\\r?\\nversion = ")([^"]*)(")`,
  );
  const m = lock.match(pattern);
  if (!m) throw new Error(`未能定位 src-tauri/Cargo.lock 中 "${crate}" 的 [[package]] 记录`);

  const previous = m[2];
  if (previous === ver) return { previous, current: ver, changed: false };
  writeFileSync(lockAbs, lock.replace(pattern, `$1${ver}$3`), "utf8");
  return { previous, current: ver, changed: true };
}

/** @param {string} version */
export function syncVersionFiles(version, { rootDir = root } = {}) {
  const ver = normalizeVersion(version);

  const pkgPath = "package.json";
  const pkg = JSON.parse(read(pkgPath, rootDir));
  pkg.version = ver;
  write(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, rootDir);

  const tauriPath = "src-tauri/tauri.conf.json";
  const tauri = JSON.parse(read(tauriPath, rootDir));
  tauri.version = ver;
  write(tauriPath, `${JSON.stringify(tauri, null, 2)}\n`, rootDir);

  const cargoPath = "src-tauri/Cargo.toml";
  const cargo = read(cargoPath, rootDir);
  const nextCargo = cargo.replace(
    /^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
    `$1${ver}$2`,
  );
  if (nextCargo === cargo && !cargo.includes(`version = "${ver}"`)) {
    throw new Error("未能更新 src-tauri/Cargo.toml 的 version 字段");
  }
  write(cargoPath, nextCargo, rootDir);

  syncCargoLockVersion(ver, rootDir);

  return ver;
}

function versionFromExactTag() {
  const r = spawnSync("git", ["describe", "--tags", "--exact-match", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error("当前 HEAD 不是精确 tag；CI 请在 push tags 触发，或传入显式版本");
  }
  return normalizeVersion(r.stdout.trim());
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: node scripts/sync-version.mjs <version|vX.Y.Z|--from-tag>");
    process.exit(1);
  }
  const ver = arg === "--from-tag" ? versionFromExactTag() : normalizeVersion(arg);
  const synced = syncVersionFiles(ver);
  console.log(`version synced → ${synced}`);
  console.log(`prerelease=${isPrerelease(synced)}`);
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
