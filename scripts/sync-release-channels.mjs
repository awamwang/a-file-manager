// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 发版时把新版本写入 packaging/release-channels.json。
 * 该文件是 awam-software/scripts/sync-release-channels.mjs 的单一事实源，
 * 站点产品 JSON 的 installMethods / versions 由那边的命令再生。
 *
 * 用法：
 *   node scripts/sync-release-channels.mjs --version 0.5.0
 *   node scripts/sync-release-channels.mjs --version 0.5.0 --published-at 2026-11-29T...Z --dry-run
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = join(root, "packaging", "release-channels.json");

function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--version") out.version = argv[++i];
    else if (a === "--published-at") out.publishedAt = argv[++i];
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function normalizeVersion(raw) {
  const v = String(raw || "").trim().replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v)) {
    throw new Error(`非法版本号: ${raw}`);
  }
  return v;
}

function isPrerelease(version) {
  return /[-+]/.test(version);
}

function buildRelease(cfg, version, publishedAt) {
  const repoUrl = String(cfg.identity?.sourceRepoUrl || "https://github.com/awamwang/a-file-manager").replace(/\/$/, "");
  const tagUrl = `${repoUrl}/releases/tag/v${version}`;
  const template = cfg.releases?.find((r) => r.channel === "stable") ?? cfg.releases?.[0];
  const assets = template?.assets ?? [
    { platform: "windows", downloadSources: [{ type: "github", url: tagUrl, primary: true }] },
    { platform: "macos", downloadSources: [{ type: "github", url: tagUrl, primary: true }] },
  ];
  const nextAssets = assets.map((asset) => ({
    ...asset,
    downloadSources: (asset.downloadSources ?? []).map((source) => ({
      ...source,
      url: tagUrl,
    })),
  }));
  return {
    version,
    channel: isPrerelease(version) ? "beta" : "stable",
    publishedAt,
    assets: nextAssets,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = normalizeVersion(args.version);
  const publishedAt = args.publishedAt || new Date().toISOString();
  const before = readFileSync(CONFIG, "utf8");
  const cfg = JSON.parse(before);

  const existing = (cfg.releases ?? []).find((r) => r.version === version);
  if (existing) {
    existing.publishedAt = publishedAt;
    console.log(`版本 ${version} 已存在，仅刷新 publishedAt`);
  } else {
    cfg.releases = [buildRelease(cfg, version, publishedAt), ...(cfg.releases ?? [])];
    console.log(`已加入版本 ${version}（${isPrerelease(version) ? "beta" : "stable"}）`);
  }

  const after = `${JSON.stringify(cfg, null, 2)}\n`;
  const changed = before !== after;
  console.log(`配置：${CONFIG}`);
  console.log(`变更：${changed ? "有" : "无（已是最新）"}`);
  if (args.dryRun) {
    console.log("\n[dry-run] 未写盘。");
    return;
  }
  if (changed) {
    writeFileSync(CONFIG, after, "utf8");
    console.log("已写回 release-channels.json");
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}
