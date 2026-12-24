// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 7.25 guard: macOS packages build on GitHub Actions; Windows NSIS flow is
 * untouched. 7.26: Developer ID signing + notarization is opt-in behind the
 * mac_signing gate — ad-hoc stays the zero-config default. Static contract:
 * a real .dmg (signed or not) can only be produced on a macOS runner.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";
import {
  appZipAssetName,
  dmgAssetName,
  macReleaseMatrix,
  tauriDmgFileName,
} from "./release-assets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
/** YAML/JS source with comments removed, so a comment cannot satisfy a guard. */
const code = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, "$1").replace(/\/\/.*$/, ""))
    .join("\n");

const ci = code(read(".github/workflows/ci.yml"));
const release = code(read(".github/workflows/release.yml"));
const buildFlavor = code(read("scripts/build-flavor.mjs"));
const assets = code(read("scripts/release-assets.mjs"));
const pkg = JSON.parse(read("package.json"));
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const helpText = read("src-tauri/resources/macos-open-help.txt");
const installer = read("scripts/install-macos.sh");
const finalizeAdhoc = code(read("scripts/finalize-macos-adhoc.mjs"));
const caskTemplate = read("packaging/homebrew-tap/a-file-manager.rb.tmpl");
const tapSync = code(read("scripts/sync-homebrew-tap.mjs"));
const readmeText = read("README.md");
const cargoToml = read("src-tauri/Cargo.toml");
const rustToolchain = read("rust-toolchain.toml");

// 1. CI is a real two-OS matrix, not a Windows job with a Mac afterthought.
assert.ok(ci.includes("runs-on: ${{ matrix.os }}"), "CI must select runner from matrix");
assert.ok(ci.includes("windows-latest"), "CI must keep the Windows runner");
assert.ok(
  ci.includes("macos-15-intel"),
  "CI must add the macOS runner (macos-15-intel avoids macos-latest arm64 acquisition timeouts)",
);
assert.ok(ci.includes("rust_target"), "matrix must pin a Rust target per runner");
assert.ok(
  ci.includes("shared-key: ci-${{ matrix.os }}-${{ matrix.rust_target }}"),
  "Rust cache key must be scoped by OS and target",
);
assert.ok(ci.includes("run: npm test"), "both runners must execute the full contract chain");
assert.ok(
  ci.includes("if: runner.os == 'Windows'"),
  "WebView2/NSIS assertions must be gated to Windows",
);
assert.ok(
  !/shell:\s*(powershell|pwsh)/.test(ci),
  "no PowerShell-only step may remain in the shared matrix",
);

