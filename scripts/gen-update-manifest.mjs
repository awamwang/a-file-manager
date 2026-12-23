// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 生成应用自更新的更新清单（latest.json）并签名。见 ADR 0035。
 *
 * 清单是 Tauri 官方 `latest.json` 的**超集**：
 *   - 官方字段原样保留（`version` / `notes` / `pub_date` / `platforms.<target>.{signature,url}`），
 *     其中 `platforms` 段描述**主线版**——官方插件若被启用，读到的就是主线版，语义自洽。
 *   - 每个平台条目多出 `sha256` / `size` / `sources[]`：`sources[]` 是本项目的核心扩展，
 *     列出同一份包在多个 Release Host 上的取法，客户端据此做「优选源」（ADR 0035 §3）。
 *   - 顶层 `lite.platforms` 描述精简版；与主线版是两个包、两个身份，互不为升级路径。
 *
 * 签名分两层：
 *   - 安装包：每个可自装的包都产出 `<asset>.minisig`，其 base64 签名写进 `signature` 字段。
 *   - 清单：`latest.json` 本身由 minisign 签成 `latest.json.minisig`。清单不可信 = 可导向任意
 *     可执行文件，所以清单必须签，包只需清单内的 `sha256` 约束。
 *
 * macOS 条目只带下载链接、不带 `signature`：一期不做 macOS 应用内替换（ad-hoc 签名撞 Gatekeeper），
 * 带了签名字段反而会让人误以为支持。
 *
 * Usage:
 *   node scripts/gen-update-manifest.mjs --version 0.4.0 --key-file ~/.keys/afm-update.key
 *   node scripts/gen-update-manifest.mjs --version 0.4.0 --dry-run
 *   node scripts/gen-update-manifest.mjs --version 0.4.0 --assets-dir dist/release \
 *     --release-url https://github.com/awamwang/a-file-manager/releases/download/v0.4.0 \
 *     --oss-api https://api.awam.wang
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  APP_FLAVORS,
  dmgAssetName,
  nsisAssetName,
  releaseDistDir,
  repoRoot,
} from "./release-assets.mjs";
import { normalizeVersion } from "./sync-version.mjs";

export const PRODUCT_ID = "a-file-manager";
export const MANIFEST_SCHEMA = 1;
export const GITHUB_RELEASE_BASE = "https://github.com/awamwang/a-file-manager/releases";
export const DEFAULT_OSS_API = "https://api.awam.wang";
export const OSS_PATH_PREFIX = "releases";
/** EdgeOne 全球加速镜像域名（回源 GitHub Release，不含中国大陆节点）。见 ADR 0035 后续。 */
export const EDGEONE_DOWNLOAD_HOST = "dl.awam.wang";

/** 内部 flavor → 面向用户的清单键。主线版占官方 `platforms`，精简版在 `lite.platforms`。 */
const FLAVOR_LAYOUT = { ai: "mainline", core: "lite" };

/** 平台键：Windows 只有 x64（与 NSIS 产物一致）；macOS 两个原生架构。 */
const MAC_TARGETS = [
  { key: "darwin-aarch64", arch: "aarch64" },
  { key: "darwin-x86_64", arch: "x64" },
];
const WINDOWS_TARGET = "windows-x86_64";

/** 用于自更新安装的目标：只有 Windows 具备自装能力。 */
export const AUTO_INSTALL_TARGETS = [WINDOWS_TARGET];

export function channelForVersion(version) {
  return String(version).includes("-") ? "beta" : "stable";
}

/**
 * 由版本号推导「这个清单应当包含哪些目标、每个目标对应哪个资产文件名」。
 * 纯函数：不碰文件系统，供测试与打包脚本共用。
 */
export function expectedTargets(version) {
  const rows = [];
  for (const flavor of APP_FLAVORS) {
    rows.push({
      flavor,
      layout: FLAVOR_LAYOUT[flavor],
      target: WINDOWS_TARGET,
      fileName: nsisAssetName(version, flavor),
      platform: "windows",
      autoInstall: true,
    });
  }
  for (const flavor of APP_FLAVORS) {
    for (const { key, arch } of MAC_TARGETS) {
      rows.push({
        flavor,
        layout: FLAVOR_LAYOUT[flavor],
        target: key,
        fileName: dmgAssetName(version, flavor, arch),
        platform: "macos",
        autoInstall: false,
      });
    }
  }
  return rows;
}

/** OSS 侧的取法：走 api 的签名路由，桶是私有的，清单里不能出现裸对象地址。 */
export function ossObjectKey(version, fileName) {
  return `${OSS_PATH_PREFIX}/${PRODUCT_ID}/${version}/${fileName}`;
}

export function ossSourceUrl(ossApi, version, fileName) {
  const key = encodeURIComponent(ossObjectKey(version, fileName));
  return `${String(ossApi).replace(/\/+$/, "")}/updates/${PRODUCT_ID}/url?key=${key}`;
}

export function githubSourceUrl(releaseUrl, fileName) {
  return `${String(releaseUrl).replace(/\/+$/, "")}/${encodeURIComponent(fileName)}`;
}

