// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Linux 打包门禁（7.28）。
 *
 * 这里钉的是「发版结构契约」，不是「Linux 能用」——后者只有真机或 CI 编译能证明
 * （ADR 0025 不许 e2e）。所以检查分五块：
 *   1. release.yml 有 build-app-linux job，跑在 ubuntu-22.04，装齐 Tauri 2 需要的
 *      WebKitGTK / GTK3 / AppIndicator / ALSA 系统依赖；
 *   2. 该 job 复用 prepare 的 flavor 矩阵（core/ai 都出），用 build-flavor --bundle
 *      构建，按扩展名收集 AppImage/deb，改名成 release-assets 的规范名并上传；
 *   3. 它故意不在 finalize 的 needs 里：Linux 未实机验证前，失败不阻塞 Windows/macOS
 *      发版（第一次 CI 跑通后再提升为阻塞项）；
 *   4. build-flavor.mjs 在非 win/mac 宿主上的 bundle 目标是 appimage,deb；
 *   5. 命名函数与 Windows/macOS 资产不重名，flavor 后缀符合 ADR 0024（ai=素名 / core=-lite）；
 *   6. ci.yml 的矩阵有 ubuntu-22.04 行（PR 阶段就能挡住 Linux 编译回归），它装的系统
 *      依赖集合必须与 release 的 build-app-linux 完全一致，且 cargo check 排在
 *      `npm test` 早停链**之前**——否则基线红项会把它挡住，Linux 行就白加了。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";
import {
  PRODUCT_ASSET_PREFIX,
  appImageAssetName,
  debAssetName,
  dmgAssetName,
  linuxAssetName,
  nsisAssetName,
} from "./release-assets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const release = read(".github/workflows/release.yml");
const ci = read(".github/workflows/ci.yml");
const buildFlavor = read("scripts/build-flavor.mjs");
const pkg = JSON.parse(read("package.json"));

// 1) job 存在且切片边界可定位
const start = release.indexOf("\n  build-app-linux:");
assert.ok(start > 0, "release.yml 必须有 build-app-linux job");
const end = release.indexOf("\n  publish-homebrew-tap:", start);
assert.ok(end > start, "build-app-linux job 的切片边界（下一个 job）应可定位");
const job = release.slice(start, end);

assert.ok(
  job.includes("runs-on: ubuntu-22.04"),
  "Linux 打包必须固定在 ubuntu-22.04（WebKitGTK 4.1 基线；更新的镜像会抬 glibc 下限）",
);
assert.ok(
  job.includes("fromJson(needs.prepare.outputs.flavor_matrix)"),
  "Linux 必须复用 prepare 的 flavor 矩阵，core/ai 两个 flavor 都要出包",
);

// 2) 系统依赖：少一个就是编译失败，逐个钉住
for (const dep of [
  "libwebkit2gtk-4.1-dev",
  "libgtk-3-dev",
  "libayatana-appindicator3-dev",
  "librsvg2-dev",
  "libasound2-dev",
  "libssl-dev",
  "libxdo-dev",
  "patchelf",
  "build-essential",
]) {
  assert.ok(job.includes(dep), `Linux 构建依赖缺 ${dep}`);
}

assert.ok(
  job.includes('node scripts/build-flavor.mjs "${{ matrix.flavor }}" --bundle'),
  "Linux 必须走 build-flavor.mjs --bundle（与 Windows/macOS 同一打包入口）",
);
assert.ok(job.includes("VITE_AFM_AI_ADDON"), "Linux 构建需按 flavor 注入 VITE_AFM_AI_ADDON");

// 3) 产物收集：按扩展名 glob（Tauri 的默认文件名会随产品名/包名漂移），再改名上传
assert.ok(
  /find "\$\{BUNDLE\}\/appimage"[^\n]*\.AppImage/.test(job),
  "AppImage 必须按扩展名在 bundle/appimage 下 glob 收集",
);
assert.ok(
  /find "\$\{BUNDLE\}\/deb"[^\n]*\.deb/.test(job),
  "deb 必须按扩展名在 bundle/deb 下 glob 收集",
);
assert.ok(
  job.includes("appImageAssetName") && job.includes("debAssetName"),
  "收集阶段必须复用 release-assets.mjs 的规范名（不要在 YAML 里手拼文件名）",
);
assert.ok(job.includes("gh release upload"), "Linux 产物必须上传到 Release");

// 4) 非阻塞：Linux 不在 finalize 的 needs 里
const finalizeIdx = release.indexOf("\n  finalize:");
assert.ok(finalizeIdx > end, "finalize job 应位于 Linux job 之后");
const finalizeHead = release.slice(finalizeIdx, finalizeIdx + 600);
assert.ok(
  !/needs:\s*\[[^\]]*build-app-linux/.test(finalizeHead),
  "Linux 尚未实机验证，不能进 finalize.needs——否则 Linux 编译失败会拦下全部发版",
);

// 5) build-flavor 的 Linux bundle 目标
assert.ok(
  buildFlavor.includes('"appimage,deb"'),
  "build-flavor.mjs 在 Linux 上必须同时出 appimage 与 deb",
);
assert.ok(
  !/:\s*"appimage";/.test(buildFlavor),
  "build-flavor.mjs 不应再只出 AppImage（deb 是 Linux 用户的主要安装路径）",
);

