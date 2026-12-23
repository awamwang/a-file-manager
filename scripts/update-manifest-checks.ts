// SPDX-License-Identifier: GPL-3.0-or-later
// Run via: node --import scripts/register-ts-resolve.mjs --experimental-strip-types scripts/update-manifest-checks.ts
//
// 更新清单（ADR 0035）的纯函数行为基线：命名、目标推导、多源组装、签名位。
// 这里不启动网络、不读真实产物，只用假输入钉住清单的形状——形状错了，客户端会静默升不了级。

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  AUTO_INSTALL_TARGETS,
  DEFAULT_OSS_API,
  assertAutoInstallTargets,
  buildUpdateManifest,
  channelForVersion,
  edgeoneSourceUrl,
  expectedTargets,
  githubSourceUrl,
  ossObjectKey,
  ossSourceUrl,
  signatureBody,
} from "../scripts/gen-update-manifest.mjs";
import { aliasKeyFor } from "../scripts/publish-oss-release.mjs";
import {
  contentTypeFor,
  endpointHost,
  objectKeyFor as ossObjectKeyFor,
  objectUrl,
  ossAuthorization,
  stringToSign,
} from "../scripts/publish-oss-release.mjs";

// ── 通道由版本号决定 ─────────────────────────────────────────────
assert.equal(channelForVersion("0.4.0"), "stable");
assert.equal(channelForVersion("0.5.0-beta.1"), "beta");
assert.equal(channelForVersion("1.0.0-rc.2"), "beta");

// ── 目标推导：两个 flavor × (Windows + 两个 macOS 架构) ──────────
const rows = expectedTargets("0.4.0");
assert.equal(rows.length, 6);

const win = rows.filter((r) => r.target === "windows-x86_64");
assert.equal(win.length, 2);
assert.deepEqual(
  win.map((r) => r.layout).sort(),
  ["lite", "mainline"],
);
assert.equal(win.find((r) => r.layout === "mainline")?.fileName, "A.File.Manager_0.4.0_x64-setup.exe");
assert.equal(win.find((r) => r.layout === "lite")?.fileName, "A.File.Manager_0.4.0_x64-lite-setup.exe");
// 主线版占「素名」、精简版带 -lite（ADR 0024 的命名反转，错了就会把精简版用户导到主线包）
assert.equal(win.filter((r) => r.autoInstall).length, 2);

const mac = rows.filter((r) => r.target !== "windows-x86_64");
assert.deepEqual(
  mac.map((r) => r.target).sort(),
  ["darwin-aarch64", "darwin-aarch64", "darwin-x86_64", "darwin-x86_64"],
);
assert.equal(mac.every((r) => r.autoInstall === false), true);
assert.equal(mac.find((r) => r.layout === "lite" && r.target === "darwin-aarch64")?.fileName, "A.File.Manager_0.4.0_aarch64-lite.dmg");

// ── 源地址：OSS 走签名路由，清单里不能出现裸对象地址 ────────────
const key = ossObjectKey("0.4.0", "A.File.Manager_0.4.0_x64-setup.exe");
assert.equal(key, "releases/a-file-manager/0.4.0/A.File.Manager_0.4.0_x64-setup.exe");
const ossUrl = ossSourceUrl(DEFAULT_OSS_API, "0.4.0", "A.File.Manager_0.4.0_x64-setup.exe");
assert.equal(ossUrl.startsWith("https://api.awam.wang/updates/a-file-manager/url?key="), true);
assert.equal(ossUrl.includes("%2F"), true);
// 末尾斜杠不该导致双斜杠
assert.equal(
  ossSourceUrl("https://api.awam.wang/", "0.4.0", "a.exe"),
  "https://api.awam.wang/updates/a-file-manager/url?key=releases%2Fa-file-manager%2F0.4.0%2Fa.exe",
);
assert.equal(
  githubSourceUrl("https://github.com/o/r/releases/download/v0.4.0/", "A File.exe"),
  "https://github.com/o/r/releases/download/v0.4.0/A%20File.exe",
);
// EdgeOne 源：路径与 GitHub 一致、只换域名；中文/空格文件名沿用 GitHub 的编码
assert.equal(
  edgeoneSourceUrl("https://github.com/o/r/releases/download/v0.4.0/", "A File.exe"),
  "https://dl.awam.wang/o/r/releases/download/v0.4.0/A%20File.exe",
);