/**
 * EdgeOne 源的取法：把 GitHub Release 的下载路径换到加速域名下。
 * EdgeOne CNAME 接入、回源 HOST=github.com，所以路径与 GitHub 一字不差，
 * 下载到的仍是同一份包（清单 sha256 原样约束）。不参与清单探测，只作下载兜底。
 */
export function edgeoneSourceUrl(releaseUrl, fileName) {
  const gh = new URL(githubSourceUrl(releaseUrl, fileName));
  return `https://${EDGEONE_DOWNLOAD_HOST}${gh.pathname}`;
}

/**
 * 组装清单。`files` 是已存在的资产（含 sha256/size），缺失的目标直接跳过——
 * 部分包重建（例如只出 Windows）时仍然能得到一个可用的清单。
 *
 * @param {{
 *   version: string, releaseUrl: string, ossApi: string, notes?: string,
 *   notesUrl?: string, pubDate?: string,
 *   recommended?: boolean, recommendedNotes?: string,
 *   files: { fileName: string, sha256: string, size: number, signature?: string }[]
 * }} input
 */
export function buildUpdateManifest(input) {
  const version = normalizeVersion(input.version);
  const releaseUrl = input.releaseUrl || `${GITHUB_RELEASE_BASE}/download/v${version}`;
  const ossApi = input.ossApi || DEFAULT_OSS_API;
  const byName = new Map(input.files.map((f) => [f.fileName, f]));

  /** @type {Record<string, Record<string, object>>} */
  const platforms = {};
  const litePlatforms = {};

  for (const row of expectedTargets(version)) {
    const file = byName.get(row.fileName);
    if (!file) continue;
    const sources = [
      {
        host: "github",
        url: githubSourceUrl(releaseUrl, row.fileName),
        sha256: file.sha256,
        size: file.size,
      },
      {
        host: "oss",
        url: ossSourceUrl(ossApi, version, row.fileName),
        sha256: file.sha256,
        size: file.size,
        objectKey: ossObjectKey(version, row.fileName),
      },
      {
        host: "edgeone",
        url: edgeoneSourceUrl(releaseUrl, row.fileName),
        sha256: file.sha256,
        size: file.size,
      },
    ];

    const entry = {
      url: sources[0].url,
      sha256: file.sha256,
      size: file.size,
      sources,
    };
    // 只有能自装的目标才带 minisign 签名，避免把「仅提示」的平台伪装成可自动更新。
    if (row.autoInstall) {
      if (!file.signature) {
        throw new Error(`${row.target}/${row.layout}: 缺少 minisign 签名（${row.fileName}）`);
      }
      entry.signature = file.signature;
    }

    const bucket = row.layout === "lite" ? litePlatforms : platforms;
    bucket[row.target] = entry;
  }

  const manifest = {
    schema: MANIFEST_SCHEMA,
    product: PRODUCT_ID,
    channel: channelForVersion(version),
    version,
    pub_date: input.pubDate || new Date().toISOString(),
    notes: input.notes ?? "",
    notes_url: input.notesUrl || `${GITHUB_RELEASE_BASE}/tag/v${version}`,
    platforms,
  };
  if (Object.keys(litePlatforms).length > 0) {
    manifest.lite = { platforms: litePlatforms };
  }
  // 推荐升级（右下角主动弹框）是发布级开关：默认不写这两项，客户端据此保持静默。
  // 说明留空时客户端会用默认提示词「推荐升级 xx 版本」，清单不必替它填。
  if (input.recommended) {
    manifest.recommended = true;
    const recommendedNotes = String(input.recommendedNotes ?? "").trim();
    if (recommendedNotes) manifest.recommendedNotes = recommendedNotes;
  }
  return manifest;
}

/** 自装目标必须齐备：少一个就等于那条线的用户永远升不了级。 */
export function assertAutoInstallTargets(manifest, required = AUTO_INSTALL_TARGETS) {
  const missing = required.filter((t) => !manifest.platforms?.[t]?.signature);
  if (missing.length > 0) {
    throw new Error(`清单缺少可自装目标: ${missing.join(", ")}`);
  }
  return true;
}

