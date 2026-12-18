// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 一条命令发布线上扩展 Feed（OSS 私有桶 + api.awam.wang 签名路由）。
 *
 * 把 docs/feed-operations-runbook.md §3 的手工步骤收敛成可重复执行的脚本：
 *   1) 构建扩展页面（scripts/build-pack-ui.mjs）
 *   2) 从 upstream 工作树产包 + manifest（build_pack_feed.py publish-feed，来源闸门默认全开）
 *   3) 直传 OSS：先传 packs/*.zip，**最后**传 manifest.json（顺序反了会有一小段
 *      「清单已更新但包还没到」的窗口）
 *   4) 线上校验：check-online-feed 抓线上 manifest 校验结构 / allow-list / 包齐全，
 *      并核对线上 sha256 与本次产出一致
 *
 * 线上目标（manifestUrl / OSS 前缀 / 期望 pack 清单）全部从
 * scripts/online-feed-config.mjs 的 ONLINE_FEED 单一常量推导，不在本脚本硬编码。
 * OSS 上传复用 publish-oss-release.mjs 的 V1 签名实现，不依赖 ossutil。
 *
 * Usage:
 *   npm run publish:feed
 *   npm run publish:feed -- --dry-run                 # 构建 + 打印上传计划，不联网
 *   npm run publish:feed -- --skip-build --out dist/afm-feed
 *   npm run publish:feed -- --packs ditto --allow-partial   # 只发单包（慎用）
 *
 * 环境变量：OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_BUCKET / OSS_ENDPOINT
 * （已在进程环境里的优先；缺的自动从仓库根 `.env.local`（gitignored）补齐，无需手工 source）
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ONLINE_FEED } from "./online-feed-config.mjs";
import {
  headObject,
  md5Of,
  putObject,
  readCreds,
  verifyUpload,
} from "./publish-oss-release.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = "dist/afm-feed";
// 线上包随依赖可达数十 MB，默认 60s 上传超时不够稳，这里放宽到 10 分钟。
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** manifestUrl（.../manifest.json）→ 上传基址（去掉末尾 /manifest.json）。 */
export function feedBaseUrlFromManifestUrl(manifestUrl) {
  const trimmed = String(manifestUrl ?? "").trim().replace(/\/+$/, "");
  if (!/\/manifest\.json$/.test(trimmed)) {
    throw new Error(`manifestUrl 须以 /manifest.json 结尾：${manifestUrl}`);
  }
  return trimmed.slice(0, -"/manifest.json".length);
}

/** 从签名路由 URL 的 ?key=.../manifest.json 推导 OSS 对象前缀（如 releases/a-file-manager/feed）。 */
export function feedOssPrefixFromManifestUrl(manifestUrl) {
  let parsed;
  try {
    parsed = new URL(manifestUrl);
  } catch {
    return "";
  }
  const key = parsed.searchParams.get("key");
  if (!key) return "";
  const cleaned = key.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!cleaned.endsWith("/manifest.json")) return "";
  return cleaned.slice(0, -"/manifest.json".length);
}

/** 校验本地刚产出的 manifest 是否可发布；返回问题列表（空 = 通过）。 */
export function validateFeedManifest(
  manifest,
  { expectedPackIds = [], schema = ONLINE_FEED.schema, allowPartial = false } = {},
) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return ["manifest 不是对象"];
  }
  const problems = [];
  if (manifest.schema !== schema) {
    problems.push(`schema=${manifest.schema}，期望 ${schema}`);
  }
  const entries = Array.isArray(manifest.entries) ? manifest.entries : [];
  if (entries.length > 0) {
    problems.push(
      `manifest.entries 非空（${entries.length} 条）：本脚本只发布 packs，不处理 onefile 资产`,
    );
  }
  const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
  if (packs.length === 0) problems.push("packs[] 为空");
  const seen = new Set();
  for (const [i, p] of packs.entries()) {
    const tag = `packs[${i}] (${p?.packId ?? "?"})`;
    if (!p || typeof p !== "object") {
      problems.push(`${tag} 非对象`);
      continue;
    }
    for (const f of ["packId", "name", "version", "installUrl", "sha256"]) {
      if (!String(p[f] ?? "").trim()) problems.push(`${tag} 缺必填字段 ${f}`);
    }
    if (p.sha256 && !/^[0-9a-fA-F]{64}$/.test(String(p.sha256))) {
      problems.push(`${tag} sha256 非 64 位十六进制`);
    }
    if (p.packId) {
      if (seen.has(p.packId)) problems.push(`${tag} packId 重复`);
      seen.add(p.packId);
    }
  }
  if (!allowPartial) {
    for (const id of expectedPackIds) {
      if (!seen.has(id)) {
        problems.push(`manifest 缺预期 pack：${id}（确要只发部分包加 --allow-partial）`);
      }
    }
  }
  return problems;
}

