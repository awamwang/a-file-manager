// SPDX-License-Identifier: GPL-3.0-or-later
// 应用自更新（ADR 0035）门禁：清单纯函数行为 + 关键事实的静态针。
// 清单形状错了不会报错，只会让某些用户静默收不到升级——所以形状必须有基线。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// ── 1. 清单纯函数基线（真执行） ─────────────────────────────────
const runner = join(root, "scripts", "update-manifest-checks.ts");
const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
const result = spawnSync(
  process.execPath,
  ["--import", registerUrl, "--experimental-strip-types", runner],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);

// ── 2. 信任锚在位 ──────────────────────────────────────────────
// 公钥是客户端唯一的信任来源；它丢了或被换掉，签名体系等于没有。
const pubKeyPath = join(root, "packaging", "update-minisign.pub");
if (!existsSync(pubKeyPath)) fail("缺少 packaging/update-minisign.pub（自更新信任锚）");
const pubKey = readFileSync(pubKeyPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
if (pubKey.length !== 2) fail("update-minisign.pub 应为两行（untrusted comment + base64 公钥）");
if (!/^untrusted comment: minisign public key [0-9A-F]{16}$/.test(pubKey[0])) {
  fail("update-minisign.pub 首行不是 minisign 公钥注释");
}
if (!/^RW[A-Za-z0-9+/]+=*$/.test(pubKey[1])) fail("update-minisign.pub 次行不是 minisign base64 公钥");

// ── 3. 清单生成脚本的对外契约 ─────────────────────────────────
const gen = readFileSync(join(root, "scripts", "gen-update-manifest.mjs"), "utf8");
for (const needle of [
  "export function buildUpdateManifest",
  "export function assertAutoInstallTargets",
  "export function expectedTargets",
  "export function ossObjectKey",
  "export const AUTO_INSTALL_TARGETS",
]) {
  if (!gen.includes(needle)) fail(`gen-update-manifest.mjs 缺少 ${needle}`);
}
// 官方 url 字段必须指向免费源，不能默认指向自家 API（成本与可用性都写在 ADR 0035 §3）
if (!gen.includes('url: sources[0].url')) fail("清单的官方 url 字段应取首个源（GitHub）");
// OSS 桶是私有的，清单里不得出现裸对象地址
if (gen.includes("oss-public") || /sources[\s\S]{0,200}ossObjectUrl/.test(gen)) {
  fail("清单里出现了裸 OSS 对象地址，必须走 api 签名路由");
}

// ── 4. npm 脚本已接线（孤儿门禁等于没门禁） ────────────────────
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!pkg.scripts["gen:update-manifest"]) fail("package.json 缺少 gen:update-manifest");
if (!pkg.scripts["publish:oss"]) fail("package.json 缺少 publish:oss");
if (!pkg.scripts["test:app-update"]) fail("package.json 缺少 test:app-update");
if (!String(pkg.scripts.test || "").includes("npm run test:app-update")) {
  fail("聚合 test 链缺少 npm run test:app-update");
}

// ── 5. 发版流水线真的会产出并上传清单 ─────────────────────────
// 脚本写得再好，流水线不调它，用户永远收不到升级。
const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
for (const needle of [
  "publish-oss-mirror",
  "scripts/gen-update-manifest.mjs",
  "scripts/publish-oss-release.mjs",
  "secrets.AFM_UPDATE_MINISIGN_KEY",
  "secrets.OSS_ACCESS_KEY_ID",
  "latest.json",
]) {
  if (!workflow.includes(needle)) fail(`release.yml 缺少 ${needle}`);
}
// 清单必须在 finalize 之前产出：finalize 会把 draft 转正式，先转正式再补清单等于发布了一个不能升级的版本
const manifestJobAt = workflow.indexOf("publish-oss-mirror:");
const finalizeAt = workflow.indexOf("\n  finalize:");
if (manifestJobAt < 0 || finalizeAt < 0) fail("release.yml 缺少 publish-oss-mirror 或 finalize job");
if (manifestJobAt > finalizeAt) fail("publish-oss-mirror 必须在 finalize 之前定义（finalize 需要它作为前置）");
if (!/needs:\s*\[[^\]]*publish-oss-mirror/.test(workflow.slice(finalizeAt))) {
  fail("finalize 的 needs 必须包含 publish-oss-mirror");
}

console.log("check-app-update: ok");
