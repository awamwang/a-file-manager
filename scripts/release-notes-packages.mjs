// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Release notes 的「Packages」段：平台 × 版本的下载矩阵。
 *
 * 为什么要有这个文件而不是在 release.yml 里拼 echo：
 *
 * 1. GitHub 的 Release 资产列表**固定按文件名字母序**排列，客户端与网页同序，
 *    官方既没有排序 API 也没有界面开关（拿本仓库 v0.3.0 / v0.5.0-beta.2 / v0.5.0
 *    三个 Release 比对过：created_at 非单调，name 严格字典序）。字母序的后果是
 *    `..._aarch64-lite.dmg` 排在 `..._aarch64.dmg` 前面——精简版会跑到主线版上面，
 *    而 macOS 又整体排在 Windows 前面。文件名改成数字前缀能硬掰顺序，但会污染
 *    下载名，并且要同步 update manifest / winget / scoop / Homebrew cask 的全部 URL。
 *    所以顺序只能落在 notes 里：这张表就是官方推荐顺序，Windows → macOS → Linux，
 *    主线版 → 精简版，附属脚本与 Feature Pack 恒在最后。
 * 2. 放进一个纯函数后，`check-multi-pack-release.mjs` 可以真渲染一遍再断言顺序、
 *    链接与资产名，而不是在 YAML 里 grep 字符串（21040e8 就是这么埋了个红项）。
 *
 * 命名一律来自 release-assets.mjs（ADR 0024：`ai` = 主线版占素名 / `core` = `-lite`）。
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appImageAssetName,
  appZipAssetName,
  debAssetName,
  dmgAssetName,
  nsisAssetName,
} from "./release-assets.mjs";

/**
 * 渲染 Packages 段（含表头与「附属文件」小节），以换行结尾。
 *
 * @param {{ version: string, repo: string, tag: string }} opts
 *   repo 为 `owner/name`；tag 用于拼 releases/download 直链。
 */
export function renderPackagesSection({ version, repo, tag }) {
  if (!version) throw new Error("renderPackagesSection: 缺少 version");
  if (!repo || !repo.includes("/")) throw new Error("renderPackagesSection: repo 需为 owner/name");
  if (!tag) throw new Error("renderPackagesSection: 缺少 tag");

  const base = `https://github.com/${repo}/releases/download/${tag}`;
  const link = (name) => `[\`${name}\`](${base}/${name})`;

  const macCell = (flavor, arch) =>
    `${link(dmgAssetName(version, flavor, arch))} · ${link(appZipAssetName(version, flavor, arch))}`;

  // 顺序即契约：Windows → macOS（Apple Silicon 先）→ Linux（AppImage → deb），
  // 每行固定「主线版 | 精简版」两列。check-multi-pack-release 会断言这个顺序。
  const rows = [
    [
      "**Windows** · NSIS 安装器",
      link(nsisAssetName(version, "ai")),
      link(nsisAssetName(version, "core")),
    ],
    ["**macOS** · Apple Silicon", macCell("ai", "aarch64"), macCell("core", "aarch64")],
    ["**macOS** · Intel", macCell("ai", "x64"), macCell("core", "x64")],
    [
      "**Linux** · AppImage（免安装）",
      link(appImageAssetName(version, "ai")),
      link(appImageAssetName(version, "core")),
    ],
    [
      "**Linux** · deb（Debian / Ubuntu）",
      link(debAssetName(version, "ai")),
      link(debAssetName(version, "core")),
    ],
  ];

  const table = rows.map((cells) => `| ${cells.join(" | ")} |`).join("\n");

  const installScript = `A.File.Manager_${version}_macos-install.sh`;
  const openHelp = `A.File.Manager_${version}_macos-open-help.txt`;

  return [
    "### Packages",
    "",
    "同一版本号下提供多个安装包（不是三个不同 semver）。按「平台 → 版本」挑：先看行（Windows → macOS → Linux），再看列（主线版 → 精简版）。",
    "",
    "> GitHub 的资产列表固定按**文件名字母序**排列，官方没有排序开关（所以精简版会排在主线版上面、macOS 会排在 Windows 上面）。官方推荐顺序就是这张表，点文件名即可直接下载。",
    "",
    "| 平台 | 主线版 Mainline（默认含 AI Add-on，推荐） | 精简版 Lite（无 AI Add-on） |",
    "|---|---|---|",
    table,
    "",
    "**附属文件**（不需要在主线 / 精简之间挑，与版本号无关，在资产列表末尾）：",
    "",
    `- macOS 安装脚本 ${link(installScript)} — 无 Developer ID 版本的免右键安装路径，用法见下方说明。`,
    `- macOS 打开帮助 ${link(openHelp)}`,
    `- Feature Pack \`A.File.Manager_${version}_feature-pack-*.zip\` — 每个扩展一个包，本机 zip 安装（与版本号无关）。`,
    "",
  ].join("\n");
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith("--")) continue;
    const key = flag.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} 缺少取值`);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (invokedDirectly()) {
  const args = parseArgs(process.argv.slice(2));
  const section = renderPackagesSection({
    version: args.version,
    repo: args.repo,
    tag: args.tag,
  });
  process.stdout.write(`${section}\n`);
}