// 2. Release builds Mac bundles on a real Mac, with no signing secrets.
assert.ok(release.includes("build-app-macos:"), "release workflow needs a macOS job");
{
  const macAppJob = release.slice(
    release.indexOf("  build-app-macos:"),
    release.indexOf("  build-app-linux:"),
  );
  assert.ok(
    macAppJob.includes(
      "runs-on: ${{ matrix.arch == 'x64' && needs.prepare.outputs.intel_runner || needs.prepare.outputs.arm_runner }}",
    ),
    "macOS app builds must split x64 onto the Intel runner pool and arm64 onto arm_runner",
  );
}
{
  const tapJob = release.slice(
    release.indexOf("  publish-homebrew-tap:"),
    release.indexOf("  build-feature-packs:"),
  );
  assert.ok(
    tapJob.includes("runs-on: ubuntu-latest"),
    "publish-homebrew-tap must use ubuntu-latest so it does not contend for macOS runners",
  );
}
assert.ok(
  release.includes("mac_matrix") && release.includes("macReleaseMatrix"),
  "mac matrix must be derived from the requested packs",
);
assert.ok(release.includes("--target"), "release must pin the Rust target per matrix row");
assert.ok(
  release.includes("dmgAssetName") && release.includes("appZipAssetName"),
  "release must use canonical macOS asset names",
);
assert.ok(release.includes("ditto -c -k --keepParent"), "app bundle must be zipped with ditto");
assert.ok(release.includes("build-app-macos.result"), "finalize must check the macOS job");
// v0.3.0 第二轮实测：finalize 未 checkout 时 `gh release edit` 报
// "fatal: not a git repository"，所有构建都成功却无法 undraft。
{
  const finalize = release.slice(release.indexOf("  finalize:"));
  assert.ok(
    /actions\/checkout@v\d+/.test(finalize),
    "finalize must check out the repo before `gh release edit`",
  );
}
// 2b. 7.26 opt-in signing: APPLE_* secrets are allowed, but ONLY behind the
// mac_signing gate. Ad-hoc must remain the zero-config default, and a partial
// credential set must never hard-fail the build.
assert.ok(release.includes("mac_signing:"), "prepare must expose a mac_signing output");
assert.ok(
  release.includes("echo \"mac_signing=${MAC_SIGNING}\""),
  "prepare must publish the derived signing boolean",
);
for (const secret of [
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_ID",
  "APPLE_PASSWORD",
  "APPLE_TEAM_ID",
]) {
  assert.ok(
    release.includes(`secrets.${secret}`),
    `signing must wire the ${secret} secret`,
  );
}
assert.ok(
  release.includes("if: needs.prepare.outputs.mac_signing == 'true'"),
  "certificate import must be gated on the signing boolean",
);
assert.ok(
  release.includes("security import") && release.includes("-T /usr/bin/codesign"),
  "import step must install the Developer ID for codesign",
);
assert.ok(
  release.includes("security set-key-partition-list"),
  "codesign must be allowed to use the imported key (partition list)",
);
assert.ok(
  release.includes("unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID"),
  "ad-hoc builds must unset empty APPLE_* vars (Tauri treats set-but-empty as configured)",
);
assert.ok(
  release.includes('if [ "${MAC_SIGNING}" != "true" ]'),
  "ad-hoc fallback must be the default when signing is off",
);
assert.ok(
  release.includes("直接双击打开") && release.includes("macOS 15+ 已移除 Finder 右键"),
  "release notes must describe both signed and ad-hoc first-launch behavior",
);
assert.ok(
  release.includes("xattr -dr com.apple.quarantine") && release.includes("仍要打开"),
  "unsigned release notes must give a fallback that works when right-click Open fails",
);
assert.ok(release.includes(".dmg"), "release notes must mention macOS assets");

// 2d. Feed sidecars must also be built on all three hosts, then merged into a
// single manifest by ONE job — concurrent `gh release upload ... manifest.json`
// would clobber each other and leave mac users with no matching artifact.
const feedJob = release.slice(
  release.indexOf("  build-pack-feed:"),
  release.indexOf("  merge-pack-feed:"),
);
const mergeJob = release.slice(
  release.indexOf("  merge-pack-feed:"),
  release.indexOf("  finalize:"),
);
for (const label of ["windows-latest", "macos-latest", "macos-15-intel"]) {
  assert.ok(feedJob.includes(label), `feed build matrix must include ${label}`);
}
for (const key of ["windows-x86_64", "macos-aarch64", "macos-x86_64"]) {
  assert.ok(feedJob.includes(key), `feed build matrix must declare platform ${key}`);
}
assert.ok(feedJob.includes("--platform"), "feed build must tag every entry with its platform");
assert.ok(
  feedJob.includes('name_suffix: "-x64"'),
  "Mac x64 sidecars need a -x64 suffix so flat Release assets never collide",
);
assert.ok(
  feedJob.includes("actions/upload-artifact@v4"),
  "each host's feed slice must be handed off as an Actions artifact",
);
assert.ok(
  !/gh release upload/.test(feedJob),
  "feed build jobs must not upload to Release directly (would clobber manifest.json)",
);
assert.ok(
  mergeJob.includes("actions/download-artifact@v4") && mergeJob.includes("merge-feed"),
  "merge job must download all slices and fold them into one feed",
);
assert.ok(
  mergeJob.includes("gh release upload") && mergeJob.includes("GH_FEED_BASE"),
  "merge job owns the single flat-URL Release upload",
);
assert.ok(
  release.includes("merge-pack-feed.result") &&
    release.includes("feed_build") &&
    release.includes("feed_merge"),
  "finalize must check both feed stages (a skipped merge after a failed build is not success)",
);
const feedBuilder = read("scripts/build_pack_feed.py");
assert.ok(
  feedBuilder.includes('add_parser("merge-feed"'),
  "feed builder must expose the merge-feed subcommand",
);
// macOS sidecars follow the same zero-credential ad-hoc policy as AFM.app:
// the build script signs onefiles on darwin hosts; no Developer ID / notarization.
assert.ok(
  feedBuilder.includes("def adhoc_sign_macos") &&
    feedBuilder.includes('codesign", "--force", "--sign", "-", "--timestamp=none"') &&
    feedBuilder.includes("Signature=adhoc") &&
    feedBuilder.includes('platform_key.startswith("macos-")'),
  "feed builder must ad-hoc sign macOS onefiles (no Developer ID / notarization)",
);
assert.ok(
  !/APPLE_(CERTIFICATE|ID|PASSWORD|TEAM_ID)/.test(feedJob) &&
    !/Developer ID|notarytool|notariz/.test(feedJob),
  "feed sidecar builds must stay on the zero-credential ad-hoc path",
);

