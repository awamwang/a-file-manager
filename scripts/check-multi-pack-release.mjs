// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * FIL-63：多包发版脚本 / CI / 命名约定门禁（不跑真实 NSIS）。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_PACK_KINDS,
  appImageAssetName,
  appZipAssetName,
  debAssetName,
  dmgAssetName,
  featurePackAssetName,
  listFeaturePacks,
  nsisAssetName,
  parsePackKinds,
  PRODUCT_ASSET_PREFIX,
  tauriNsisFileName,
} from "./release-assets.mjs";
import { renderPackagesSection } from "./release-notes-packages.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pkg = JSON.parse(read("package.json"));
const releaseYml = read(".github/workflows/release.yml");
const prepare = read("scripts/prepare-release.mjs");
const buildFlavor = read("scripts/build-flavor.mjs");
const buildArts = read("scripts/build-release-artifacts.mjs");
const packScript = read("scripts/package-feature-packs.mjs");
const skillPath = join(root, ".cursor/skills/afm-multi-pack-release/SKILL.md");

assert.equal(pkg.scripts["prepare-release"], "node scripts/prepare-release.mjs");
assert.equal(pkg.scripts["package:feature-packs"], "node scripts/package-feature-packs.mjs");
assert.equal(pkg.scripts["build:release-artifacts"], "node scripts/build-release-artifacts.mjs");
assert.equal(pkg.scripts["test:multi-pack-release"], "node scripts/check-multi-pack-release.mjs");

assert.ok(buildFlavor.includes("--bundle"), "build-flavor 支持 --bundle");
assert.ok(prepare.includes("--dry-run"), "prepare-release 支持 --dry-run");
assert.ok(buildArts.includes("--dry-run"), "build-release-artifacts 支持 --dry-run");

assert.ok(releaseYml.includes("flavor_matrix"), "release.yml 输出 flavor matrix");
assert.ok(releaseYml.includes("feature-pack"), "release.yml 包含 feature-pack");
assert.ok(releaseYml.includes("gh release upload"), "release.yml 上传资产");
// Optional Windows signing must run after the asset is collected and before
// upload, otherwise the uploaded bytes differ from any published checksum.
const signAt = releaseYml.indexOf("Sign Windows installer (optional)");
const collectAt = releaseYml.indexOf("Collect canonical asset");
const uploadAt = releaseYml.indexOf("Upload to GitHub Release");
assert.ok(signAt > collectAt && signAt < uploadAt, "release.yml 签名步骤须在收集资产后、上传前");
assert.ok(releaseYml.includes("scripts/sign_file.ps1"), "release.yml 复用统一签名脚本");

// --- Release notes 的下载矩阵：顺序与链接（GitHub 资产列表只能按文件名排序，
//     官方顺序只能落在 notes 里，所以这张表是唯一可控的「排序」手段）---
const NOTE_VERSION = "9.9.9";
const NOTE_TAG = "v9.9.9";
const NOTE_REPO = "awamwang/a-file-manager";
const notes = renderPackagesSection({ version: NOTE_VERSION, repo: NOTE_REPO, tag: NOTE_TAG });

assert.ok(
  releaseYml.includes("node scripts/release-notes-packages.mjs") &&
    releaseYml.includes('--version "${VERSION}"') &&
    releaseYml.includes('--tag "${TAG}"'),
  "release notes 必须由 release-notes-packages.mjs 渲染（YAML 里不许再手拼资产名）",
);

// 行序 = 平台优先级：Windows → macOS(arm→intel) → Linux(AppImage→deb) → Feature Pack
const platformOrder = [
  "**Windows** · NSIS 安装器",
  "**macOS** · Apple Silicon",
  "**macOS** · Intel",
  "**Linux** · AppImage",
  "**Linux** · deb",
  "**附属文件**",
];
let cursor = -1;
for (const label of platformOrder) {
  const at = notes.indexOf(label);
  assert.ok(at > cursor, `notes 平台顺序错乱：「${label}」必须排在上一行之后`);
  cursor = at;
}
assert.ok(
  notes.indexOf("主线版 Mainline") < notes.indexOf("精简版 Lite"),
  "notes 列序必须是 主线版 → 精简版（列头）",
);