// ── 组装：完整产物 → 主线 + 精简两套平台表 ──────────────────────
const sha = (n: string) => n.repeat(64).slice(0, 64);
const fullFiles = rows.map((r, i) => ({
  fileName: r.fileName,
  sha256: sha(String(i % 10)),
  size: 1000 + i,
  signature: r.autoInstall ? `SIG-${r.flavor}` : undefined,
}));

const manifest = buildUpdateManifest({
  version: "v0.4.0",
  releaseUrl: "https://github.com/awamwang/a-file-manager/releases/download/v0.4.0",
  ossApi: DEFAULT_OSS_API,
  notes: "notes",
  pubDate: "2026-11-30T00:00:00.000Z",
  files: fullFiles,
});

assert.equal(manifest.schema, 1);
assert.equal(manifest.product, "a-file-manager");
assert.equal(manifest.version, "0.4.0"); // v 前缀被归一
assert.equal(manifest.channel, "stable");
assert.equal(manifest.pub_date, "2026-11-30T00:00:00.000Z");
assert.equal(manifest.notes_url, "https://github.com/awamwang/a-file-manager/releases/tag/v0.4.0");
assert.deepEqual(Object.keys(manifest.platforms).sort(), ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);
assert.deepEqual(Object.keys(manifest.lite.platforms).sort(), ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);

const mainWin = manifest.platforms["windows-x86_64"];
assert.equal(mainWin.signature, "SIG-ai");
assert.equal(mainWin.sources.length, 3);
assert.deepEqual(mainWin.sources.map((s: { host: string }) => s.host), ["github", "oss", "edgeone"]);
assert.equal(mainWin.url, mainWin.sources[0].url, "官方 url 字段应指向免费源（GitHub）");
assert.equal(mainWin.sources[1].objectKey, key);
assert.equal(
  mainWin.sources[2].url,
  "https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.4.0/A.File.Manager_0.4.0_x64-setup.exe",
  "EdgeOne 源路径须与 GitHub 逐字节对应（回源 HOST=github.com）",
);
assert.equal(mainWin.sources.every((s: { sha256: string }) => s.sha256 === mainWin.sha256), true);

// macOS 只给链接：带 signature 会让人误以为能自动更新
assert.equal("signature" in manifest.platforms["darwin-aarch64"], false);
assert.equal(manifest.platforms["darwin-aarch64"].sources.length, 3);

// 精简版身份独立：同一 target 下指向 -lite 包
assert.equal(manifest.lite.platforms["windows-x86_64"].signature, "SIG-core");
assert.equal(
  manifest.lite.platforms["windows-x86_64"].sources[0].url.endsWith("x64-lite-setup.exe"),
  true,
);

// ── 缺包：只出 Windows 时不留空的 lite 段 ───────────────────────
const onlyWin = buildUpdateManifest({
  version: "0.4.0",
  releaseUrl: "https://example.test/r",
  ossApi: DEFAULT_OSS_API,
  files: fullFiles.filter((f) => f.fileName.endsWith(".exe")),
});
assert.equal("lite" in onlyWin, true);
assert.equal(Object.keys(onlyWin.lite.platforms).join(","), "windows-x86_64");

const mainlineOnly = buildUpdateManifest({
  version: "0.4.0",
  releaseUrl: "https://example.test/r",
  ossApi: DEFAULT_OSS_API,
  files: fullFiles.filter((f) => f.signature === "SIG-ai"),
});
assert.equal("lite" in mainlineOnly, false);