// 2c. 7.27: the zero-credential path must not ship a completely unsigned app,
// and the help file must exist both in the bundle and at DMG/Release level.
assert.ok(
  release.includes("Apple signing credentials incomplete or absent — macOS builds use ad-hoc fallback"),
  "prepare must log the automatic no-certificate fallback",
);
assert.ok(
  release.includes("finalize-macos-adhoc.mjs") &&
    release.includes("if: needs.prepare.outputs.mac_signing != 'true'"),
  "unsigned builds must run the ad-hoc + in-package-help finalizer",
);
assert.ok(
  release.includes("A.File.Manager_${VERSION}_macos-open-help.txt") &&
    release.includes("macos-open-help.txt"),
  "help file must be published as a canonical release asset",
);
assert.ok(
  conf.bundle.resources.includes("resources/macos-open-help.txt"),
  "bundle.resources must embed the help file so signed builds ship it too",
);
assert.ok(
  finalizeAdhoc.includes('codesign", ["--force", "--deep", "--sign", "-", "--timestamp=none", appPath]') &&
    finalizeAdhoc.includes('Signature=adhoc') &&
    finalizeAdhoc.includes('run("codesign", ["--verify", "--deep", "--strict"'),
  "finalizer must create and verify an explicit ad-hoc signature",
);
assert.ok(
    finalizeAdhoc.includes('copyFileSync(helpPath, join(staging, "打开帮助.txt"))') &&
    finalizeAdhoc.includes('"-volname"') &&
    finalizeAdhoc.includes('"-o"') &&
    finalizeAdhoc.includes('run("hdiutil", ["verify", dmgPath])'),
  "finalizer must rebuild a DMG with root-level help and verify the image",
);
assert.ok(
  finalizeAdhoc.includes("Contents\", \"Resources\", \"resources\", \"macos-open-help.txt") &&
    finalizeAdhoc.includes("请检查 tauri.conf.json 的 bundle.resources"),
  "finalizer must fail fast if the app bundle lost its embedded help",
);
for (const phrase of [
  "系统设置",
  "隐私与安全性",
  "仍要打开",
  "xattr -dr com.apple.quarantine",
  "不要点“移到废纸篓”",
  "右键 → 打开",
  "Developer ID",
]) {
  assert.ok(helpText.includes(phrase), `macOS help text must explain: ${phrase}`);
}

