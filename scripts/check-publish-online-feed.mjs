// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 线上 feed 一键发布脚本（scripts/publish-online-feed.mjs）门控 —— ADR 0025 baseline。
 *
 * 覆盖三层：
 * 1. 纯逻辑真执行：从 ONLINE_FEED 单源推导上传基址 / OSS 前缀、manifest 校验、
 *    上传顺序（packs 全部在前、manifest 最后——顺序反了会出现「清单先行」窗口）。
 * 2. 接线：package.json 的 publish:feed + 脚本确实调 build-pack-ui / publish-feed /
 *    OSS 直传 / check-online-feed，且不得硬编码线上地址（必须从 online-feed-config 推导）。
 * 3. 文档：runbook §3 记录 npm run publish:feed。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ONLINE_FEED } from "./online-feed-config.mjs";
import {
  buildFeedUploadPlan,
  feedBaseUrlFromManifestUrl,
  feedOssPrefixFromManifestUrl,
  findSameVersionContentChanges,
  loadLocalEnvFile,
  parseEnvFile,
  validateFeedManifest,
} from "./publish-online-feed.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

// ── 1. URL 推导（单源：ONLINE_FEED.manifestUrl）────────────────────
assert.equal(
  feedBaseUrlFromManifestUrl(ONLINE_FEED.manifestUrl),
  "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed",
  "上传基址须为 manifestUrl 去掉 /manifest.json",
);
assert.equal(
  feedOssPrefixFromManifestUrl(ONLINE_FEED.manifestUrl),
  "releases/a-file-manager/feed",
  "OSS 对象前缀须从 ?key= 推导",
);
assert.throws(
  () => feedBaseUrlFromManifestUrl("https://example.com/feed.json"),
  /manifest\.json/,
  "非 /manifest.json 结尾的 URL 必须拒绝",
);
assert.equal(feedOssPrefixFromManifestUrl("https://api.awam.wang/x?key=manifest.json"), "");
assert.equal(feedOssPrefixFromManifestUrl("not a url"), "");

// ── 2. manifest 校验（形状 / 预期 pack / entries）──────────────────
const good = {
  schema: ONLINE_FEED.schema,
  entries: [],
  packs: ONLINE_FEED.expectedPackIds.map((id) => ({
    packId: id,
    name: id,
    version: "0.1.0",
    installUrl: `https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/packs/${id}.zip`,
    sha256: "a".repeat(64),
  })),
};
assert.deepEqual(
  validateFeedManifest(good, { expectedPackIds: ONLINE_FEED.expectedPackIds }),
  [],
  "合法 manifest 应通过",
);
assert.ok(
  validateFeedManifest({ ...good, schema: 99 }, { expectedPackIds: ONLINE_FEED.expectedPackIds })
    .some((p) => p.includes("schema")),
  "schema 不符须报错",
);
assert.ok(
  validateFeedManifest(
    { ...good, packs: good.packs.slice(1) },
    { expectedPackIds: ONLINE_FEED.expectedPackIds },
  ).some((p) => p.includes("缺预期 pack")),
  "缺预期 pack 须报错",
);
assert.deepEqual(
  validateFeedManifest(
    { ...good, packs: good.packs.slice(1) },
    { expectedPackIds: ONLINE_FEED.expectedPackIds, allowPartial: true },
  ),
  [],
  "--allow-partial 应放行缺包",
);
assert.ok(
  validateFeedManifest(
    { ...good, entries: [{ packId: "x" }] },
    { expectedPackIds: ONLINE_FEED.expectedPackIds },
  ).some((p) => p.includes("entries")),
  "entries 非空须报错（本脚本不处理 onefile 资产）",
);
assert.ok(
  validateFeedManifest(
    { ...good, packs: [{ ...good.packs[0], sha256: "zz" }] },
    { expectedPackIds: [] },
  ).some((p) => p.includes("sha256")),
  "sha256 非法须报错",
);
assert.ok(
  validateFeedManifest({ ...good, packs: [...good.packs, good.packs[0]] }, { expectedPackIds: [] })
    .some((p) => p.includes("重复")),
  "packId 重复须报错",
);
assert.deepEqual(validateFeedManifest(null), ["manifest 不是对象"]);

// ── 3. 上传顺序：packs 全部在前，manifest 最后 ────────────────────
const plan = buildFeedUploadPlan({
  manifest: good,
  outDir: "dist/afm-feed",
  ossPrefix: "releases/a-file-manager/feed",
});
assert.equal(plan.length, ONLINE_FEED.expectedPackIds.length + 1);
assert.ok(plan.slice(0, -1).every((x) => x.kind === "pack"), "pack 必须先于 manifest");
assert.equal(plan.at(-1).kind, "manifest", "manifest 必须最后上传");
assert.equal(plan.at(-1).key, "releases/a-file-manager/feed/manifest.json");
assert.equal(plan[0].key, "releases/a-file-manager/feed/packs/awam.tool-runtime.zip");
assert.ok(plan[0].filePath.endsWith(join("packs", "awam.tool-runtime.zip")));
assert.throws(() => buildFeedUploadPlan({ manifest: good, outDir: "x", ossPrefix: "" }), /ossPrefix/);