// 每个资产都要在表里，且主线版出现在精简版之前；链接必须指向该 tag 的同名资产
const mainFirstPairs = [
  [nsisAssetName(NOTE_VERSION, "ai"), nsisAssetName(NOTE_VERSION, "core")],
  [dmgAssetName(NOTE_VERSION, "ai", "aarch64"), dmgAssetName(NOTE_VERSION, "core", "aarch64")],
  [appZipAssetName(NOTE_VERSION, "ai", "aarch64"), appZipAssetName(NOTE_VERSION, "core", "aarch64")],
  [dmgAssetName(NOTE_VERSION, "ai", "x64"), dmgAssetName(NOTE_VERSION, "core", "x64")],
  [appZipAssetName(NOTE_VERSION, "ai", "x64"), appZipAssetName(NOTE_VERSION, "core", "x64")],
  [appImageAssetName(NOTE_VERSION, "ai"), appImageAssetName(NOTE_VERSION, "core")],
  [debAssetName(NOTE_VERSION, "ai"), debAssetName(NOTE_VERSION, "core")],
];
for (const [main, lite] of mainFirstPairs) {
  const mainAt = notes.indexOf(main);
  const liteAt = notes.indexOf(lite);
  assert.ok(mainAt >= 0, `notes 缺主线版资产 ${main}`);
  assert.ok(liteAt >= 0, `notes 缺精简版资产 ${lite}`);
  assert.ok(mainAt < liteAt, `notes 里 ${main} 必须排在 ${lite} 之前`);
  assert.ok(
    notes.includes(`https://github.com/${NOTE_REPO}/releases/download/${NOTE_TAG}/${main}`),
    `${main} 的直链必须指向该 tag 的同名资产`,
  );
}
for (const suffix of ["macos-install.sh", "macos-open-help.txt", "feature-pack-*.zip"]) {
  assert.ok(
    notes.includes(`${PRODUCT_ASSET_PREFIX}_${NOTE_VERSION}_${suffix}`),
    `notes 附属文件缺 ${suffix}`,
  );
}
assert.ok(
  notes.indexOf("**附属文件**") > notes.indexOf("**Linux** · deb"),
  "附属脚本与 Feature Pack 必须排在平台矩阵之后",
);

assert.ok(notes.includes("x64-lite-setup.exe"), "release notes 提及精简版资产名（素名给主线版，ADR 0024）");
assert.ok(!releaseYml.includes("x64-ai-setup.exe"), "release notes 不再使用旧的 -ai 后缀名（主线版占用素名）");
assert.ok(!releaseYml.includes("tauri-apps/tauri-action"), "多包发版不再依赖单包 tauri-action");

assert.equal(nsisAssetName("0.3.0", "core"), `${PRODUCT_ASSET_PREFIX}_0.3.0_x64-lite-setup.exe`);
assert.equal(nsisAssetName("0.3.0", "ai"), `${PRODUCT_ASSET_PREFIX}_0.3.0_x64-setup.exe`);
assert.equal(
  featurePackAssetName("0.3.0", "tool-runtime"),
  `${PRODUCT_ASSET_PREFIX}_0.3.0_feature-pack-tool-runtime.zip`,
);
assert.equal(tauriNsisFileName("0.3.0"), "A File Manager_0.3.0_x64-setup.exe");
assert.deepEqual(parsePackKinds("all"), [...ALL_PACK_KINDS]);
assert.deepEqual(parsePackKinds("core,feature-pack"), ["core", "feature-pack"]);

const packs = listFeaturePacks();
assert.ok(
  packs.some((p) => p.dirName === "tool-runtime"),
  "应能发现 packs/tool-runtime",
);
assert.ok(!packs.some((p) => p.dirName === "_template"), "排除 _template");

