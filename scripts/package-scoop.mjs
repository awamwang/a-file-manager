// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 从 GitHub Release 的 NSIS 资产摘要生成自建 Scoop bucket 的 manifest。
 * 写入 awamwang/scoop-bucket 由 release.yml 的 publish-scoop-bucket job 完成。
 *
 * 用法：
 *   node scripts/package-scoop.mjs --version 0.5.0 --sha256 <64 hex>
 *   node scripts/package-scoop.mjs --version 0.5.0 --sha256 <64 hex> --out dist/release/scoop/a-file-manager.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/awamwang/a-file-manager";
const HOMEPAGE = "https://software.awam.wang/a-file-manager/";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--version") out.version = argv[++i];
    else if (a === "--sha256") out.sha256 = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = String(args.version || "").replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`非法版本号: ${args.version}`);
  const sha = String(args.sha256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error(`sha256 需为 64 位十六进制: ${args.sha256}`);

  const manifest = {
    version,
    description: "Dual-pane file manager with persistent workspaces, virtual filesystems and one-click AI agent setup.",
    homepage: HOMEPAGE,
    license: "GPL-3.0-or-later",
    architecture: {
      "64bit": {
        url: `${REPO}/releases/download/v${version}/A.File.Manager_${version}_x64-setup.exe#/dl.7z`,
        hash: sha,
      },
    },
    installer: {
      script: [
        'Remove-Item "$dir\\`$PLUGINSDIR", "$dir\\`$TEMP" -Recurse -Force -ErrorAction SilentlyContinue',
      ],
    },
    shortcuts: [["a-file-manager.exe", "A File Manager"]],
    checkver: { github: REPO },
    autoupdate: {
      architecture: {
        "64bit": {
          url: `${REPO}/releases/download/v$version/A.File.Manager_$version_x64-setup.exe#/dl.7z`,
        },
      },
    },
  };

  const rel = args.out || join("dist", "release", "scoop", "a-file-manager.json");
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(manifest, null, 4)}\n`, "utf8");
  console.log(`Scoop manifest → ${rel} (${version}, sha256=${sha.slice(0, 12)}…)`);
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