// ── 自装目标缺失必须显式失败（否则那条线永远升不了级且无人察觉）──
assert.deepEqual(AUTO_INSTALL_TARGETS, ["windows-x86_64"]);
assert.equal(assertAutoInstallTargets(manifest), true);
assert.throws(
  () => assertAutoInstallTargets(buildUpdateManifest({
    version: "0.4.0",
    releaseUrl: "https://example.test/r",
    ossApi: DEFAULT_OSS_API,
    files: fullFiles.filter((f) => !f.fileName.includes("x64-setup")),
  })),
  /缺少可自装目标/,
);
// 能自装的包缺签名同样要炸，不能发布一个「点更新必失败」的清单
assert.throws(
  () => buildUpdateManifest({
    version: "0.4.0",
    releaseUrl: "https://example.test/r",
    ossApi: DEFAULT_OSS_API,
    files: fullFiles.map((f) => ({ ...f, signature: f.fileName.includes("x64-setup") ? undefined : f.signature })),
  }),
  /缺少 minisign 签名/,
);

// ── 签名体提取：minisign 文件第 2 行 ────────────────────────────
const minisig = [
  "untrusted comment: signature from minisign secret key",
  "RUTs0N7SIJmAcf6QX0d/AG+/kCm5aaotahRDktUcJcE7ixI9VB3tJWvHDYsv2bXqzRIDdLDyjjRZTtqW9LrTCY1DTvWvrxyhaQc=",
  "trusted comment: afm a-file-manager 0.4.0",
  "R6zUxf15OyAqp7wK7SP5ssNyKrIdSJ0lWGfemr8KriNm7p/LOM2yW1wc/P3lYmHwAZSzxKt7UoIgS3g5gWz6Bg==",
].join("\n");
assert.equal(signatureBody(minisig).startsWith("RUTs0N7SIJmAcf6Q"), true);
assert.equal(signatureBody(minisig).includes("\n"), false);
// CRLF 的签名文件（Windows 上 minisign 会这么写）也要能取对
assert.equal(signatureBody(minisig.replace(/\n/g, "\r\n")).startsWith("RUTs0N7SIJmAcf6Q"), true);
assert.throws(() => signatureBody("只有一行"), /格式异常/);

// ── OSS 上传侧：签名与目录约定必须与 download-api 同形 ──────────
// 这条链上有三处各自实现了「对象键长什么样」：清单生成器、本上传器、download-api 的
// key 前缀校验。任何一处漂了，清单里的 URL 就会 403，且只在真实发版时才暴露。
const ossKey = ossObjectKeyFor("a-file-manager", "0.4.0", "A.File.Manager_0.4.0_x64-setup.exe");
assert.equal(ossKey, "releases/a-file-manager/0.4.0/A.File.Manager_0.4.0_x64-setup.exe");
// 与清单生成器算出来的 objectKey 必须逐字相同
assert.equal(ossKey, key);

const sts = stringToSign({
  method: "put",
  bucket: "awam-software",
  key: ossKey,
  date: "Mon, 30 Nov 2026 10:00:00 GMT",
  contentType: "application/octet-stream",
});
assert.equal(
  sts,
  [
    "PUT",
    "",
    "application/octet-stream",
    "Mon, 30 Nov 2026 10:00:00 GMT",
    "/awam-software/releases/a-file-manager/0.4.0/A.File.Manager_0.4.0_x64-setup.exe",
  ].join("\n"),
);

// 用独立实现的公式复算签名：两边一致才说明 Authorization 的构造没被改坏
const expectedSig = createHmac("sha1", "secret-key").update(sts).digest("base64");
assert.equal(
  ossAuthorization({
    method: "PUT",
    bucket: "awam-software",
    key: ossKey,
    date: "Mon, 30 Nov 2026 10:00:00 GMT",
    contentType: "application/octet-stream",
    accessKeyId: "AKID",
    accessKeySecret: "secret-key",
  }),
  `OSS AKID:${expectedSig}`,
);