// ── 3.5 .env.local 解析与版本号护栏（纯逻辑）──────────────────────
const parsedEnv = parseEnvFile(
  [
    "# comment",
    "",
    "OSS_BUCKET=awam-software",
    "export OSS_ENDPOINT='oss-cn-hangzhou.aliyuncs.com'",
    'DISPLAY_NAME="My App Display"',
    "UNQUOTED=has space",
    "EMPTY=",
    "not a pair",
  ].join("\r\n"),
);
assert.equal(parsedEnv.OSS_BUCKET, "awam-software", "普通 KEY=VALUE");
assert.equal(parsedEnv.OSS_ENDPOINT, "oss-cn-hangzhou.aliyuncs.com", "支持 export 前缀与单引号");
assert.equal(parsedEnv.DISPLAY_NAME, "My App Display", "双引号包裹值保留内部空格");
assert.equal(parsedEnv.UNQUOTED, "has space", "无引号值含空格时保留整行（如发布者显示名）");
assert.equal(parsedEnv.EMPTY, "", "空值保留为空串");
assert.equal(parsedEnv["not a pair"], undefined, "非 KEY=VALUE 行忽略");

const versions = [
  { packId: "a", version: "1.0.0", sha256: "a".repeat(64) },
  { packId: "b", version: "2.0.0", sha256: "b".repeat(64) },
  { packId: "c", version: "3.0.0", sha256: "c".repeat(64) },
];
const remote = [
  { packId: "a", version: "1.0.0", sha256: "a".repeat(64) }, // 一致：不警告
  { packId: "b", version: "2.0.0", sha256: "d".repeat(64) }, // 内容变、版本未升：警告
  { packId: "c", version: "3.1.0", sha256: "e".repeat(64) }, // 版本已升：不警告
];
const versionWarnings = findSameVersionContentChanges(versions, remote);
assert.equal(versionWarnings.length, 1, "只对「内容变且版本号相同」的包告警");
assert.ok(versionWarnings[0].includes("b:") && versionWarnings[0].includes("2.0.0"));

// ── 4. 接线：npm 脚本 + 脚本依赖 + 不硬编码线上地址 ───────────────
const pkg = JSON.parse(read("package.json"));
assert.equal(pkg.scripts["publish:feed"], "node scripts/publish-online-feed.mjs");
const script = read("scripts/publish-online-feed.mjs");
for (const needle of [
  "build-pack-ui.mjs",
  "build_pack_feed.py",
  "publish-feed",
  "check-online-feed.mjs",
  "publish-oss-release.mjs",
  "ONLINE_FEED",
  "--url-layout",
  "subdir",
  "buildFeedUploadPlan",
  "validateFeedManifest",
  ".env.local",
  "loadLocalEnvFile",
  "findSameVersionContentChanges",
]) {
  assert.ok(script.includes(needle), `publish-online-feed.mjs 缺少 ${needle}`);
}
// 上传必须走 buildFeedUploadPlan（顺序保证），且 manifest 不能单独提前上传。
const planAt = script.indexOf("buildFeedUploadPlan({ manifest");
const putAt = script.indexOf("await putObject(");
assert.ok(planAt >= 0 && putAt > planAt, "上传循环须消费 buildFeedUploadPlan 的结果");
// 禁止硬编码线上地址：目标必须从 ONLINE_FEED 单源推导（注释里的说明不算）。
const codeOnly = script
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split(/\r?\n/)
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n");
assert.ok(!codeOnly.includes("api.awam.wang"), "不得硬编码线上地址（从 ONLINE_FEED 推导）");
assert.ok(
  !codeOnly.includes("releases/a-file-manager/feed"),
  "不得硬编码 OSS 前缀（从 manifestUrl 推导）",
);
// 上传后必须跑线上校验并比对 sha256。
assert.ok(script.includes("runCheck({ manifestUrl })"), "上传后须调用 check-online-feed 的 runCheck");
assert.ok(script.includes("线上 packs[${p.packId}].sha256"), "须比对线上 sha256 与本地 manifest");

// ── 4.5 OSS 配置文件：.env.example 模板 + publish:oss 也自动加载 .env.local ──
assert.equal(typeof loadLocalEnvFile, "function", "loadLocalEnvFile 须可从发布脚本导出");
const envExample = read(".env.example");
for (const key of ["OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_BUCKET", "OSS_ENDPOINT"]) {
  assert.ok(new RegExp(`^${key}=`, "m").test(envExample), `.env.example 须列出 ${key}`);
}
const ossScript = read("scripts/publish-oss-release.mjs");
assert.ok(ossScript.includes("loadLocalEnvFile"), "publish-oss-release.mjs 须加载 .env.local");
assert.ok(
  ossScript.includes("parseEnvFile"),
  "publish-oss-release.mjs 须提供 .env 解析（publish:feed 复用同一实现）",
);

// ── 5. 文档接线：runbook 记录一键命令 ─────────────────────────────
const runbook = read("docs/feed-operations-runbook.md");
assert.ok(runbook.includes("npm run publish:feed"), "runbook 须记录 npm run publish:feed");
assert.ok(
  runbook.includes("scripts/publish-online-feed.mjs"),
  "runbook 须指向 publish-online-feed.mjs 脚本",
);
assert.ok(runbook.includes(".env.example"), "runbook 须指向仓库根 .env.example 模板");

console.log("publish-online-feed checks OK");