// Windows Git Bash 的 GNU tar 把绝对路径 `D:\...` 的 `D:` 当成远程主机，
// v0.3.0 首跑因此失败（Cannot connect to D: resolve failed）。路径必须相对化。
assert.ok(
  packScript.includes("relative(root, p)") && packScript.includes('split("\\\\").join("/")'),
  "feature-pack tar paths must be repo-relative with forward slashes (Windows drive colon bug)",
);

// v0.6.0 首跑：build-feature-packs 直接打包，packs/*/ui/ 不入库，缺 ui/index.html 失败。
const releaseNorm = releaseYml.replace(/\r\n/g, "\n");
const featurePackJobStart = releaseNorm.indexOf("  build-feature-packs:\n");
const featurePackJobEnd = releaseNorm.indexOf("  build-pack-feed:\n");
assert.ok(
  featurePackJobStart >= 0 && featurePackJobEnd > featurePackJobStart,
  "release.yml 必须能切出 build-feature-packs job",
);
const featurePackJob = releaseNorm.slice(featurePackJobStart, featurePackJobEnd);
const npmCiAt = featurePackJob.indexOf("npm ci");
const packUiAt = featurePackJob.indexOf("npm run build:pack-ui");
const packZipAt = featurePackJob.indexOf("scripts/package-feature-packs.mjs");
assert.ok(npmCiAt >= 0, "build-feature-packs 必须先 npm ci，否则编不了扩展页");
assert.ok(packUiAt >= 0, "build-feature-packs 必须跑 npm run build:pack-ui");
assert.ok(packZipAt >= 0, "build-feature-packs 必须调用 package-feature-packs.mjs");
assert.ok(
  npmCiAt < packUiAt && packUiAt < packZipAt,
  "build-feature-packs 顺序必须是 npm ci → build:pack-ui → package-feature-packs",
);

// 发版过程中 Release 仍是 draft；releases/tags/{tag} 对草稿恒 404，
// scoop / winget / homebrew 取 digest 必须走能看见草稿的 gh release view。
assert.ok(
  !/releases\/tags\/\$\{/.test(releaseNorm),
  "release.yml 不能用 releases/tags/{tag} 读草稿资产（scoop/winget 会 404）",
);
assert.ok(
  releaseNorm.includes('gh release view "$TAG" --json assets'),
  "scoop/winget 必须用 gh release view 读取草稿 Release 的资产 digest",
);

assert.ok(existsSync(skillPath), "仓库内 Agent skill 存在");
const skill = read(".cursor/skills/afm-multi-pack-release/SKILL.md");
assert.ok(skill.includes("prepare-release"), "skill 说明 prepare-release");
assert.ok(skill.includes("dry-run") || skill.includes("--dry-run"), "skill 说明 dry-run");
assert.ok(skill.includes("GITHUB_TOKEN") || skill.includes("GH_TOKEN"), "skill 说明 token");

// 推荐升级标记：发版时可选开启并附自定义说明；默认关闭，且发版技能须能识别与设置。
assert.ok(
  releaseNorm.includes("      recommended:") && releaseNorm.includes("      recommended_notes:"),
  "release.yml 的 workflow_dispatch 必须提供 recommended / recommended_notes 输入",
);
assert.ok(
  releaseNorm.includes("recommended: ${{ steps.meta.outputs.recommended }}") &&
    releaseNorm.includes("recommended_notes: ${{ steps.meta.outputs.recommended_notes }}"),
  "prepare 必须输出 recommended / recommended_notes 供下游清单生成使用",
);
assert.ok(
  releaseNorm.includes("ARGS+=(--recommended)") &&
    releaseNorm.includes("ARGS+=(--recommended-notes \"$RECOMMENDED_NOTES\")"),
  "清单生成步骤必须把推荐升级标记与说明透传给 gen-update-manifest.mjs",
);
assert.ok(
  skill.includes("recommended_notes") &&
    skill.includes("推荐升级标记") &&
    skill.includes("--recommended"),
  "发版技能必须说明识别与设置 recommended / recommended_notes",
);

console.log("multi-pack-release OK (FIL-63: core / ai / feature-pack @ one semver).");