// 虚拟主机风格 URL：每段单独编码，路径分隔符保留（空格在资产名里是真实存在的）
assert.equal(
  objectUrl({ bucket: "awam-software", endpoint: "https://oss-cn-hangzhou.aliyuncs.com/", key: "releases/a b/x.exe" }),
  "https://awam-software.oss-cn-hangzhou.aliyuncs.com/releases/a%20b/x.exe",
);
assert.equal(endpointHost("oss-cn-hangzhou.aliyuncs.com"), "oss-cn-hangzhou.aliyuncs.com");
assert.equal(contentTypeFor("latest.json"), "application/json; charset=utf-8");
assert.equal(contentTypeFor("latest.json.minisig"), "text/plain; charset=utf-8");

// ── 清单的 OSS 源必须能被 download-api 的 key 校验放行 ─────────
// 规则与 awam-software/download-api/src/handler.ts 的 isAllowedPackageKey 同形
const allowed = (productId: string, k: string) => {
  const prefix = `releases/${productId}/`;
  if (!k.startsWith(prefix) || k.length <= prefix.length) return false;
  if (k.includes("..") || k.includes("\\")) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(k);
};
for (const file of rows.map((r) => r.fileName)) {
  assert.equal(allowed("a-file-manager", ossObjectKey("0.4.0", file)), true, `${file} 的 objectKey 会被 api 拒绝`);
}
assert.equal(allowed("a-file-manager", ossObjectKey("0.4.0", "A.File.Minager_x64 setup.exe")), false);

// ── 清单别名键：客户端问「最新」，不可能先知道版本号 ─────────
// 上传器写 `releases/{product}/latest.json`，download-api 读同一个键；
// 两边一旦不同，国内源就永远 404，而 GitHub 还能用，症状会伪装成「国内用户升不了级」。
assert.equal(aliasKeyFor("latest.json"), "releases/a-file-manager/latest.json");
assert.equal(aliasKeyFor("latest.json.minisig"), "releases/a-file-manager/latest.json.minisig");
assert.equal(aliasKeyFor("latest-beta.json"), "releases/a-file-manager/latest-beta.json");
assert.equal(aliasKeyFor("latest-beta.json.minisig"), "releases/a-file-manager/latest-beta.json.minisig");
// 安装包不写别名：它们必须固定在版本目录里，否则升级到一半被覆盖会让旧清单指向错包
assert.equal(aliasKeyFor("A.File.Manager_0.4.0_x64-setup.exe"), null);
assert.equal(aliasKeyFor("latest.json.bak"), null);

// ── 推荐升级标记（发布级）：默认关闭，显式开启时才写说明 ──────────
assert.equal("recommended" in manifest, false, "未开启时清单不写 recommended（默认不弹框）");
assert.equal("recommendedNotes" in manifest, false, "未开启时清单不写 recommendedNotes");
const recommendedManifest = buildUpdateManifest({
  version: "0.4.0",
  files: fullFiles,
  recommended: true,
  recommendedNotes: "  重要安全修复，请尽快升级  ",
});
assert.equal(recommendedManifest.recommended, true);
assert.equal(recommendedManifest.recommendedNotes, "重要安全修复，请尽快升级");
const recommendedNoNotes = buildUpdateManifest({
  version: "0.4.0",
  files: fullFiles,
  recommended: true,
});
assert.equal(recommendedNoNotes.recommended, true);
assert.equal("recommendedNotes" in recommendedNoNotes, false, "说明留空时不写字段，由客户端补默认提示词");
const notesWithoutFlag = buildUpdateManifest({
  version: "0.4.0",
  files: fullFiles,
  recommendedNotes: "不该生效",
});
assert.equal("recommended" in notesWithoutFlag, false, "只给说明不开启标记不得弹框");

console.log("update-manifest-checks: ok");