/**
 * 上传计划（顺序即安全边界）：先全部 pack zip，最后才是 manifest.json。
 * 任一 pack 上传失败都不会动线上清单，旧 manifest 继续指向旧包。
 */
export function buildFeedUploadPlan({ manifest, outDir, ossPrefix }) {
  const prefix = String(ossPrefix).replace(/^\/+|\/+$/g, "");
  if (!prefix) throw new Error("ossPrefix 为空");
  const packs = Array.isArray(manifest?.packs) ? manifest.packs : [];
  const plan = packs.map((p) => ({
    kind: "pack",
    packId: p.packId,
    key: `${prefix}/packs/${p.packId}.zip`,
    filePath: join(outDir, "packs", `${p.packId}.zip`),
  }));
  plan.push({
    kind: "manifest",
    key: `${prefix}/manifest.json`,
    filePath: join(outDir, "manifest.json"),
  });
  return plan;
}

/** 本地文件 SHA-256（用于核对 zip 与 manifest 的一致性）。 */
export function sha256Of(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/** 解析 KEY=VALUE 形式的 .env 文本（忽略空行/注释，支持 export 前缀与成对引号；值可含空格）。 */
export function parseEnvFile(content) {
  const out = {};
  for (const rawLine of String(content ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

/** 用仓库根 `.env.local`（gitignored）补齐尚未设置的环境变量；返回实际载入的键名。 */
export function loadLocalEnvFile(filePath = join(root, ".env.local")) {
  if (!existsSync(filePath)) return [];
  const parsed = parseEnvFile(readFileSync(filePath, "utf8"));
  const loaded = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (!value) continue;
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}

/** 本地 vs 线上 manifest：找出内容变了（sha256 不同）但版本号没升的包（客户端按版本号判更新）。 */
export function findSameVersionContentChanges(localPacks, remotePacks) {
  const remoteById = new Map(
    (Array.isArray(remotePacks) ? remotePacks : []).map((p) => [p?.packId, p]),
  );
  const warnings = [];
  for (const p of Array.isArray(localPacks) ? localPacks : []) {
    const r = remoteById.get(p?.packId);
    if (!r) continue;
    const shaChanged =
      String(r.sha256 ?? "").toLowerCase() !== String(p.sha256 ?? "").toLowerCase();
    if (shaChanged && String(r.version ?? "") === String(p.version ?? "")) {
      warnings.push(`${p.packId}: 内容已变（sha256 不同）但版本号仍是 ${p.version}`);
    }
  }
  return warnings;
}

function printHelp() {
  console.log(`用法: node scripts/publish-online-feed.mjs [options]

  --out <dir>            构建产物目录（默认 ${DEFAULT_OUT}）
  --packs <a,b>          传给 publish-feed 的 pack 列表（默认全部四个）
  --skip-build-ui        跳过 build:pack-ui（页面已构建时）
  --skip-build           跳过构建，直接上传 --out 里已有的产物
  --no-deps              不给 publish-feed 传 --with-deps（不随包预装依赖）
  --dry-run              构建 + 打印上传计划，不上传、不联网校验
  --skip-upload          只构建，不上传
  --no-verify            上传后跳过线上校验
  --allow-dirty          透传 publish-feed 的来源逃生舱（不推荐）
  --allow-stale          同上
  --allow-unpushed       同上
  --allow-partial        允许 manifest 不齐四个预期 pack（只发单包时用，慎用）
  --oss-prefix <prefix>  覆盖 OSS 对象前缀（默认从 ONLINE_FEED.manifestUrl 推导）
  --base-feed-url <url>  覆盖 manifest 里的下载 URL 基址（默认同源推导）
  --manifest-url <url>   覆盖校验目标（默认 ONLINE_FEED.manifestUrl）
  --python <exe>         publish-feed 用的 Python（默认 AFM_PYTHON 或 python3/python）
  -h, --help             显示本帮助`);
}

export function parseArgs(argv) {
  const opts = {
    out: DEFAULT_OUT,
    packs: "",
    skipBuildUi: false,
    skipBuild: false,
    withDeps: true,
    dryRun: false,
    skipUpload: false,
    verify: true,
    allowDirty: false,
    allowStale: false,
    allowUnpushed: false,
    allowPartial: false,
    ossPrefix: "",
    baseFeedUrl: "",
    manifestUrl: "",
    python: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`参数 ${a} 缺少值`);
      return v;
    };
    switch (a) {
      case "--out":
        opts.out = next();
        break;
      case "--packs":
        opts.packs = next();
        break;
      case "--skip-build-ui":
        opts.skipBuildUi = true;
        break;
      case "--skip-build":
        opts.skipBuild = true;
        break;
      case "--no-deps":
        opts.withDeps = false;
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--skip-upload":
        opts.skipUpload = true;
        break;
      case "--no-verify":
        opts.verify = false;
        break;
      case "--allow-dirty":
        opts.allowDirty = true;
        break;
      case "--allow-stale":
        opts.allowStale = true;
        break;
      case "--allow-unpushed":
        opts.allowUnpushed = true;
        break;
      case "--allow-partial":
        opts.allowPartial = true;
        break;
      case "--oss-prefix":
        opts.ossPrefix = next();
        break;
      case "--base-feed-url":
        opts.baseFeedUrl = next();
        break;
      case "--manifest-url":
        opts.manifestUrl = next();
        break;
      case "--python":
        opts.python = next();
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数: ${a}（--help 查看用法）`);
    }
  }
  return opts;
}

function runStep(label, cmd, args) {
  console.log(`\n=== ${label} ===`);
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (res.error) throw new Error(`${label} 启动失败: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${label} 失败（退出码 ${res.status}）`);
}

function resolvePython(explicit) {
  if (explicit) return explicit;
  if (process.env.AFM_PYTHON) return process.env.AFM_PYTHON;
  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  for (const cand of candidates) {
    const r = spawnSync(cand, ["--version"], { encoding: "utf8" });
    if (!r.error && r.status === 0) return cand;
  }
  throw new Error("找不到可用的 Python 解释器（用 --python 或 AFM_PYTHON 指定）");
}

/** 远端对象是否已与本地产物一致（大小 + ETag/MD5）。用于重复发布时省掉重复上传。 */
async function remoteMatches(creds, key, filePath) {
  try {
    const head = await headObject({ creds, key });
    if (head.status !== 200) return false;
    if (head.size !== statSync(filePath).size) return false;
    const etag = String(head.etag ?? "").toLowerCase();
    if (!etag || etag.includes("-")) return false; // 分段上传形态，无法直接比 MD5
    return etag === md5Of(filePath).toLowerCase();
  } catch {
    return false;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const envLoaded = loadLocalEnvFile();
  if (envLoaded.length) {
    console.log(`[env] 已从 .env.local 补齐 ${envLoaded.length} 个环境变量`);
  }

  const manifestUrl = opts.manifestUrl || process.env.AFM_ONLINE_FEED_URL || ONLINE_FEED.manifestUrl;
  const baseFeedUrl = opts.baseFeedUrl || feedBaseUrlFromManifestUrl(manifestUrl);
  const ossPrefix = opts.ossPrefix || feedOssPrefixFromManifestUrl(manifestUrl);
  if (!ossPrefix) {
    throw new Error(
      "无法从 manifestUrl 推导 OSS 前缀（URL 须带 ?key=.../manifest.json），请用 --oss-prefix 指定",
    );
  }
  const outDir = resolve(root, opts.out);

  if (!opts.skipBuild) {
    if (!opts.skipBuildUi) {
      runStep("构建扩展页面（build:pack-ui）", process.execPath, [
        join(root, "scripts", "build-pack-ui.mjs"),
      ]);
    }
    // 清掉上次产物，避免旧 manifest / 旧 pack zip 混进本次结果。
    rmSync(join(outDir, "manifest.json"), { force: true });
    rmSync(join(outDir, "packs"), { recursive: true, force: true });
    rmSync(join(outDir, ".feed-src.json"), { force: true });

    const buildArgs = [
      join(root, "scripts", "build_pack_feed.py"),
      "publish-feed",
      "--out",
      outDir,
      "--base-feed-url",
      baseFeedUrl,
      "--url-layout",
      "subdir",
    ];
    if (opts.packs.trim()) buildArgs.push("--packs", opts.packs.trim());
    if (opts.withDeps) buildArgs.push("--with-deps");
    if (opts.allowDirty) buildArgs.push("--allow-dirty");
    if (opts.allowStale) buildArgs.push("--allow-stale");
    if (opts.allowUnpushed) buildArgs.push("--allow-unpushed");
    runStep("打包线上 feed（publish-feed）", resolvePython(opts.python), buildArgs);
  }

  const manifestPath = join(outDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`找不到 ${manifestPath}（先去掉 --skip-build，或先跑 publish-feed）`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  const problems = validateFeedManifest(manifest, {
    expectedPackIds: ONLINE_FEED.expectedPackIds,
    allowPartial: opts.allowPartial,
  });
  if (problems.length) {
    throw new Error(`manifest 校验未通过：\n  - ${problems.join("\n  - ")}`);
  }

  // 本地一致性：zip 存在且 sha256 与 manifest 逐字一致（防「旧 zip 配新 manifest」）。
  for (const p of manifest.packs) {
    const zipPath = join(outDir, "packs", `${p.packId}.zip`);
    if (!existsSync(zipPath)) throw new Error(`manifest 引用的包不存在: ${zipPath}`);
    const actual = sha256Of(zipPath);
    if (actual.toLowerCase() !== String(p.sha256).toLowerCase()) {
      throw new Error(
        `${p.packId}.zip sha256 与 manifest 不一致（manifest=${p.sha256}, 实际=${actual}）`,
      );
    }
  }

  const plan = buildFeedUploadPlan({ manifest, outDir, ossPrefix });
  console.log(`\n=== 上传计划（前缀 ${ossPrefix}，共 ${plan.length} 个对象，manifest 最后传）===`);
  for (const item of plan) {
    const label = item.kind === "pack" ? item.packId : "manifest";
    console.log(`  ${label} → ${item.key} (${statSync(item.filePath).size} bytes)`);
  }

  if (opts.dryRun) {
    console.log("\n[dry-run] 未上传任何对象，未做线上校验。");
    return;
  }
  if (opts.skipUpload) {
    console.log(`\n[skip-upload] 已跳过上传（产物在 ${outDir}）。`);
    return;
  }

  // 版本号护栏：客户端按「已装版本 !== feed 版本」判更新；内容变了但版本号没升会被静默忽略。
  // 线上清单不可达不阻塞发布（上传阶段的网络错误会自己暴露）。
  try {
    const res = await fetch(manifestUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const remote = await res.json();
      const warnings = findSameVersionContentChanges(manifest.packs, remote?.packs);
      if (warnings.length) {
        console.warn("\n⚠️ 以下包内容已变但版本号未升（已安装同版本的用户不会收到更新提示）：");
        for (const w of warnings) console.warn(`  - ${w}`);
        console.warn("  请先升 packs/<id>/pack.json 的 version 再发布。");
      }
    }
  } catch {
    // ignore
  }

  const creds = readCreds();
  console.log(`\n=== 上传 OSS（bucket=${creds.bucket} endpoint=${creds.endpoint}）===`);
  for (const item of plan) {
    if (await remoteMatches(creds, item.key, item.filePath)) {
      console.log(`= 已是最新，跳过上传: ${item.key}`);
      continue;
    }
    // 超时放宽：大包上传可能远超默认 60s。
    await putObject({ creds, key: item.key, filePath: item.filePath, timeoutMs: UPLOAD_TIMEOUT_MS });
    await verifyUpload(creds, item.key, item.filePath);
    console.log(`↑ 已上传: ${item.key}`);
  }

  if (!opts.verify) {
    console.log("\n[no-verify] 跳过线上校验。");
    return;
  }

  console.log("\n=== 线上校验（check-online-feed）===");
  const { runCheck } = await import("./check-online-feed.mjs");
  const result = await runCheck({ manifestUrl });
  if (!result.ok) {
    throw new Error(`线上 feed 校验未通过：\n  - ${result.failures.join("\n  - ")}`);
  }
  // 线上拉回的 sha256 必须等于本次本地 manifest（防签名路由/缓存拿到旧清单）。
  const localById = new Map(manifest.packs.map((p) => [p.packId, String(p.sha256).toLowerCase()]));
  for (const p of result.packs) {
    const expected = localById.get(p.packId);
    if (expected && String(p.sha256).toLowerCase() !== expected) {
      throw new Error(
        `线上 packs[${p.packId}].sha256 与本次产物不一致（线上=${p.sha256}, 本地=${expected}）`,
      );
    }
  }
  console.log(
    `\n完成：线上 feed 已更新（${manifest.packs.length} 个包，前缀 ${ossPrefix}）。`,
  );
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