// 6) 资产命名：ADR 0024 的 suffix 规则 + 与 Windows/macOS 不撞名
assert.equal(appImageAssetName("0.5.0", "ai"), `${PRODUCT_ASSET_PREFIX}_0.5.0_x64.AppImage`);
assert.equal(appImageAssetName("0.5.0", "core"), `${PRODUCT_ASSET_PREFIX}_0.5.0_x64-lite.AppImage`);
assert.equal(debAssetName("0.5.0", "ai"), `${PRODUCT_ASSET_PREFIX}_0.5.0_x64.deb`);
assert.equal(debAssetName("0.5.0", "core"), `${PRODUCT_ASSET_PREFIX}_0.5.0_x64-lite.deb`);

const flatNames = [
  nsisAssetName("0.5.0", "ai"),
  dmgAssetName("0.5.0", "ai", "x64"),
  appImageAssetName("0.5.0", "ai"),
  debAssetName("0.5.0", "ai"),
];
assert.equal(
  new Set(flatNames).size,
  flatNames.length,
  `三个平台的素名资产不能重名：${flatNames.join(", ")}`,
);

assert.throws(() => appImageAssetName("0.5.0", "lite"), /未知 Linux flavor/);
assert.throws(() => debAssetName("0.5.0", "pro"), /未知 Linux flavor/);
assert.throws(() => linuxAssetName("0.5.0", "ai", "rpm"), /未知 Linux 包格式/);

// 7) ci.yml 的 Linux 行：PR 阶段编译回归的第一道防线
//    只钉「结构」：真能不能编过仍由真跑决定（ADR 0025 不许 e2e）。
const aptPackages = (text, label) => {
  const lines = text.split(/\r?\n/);
  const head = lines.findIndex((l) => l.includes("apt-get install -y --no-install-recommends"));
  assert.ok(head >= 0, `${label} 需要 apt-get install 系统依赖块`);
  const names = [];
  for (let i = head; i < lines.length; i += 1) {
    const line = lines[i];
    const body = i === head ? line.split("--no-install-recommends")[1] : line;
    names.push(...body.replace(/\\\s*$/, "").split(/\s+/).filter(Boolean));
    if (!/\\\s*$/.test(line)) break;
  }
  return names.sort();
};

assert.ok(
  ci.includes("- os: ubuntu-22.04"),
  "ci.yml 矩阵必须有 ubuntu-22.04 行——PR 阶段就要挡住 Linux 编译回归",
);
assert.ok(
  ci.includes("rust_target: x86_64-unknown-linux-gnu"),
  "Linux 行必须钉住 x86_64-unknown-linux-gnu target（与 build-app-linux 一致）",
);
assert.ok(
  ci.includes("if: runner.os == 'Linux'"),
  "apt 依赖步骤必须门控在 Linux 上，别让 macOS/Windows runner 跑 sudo apt-get",
);
assert.ok(
  ci.includes("node-version-file: .nvmrc") && ci.includes("shared-key: ci-${{ matrix.os }}-${{ matrix.rust_target }}"),
  "Linux 行必须沿用同一套 Node 版本与 OS+target 作用域的 Rust 缓存",
);
assert.ok(
  ci.includes('cargo check --manifest-path src-tauri/Cargo.toml --target ${{ matrix.rust_target }}'),
  "Linux 行必须保留 cargo check（编译证明才是这一行的存在理由）",
);
assert.ok(ci.includes("run: npm test"), "Linux 行不得砍掉全量契约链（只允许调整顺序）");

// 顺序是实质性的：npm test 早停，任何基线红项都会把 cargo check 挡在后面
const compileStep = ci.indexOf("cargo check --manifest-path src-tauri/Cargo.toml --target");
const contractStep = ci.indexOf("- name: Full contract + Rust test chain");
assert.ok(compileStep > 0 && contractStep > 0, "ci.yml 必须同时有编译步骤与契约链步骤");
assert.ok(
  compileStep < contractStep,
  "cargo check 必须在 npm test 之前：否则早停链里的红项会让 Linux 这一行什么都证明不了",
);

// 依赖集合必须与发版 job 严格一致，否则「CI 编得过、发版编不过」
const ciDeps = aptPackages(ci, "ci.yml");
const releaseDeps = aptPackages(job, "release.yml build-app-linux");
assert.deepEqual(
  ciDeps,
  releaseDeps,
  `CI 与发版的 Linux 系统依赖必须一致\n  ci:      ${ciDeps.join(" ")}\n  release: ${releaseDeps.join(" ")}`,
);

// 8) 门禁自身必须接入聚合链，否则永远不会跑
assert.equal(
  pkg.scripts["test:ci-linux"],
  "node scripts/check-ci-linux.mjs",
  "package.json 需要 test:ci-linux 键",
);
assert.ok(
  isGateWired(pkg, "test:ci-linux"),
  "test:ci-linux 必须被 npm test 执行（聚合链或并发 runner；孤儿门禁等于没写）",
);

console.log("ci-linux: ok (release job + deps + naming + non-blocking rollout pinned)");