// 2e. macOS 15+ removed the Finder right-click → Open override. The ad-hoc
// path must therefore ship an installer that clears quarantine at install
// time, both in the DMG and as a standalone Release asset.
assert.ok(
  installer.includes('xattr -dr com.apple.quarantine "${DEST}"') &&
    installer.includes('ditto "${SOURCE_APP}" "${DEST}"') &&
    installer.includes("codesign --verify --deep --strict") &&
    installer.includes("--no-open"),
  "installer must copy the signed app, clear quarantine and verify the seal",
);
assert.ok(
  finalizeAdhoc.includes('arg("--installer")') &&
    finalizeAdhoc.includes('copyFileSync(installerPath, join(staging, "安装-A-File-Manager.sh"))'),
  "ad-hoc finalizer must put the installer at the DMG root",
);
assert.ok(
  release.includes("cp scripts/install-macos.sh") &&
    release.includes("A.File.Manager_${VERSION}_macos-install.sh"),
  "release must publish the installer as a canonical asset",
);
assert.ok(
  read(".gitattributes").includes("scripts/install-macos.sh text eol=lf"),
  "installer must keep LF line endings when prepared on Windows",
);
for (const phrase of [
  "macOS 15（Sequoia）",
  "安装-A-File-Manager.sh",
  "清掉下载隔离属性",
  "不需要系统设置",
]) {
  assert.ok(helpText.includes(phrase), `macOS help text must explain the installer path: ${phrase}`);
}

// 2e-2. 2026-12-03: macOS 15+ evaluates quarantined shell scripts too, so a
// .sh run straight from the mounted DMG is SIGKILLed before line 1. Every
// user-facing entry point must teach copy-to-local + xattr -dr + bash, and
// must not revive the old drag-script-from-DMG instruction.
const localInstallSteps = [
  "mkdir -p ~/Downloads/afm-install",
  "xattr -dr ~/Downloads/afm-install",
  "bash ~/Downloads/afm-install/安装-A-File-Manager.sh",
];
for (const step of localInstallSteps) {
  assert.ok(helpText.includes(step), `help must give the local installer step: ${step}`);
  assert.ok(release.includes(step), `Release notes must give the local installer step: ${step}`);
}
assert.ok(
  helpText.includes("SIGKILL") &&
    helpText.includes("xattr -d com.apple.quarantine ~/Downloads/A.File.Manager_"),
  "help must explain why a DMG-root script dies and how to clean a standalone .sh",
);
assert.ok(
  release.includes("macOS 15+ 会拦截从 DMG 挂载卷直接运行的脚本"),
  "Release notes must warn that scripts run from the DMG are blocked",
);
assert.ok(
  !release.includes("从 DMG 根目录在终端执行"),
  "Release notes must not revive the dead drag-script-from-DMG instruction",
);
assert.ok(
  installer.includes('xattr -p com.apple.quarantine "$0"') &&
    installer.includes("macOS 15+ 会因此拦截脚本并强杀进程"),
  "installer must self-check its own quarantine and explain the SIGKILL",
);
assert.ok(
  !installer.includes("从终端用 bash 读取脚本文本不会触发 Gatekeeper 的脚本签名校验"),
  "installer must not repeat the disproved no-script-check claim",
);
assert.ok(
  readmeText.includes("~/Downloads/afm-install") &&
    read("README_EN.md").includes("~/Downloads/afm-install"),
  "both READMEs must document the copy-to-local install folder",
);

  // 2h. Self-hosted Homebrew tap: official homebrew/cask rejects ad-hoc builds,
  // so the release publishes a checksummed cask to awamwang/homebrew-tap.
  assert.ok(caskTemplate.includes('cask "a-file-manager" do'), "cask token must stay a-file-manager");
  assert.ok(
    caskTemplate.includes('arch arm: "aarch64", intel: "x64"'),
    "cask must map both native macOS architectures",
  );
  assert.ok(
    caskTemplate.includes('version "__VERSION__"') &&
      caskTemplate.includes('sha256 arm:   "__SHA256_AARCH64__"') &&
      caskTemplate.includes('intel: "__SHA256_X64__"'),
    "cask template must carry version and per-arch checksum placeholders",
  );
  assert.ok(
    caskTemplate.includes("releases/download/v#{version}/A.File.Manager_#{version}_#{arch}.app.zip"),
    "cask must point at canonical mainline .app.zip assets",
  );
  assert.ok(
    caskTemplate.includes("postflight do") &&
      caskTemplate.includes('system_command "/usr/bin/xattr"') &&
      caskTemplate.includes('"#{appdir}/A File Manager.app"'),
    "cask must clear quarantine via postflight + system_command xattr",
  );
  assert.ok(
    !caskTemplate.includes("postflight_steps") &&
      !caskTemplate.includes("on_macos") &&
      !caskTemplate.includes("--no-quarantine"),
    "cask must avoid unsupported postflight_steps DSL and removed --no-quarantine",
  );
  assert.ok(
    tapSync.includes("createHash") && tapSync.includes("sha256"),
    "tap sync script must compute asset checksums",
  );
  assert.ok(
    release.includes("publish-homebrew-tap:") &&
      release.includes("secrets.HOMEBREW_TAP_TOKEN") &&
      release.includes("repos/${TAP}/contents/Casks/a-file-manager.rb") &&
      release.includes("scripts/sync-homebrew-tap.mjs"),
    "release workflow must render and push the tap cask",
  );
  assert.ok(
    release.includes("brew install --cask awamwang/tap/a-file-manager"),
    "release notes must document the Homebrew install path",
  );
  assert.ok(
    helpText.includes("brew install --cask awamwang/tap/a-file-manager") &&
      readmeText.includes("brew install --cask awamwang/tap/a-file-manager"),
    "help and README must document the Homebrew install path",
  );
  const readmeEn = read("README_EN.md");
  const tapCmd = "brew tap awamwang/tap";
  const installCmd = "brew install --cask awamwang/tap/a-file-manager";
  assert.ok(
    readmeEn.indexOf(tapCmd) !== -1 && readmeEn.indexOf(tapCmd) < readmeEn.indexOf(installCmd),
    "English README must add the self-hosted tap before installing the cask",
  );
  assert.ok(
    readmeText.includes("先执行 `brew update` 同步自建 tap") &&
      release.includes("先执行 `brew update` 同步自建 tap") &&
      readmeEn.includes("run `brew update`") &&
      release.includes("brew update") &&
      release.includes("refresh the tap"),
    "READMEs and release notes must explain refreshing the tap with brew update",
  );