export function sha256File(path) {
  const hash = createHash("sha256");
  return new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

/**
 * 用 minisign 签一个文件，返回签名文件内容。密码走 stdin（空口令也要给一个换行），
 * 避免把密钥口令写进命令行被进程列表看到。
 *
 * 可执行文件优先取 `AFM_MINISIGN_BIN`：CI 里 minisign 是现下的，靠 PATH 找不稳
 * （Windows 上 GITHUB_PATH 写进去的目录要下一条命令才认，挑错架构时还会只报
 * `spawnSync minisign UNKNOWN`，看不出根因）。
 */
export function minisignSign(
  filePath,
  keyFile,
  trustedComment,
  password = "",
  bin = process.env.AFM_MINISIGN_BIN || "minisign",
) {
  const args = ["-S", "-s", keyFile, "-m", filePath];
  if (trustedComment) args.push("-t", trustedComment);
  const r = spawnSync(bin, args, {
    input: `${password}\n`,
    encoding: "utf8",
  });
  if (r.error) {
    throw new Error(
      `调用 minisign 失败（${r.error.message}）：需要在本机/CI 安装 minisign 0.11+，或用 AFM_MINISIGN_BIN 指到可执行文件`,
    );
  }
  if (r.status !== 0) {
    throw new Error(`minisign 签名失败(${r.status}): ${(r.stderr || r.stdout || "").trim()}`);
  }
  const sigPath = `${filePath}.minisig`;
  if (!existsSync(sigPath)) {
    throw new Error(`minisign 未产出签名文件: ${sigPath}`);
  }
  return readFileSync(sigPath, "utf8");
}

/** minisign 签名文件的第 2 行是 base64 签名体，正是 Tauri `signature` 字段要的东西。 */
export function signatureBody(minisigText) {
  const lines = String(minisigText).split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error("minisign 签名文件格式异常（缺签名行）");
  return lines[1].trim();
}

function parseArgs(argv) {
  const out = {
    version: null,
    assetsDir: null,
    out: null,
    releaseUrl: "",
    ossApi: DEFAULT_OSS_API,
    notes: null,
    notesFile: null,
    pubDate: null,
    recommended: false,
    recommendedNotes: "",
    keyFile: process.env.AFM_MINISIGN_KEY_FILE || "",
    password: process.env.AFM_MINISIGN_PASSWORD || "",
    dryRun: false,
    sign: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--no-sign") out.sign = false;
    else if (a === "--version" || a === "-v") out.version = argv[++i];
    else if (a === "--assets-dir") out.assetsDir = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--release-url") out.releaseUrl = argv[++i];
    else if (a === "--oss-api") out.ossApi = argv[++i];
    else if (a === "--notes") out.notes = argv[++i];
    else if (a === "--notes-file") out.notesFile = argv[++i];
    else if (a === "--pub-date") out.pubDate = argv[++i];
    else if (a === "--recommended") out.recommended = true;
    else if (a === "--recommended-notes") out.recommendedNotes = argv[++i] ?? "";
    else if (a === "--key-file") out.keyFile = argv[++i];
    else if (a === "--key-password") out.password = argv[++i];
    else if (!a.startsWith("-") && !out.version) out.version = a;
    else if (a.startsWith("-")) throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function currentVersion() {
  return normalizeVersion(JSON.parse(readFileSync(join(repoRoot(), "package.json"), "utf8")).version);
}

async function collectFiles(dir, version, opts) {
  const rows = expectedTargets(version);
  const files = [];
  const missing = [];
  for (const row of rows) {
    const abs = join(dir, row.fileName);
    if (!existsSync(abs)) {
      missing.push(row);
      continue;
    }
    const sha256 = await sha256File(abs);
    const size = statSync(abs).size;
    let signature;
    if (opts.sign) {
      if (!opts.keyFile) {
        throw new Error(
          `${basename(abs)} 需要签名，但没有密钥：给 --key-file 或设 AFM_MINISIGN_KEY_FILE`,
        );
      }
      const text = minisignSign(abs, opts.keyFile, `afm ${PRODUCT_ID} ${version} ${row.fileName}`, opts.password);
      signature = signatureBody(text);
    }
    files.push({ fileName: row.fileName, sha256, size, signature });
  }
  if (missing.length > 0) {
    const names = missing.map((m) => `${m.flavor}/${m.target}`).join(", ");
    console.warn(`[update-manifest] 跳过缺失资产: ${names}`);
  }
  return files;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const version = normalizeVersion(opts.version || currentVersion());
  const dir = opts.assetsDir ? resolve(opts.assetsDir) : releaseDistDir();
  const outPath = opts.out ? resolve(opts.out) : join(dir, "latest.json");
  const notes = opts.notesFile
    ? readFileSync(resolve(opts.notesFile), "utf8").trim()
    : opts.notes ?? "";

  if (!existsSync(dir)) {
    throw new Error(`资产目录不存在: ${dir}（先跑 npm run build:release-artifacts）`);
  }

  const files = await collectFiles(dir, version, opts);
  const manifest = buildUpdateManifest({
    version,
    releaseUrl: opts.releaseUrl,
    ossApi: opts.ossApi,
    notes,
    pubDate: opts.pubDate || undefined,
    recommended: opts.recommended,
    recommendedNotes: opts.recommendedNotes,
    files,
  });
  assertAutoInstallTargets(manifest);

  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  console.log(
    `[update-manifest] v${manifest.version} (${manifest.channel}) 主线 ${Object.keys(manifest.platforms).length} 个目标` +
      (manifest.lite ? ` · 精简 ${Object.keys(manifest.lite.platforms).length} 个目标` : ""),
  );

  if (opts.dryRun) {
    console.log(text);
    return;
  }

  writeFileSync(outPath, text);
  console.log(`清单已写入 ${outPath}`);

  if (opts.sign) {
    if (!opts.keyFile) throw new Error("签清单需要 --key-file");
    const sig = minisignSign(outPath, opts.keyFile, `afm manifest ${PRODUCT_ID} v${version}`, opts.password);
    writeFileSync(`${outPath}.minisig`, sig);
    console.log(`签名已写入 ${outPath}.minisig`);
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