// 3. Build entry reuses the existing flavor logic, only the bundle set differs.
assert.ok(buildFlavor.includes("--target"), "build-flavor must forward --target");
assert.ok(buildFlavor.includes('"nsis"'), "Windows NSIS default must stay intact");
assert.ok(buildFlavor.includes('"app,dmg"'), "macOS must produce app and dmg");
assert.ok(assets.includes("export function dmgAssetName"), "asset naming helper must exist");

// 4. Naming contract (source name from Tauri vs canonical GitHub asset name).
assert.equal(tauriDmgFileName("0.3.0", "aarch64"), "A File Manager_0.3.0_aarch64.dmg");
assert.equal(tauriDmgFileName("0.3.0", "x64"), "A File Manager_0.3.0_x64.dmg");
assert.equal(dmgAssetName("0.3.0", "core", "aarch64"), "A.File.Manager_0.3.0_aarch64-lite.dmg");
assert.equal(dmgAssetName("0.3.0", "ai", "x64"), "A.File.Manager_0.3.0_x64.dmg");
assert.equal(appZipAssetName("0.3.0", "core", "x64"), "A.File.Manager_0.3.0_x64-lite.app.zip");
assert.equal(
  macReleaseMatrix(["core", "ai"]).length,
  4,
  "two flavors x two architectures",
);
assert.deepEqual(macReleaseMatrix(["feature-pack"]), [], "feature-pack-only releases skip Mac");

// 5. Local config already declares the Mac bundle; no signing identity yet.
for (const target of ["nsis", "app", "dmg"]) {
  assert.ok(conf.bundle.targets.includes(target), `bundle.targets must include ${target}`);
}
assert.ok(conf.bundle.icon.includes("icons/icon.icns"), "icns must be bundled");
assert.equal(conf.bundle.macOS.minimumSystemVersion, "10.15");
assert.equal(conf.bundle.macOS.signingIdentity, undefined, "signing stays opt-in for now");

// 6. The contract itself runs on both CI runners via the shared npm test entry point.
assert.ok(isGateWired(pkg, "test:macos-bundle"));
assert.ok(isGateWired(pkg, "test:ci-macos"));

// 7. FIL-67 release-profile guard: 0.6.0's fat-LTO release build aborts at
// startup with a non-unwinding panic on the CI toolchain. The release profile
// must stay on thin LTO (all local thin/false-LTO builds are crash-free) and
// keep symbols so a future crash can be located via atos/nm. The toolchain is
// pinned to 1.100.1 to remove the CI rolling-stable version drift that made the
// 0.6.0 crash unreproducible locally.
const releaseProfile = cargoToml.slice(cargoToml.indexOf("[profile.release]"));
assert.match(
  releaseProfile,
  /lto\s*=\s*"thin"/,
  "release profile must use thin LTO (fat LTO reproduced the 0.6.0 startup panic)",
);
assert.match(
  releaseProfile,
  /strip\s*=\s*false/,
  "release profile must keep symbols (strip=false) for post-crash localization",
);
assert.match(
  releaseProfile,
  /debug\s*=\s*\d/,
  "release profile must emit debuginfo so strip=false actually retains symbols",
);
assert.match(
  rustToolchain,
  /channel\s*=\s*"1\.100\.1"/,
  "rust-toolchain.toml must pin 1.100.1 to match the 0.6.0 release toolchain",
);

// 7b. Every dtolnay/rust-toolchain step must request the same `toolchain` pin as
// rust-toolchain.toml. Otherwise the action installs `stable` and lands `targets:`
// on it while cargo (driven by rust-toolchain.toml) runs 1.100.1 — the x64 macOS
// builds then fail with "Target x86_64-apple-darwin is not installed"
// (run 51368752491 attempt 2).
const pinnedToolchain = rustToolchain.match(/channel\s*=\s*"([^"]+)"/)?.[1];
assert.equal(pinnedToolchain, "1.100.1");
for (const [wfName, wfSrc] of [
  ["release.yml", release],
  ["ci.yml", ci],
]) {
  const blocks = wfSrc.split("dtolnay/rust-toolchain@").slice(1);
  assert.ok(blocks.length > 0, `${wfName} must install Rust via dtolnay/rust-toolchain`);
  for (const block of blocks) {
    assert.ok(
      block.slice(0, 300).includes(`toolchain: ${pinnedToolchain}`),
      `${wfName} dtolnay/rust-toolchain step must pin toolchain: ${pinnedToolchain} so targets land on the toolchain cargo uses`,
    );
  }
}

// 7c. macOS activation must call NSApplication's real `unhide:` selector via
// the generated binding. Raw `msg_send![&*app, unhide]` sends a nonexistent
// no-arg selector, raising an ObjC exception that aborts at the extern "C"
// boundary on startup (RunEvent::Reopen -> show_main_window, 0.6.0/0.6.1).
{
  const activation = code(read("src-tauri/src/shortcuts/global/platform.rs"));
  assert.ok(
    activation.includes("app.unhide(None)"),
    "macos_activate_app must call NSApplication::unhide(None) (`unhide:` selector)",
  );
  assert.ok(
    !/msg_send!\[[^\]]*,\s*unhide\s*\]/.test(activation),
    "macos_activate_app must not send the no-arg `unhide` selector",
  );
}

console.log("CI macOS packaging checks OK (7.25 + 7.26 signing + 7.27 help + 7.28 installer + macOS 15 script guidance + 7.29 Homebrew tap + 3-host feed + FIL-67 release profile + macOS activation selector).");
