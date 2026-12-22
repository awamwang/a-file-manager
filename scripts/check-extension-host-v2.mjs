// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0037 extension host v2 static gate.
 *
 * Why this exists (ADR 0025): moving from "prebuilt sidecar exe in a zip" to "source + config"
 * changed four things that all fail *silently* when someone drifts:
 *   1. the shipped packs' manifest generation (`feature-pack.1` → `afm-extension.1`) — a regressed
 *      generation installs fine but lands `Disabled` with a "reinstall required" marker;
 *   2. the legacy-detection / activation wiring in the host (manifest any-reader, normalizer,
 *      per-pack runtime metadata) — dropping one makes every v2 pack look "unknown";
 *   3. the plugin process protocol (`activate` / `invokeHook` over NDJSON JSON-RPC) — a renamed
 *      method just times out at runtime, with the UI button spinning forever;
 *   4. the Webview asset pipeline (`assetProtocol` scope + the `protocol-asset` cargo feature) —
 *      forgetting either makes every extension page render blank white.
 *
 * Symbols-only assertions; behavior lives in cargo (`extension_host::` 46 tests) per ADR 0025.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const json = (rel) => JSON.parse(read(rel));

// --- 1. shipped packs are v2 source distributions --------------------------------------------
// 扩展页面能调的命令由后端白名单背书（清单只能声明子集），所以先从实现里取白名单。
const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
function whitelistBlock(name) {
  const m = webviewApi.match(
    new RegExp(`pub const ${name}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`),
  );
  assert.ok(m, `webview_api.rs must declare ${name}`);
  return new Set([...m[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]));
}
const ALLOWED_COMMANDS = whitelistBlock("ALLOWED_COMMANDS");
const ALLOWED_EVENTS = whitelistBlock("ALLOWED_EVENTS");

const PACKS = ["tool-runtime", "file-gateway", "knowledge", "ditto"];
assert.ok(PACKS.length > 0);
for (const pack of PACKS) {
  const dir = `packs/${pack}`;
  const manifest = json(`${dir}/pack.json`);
  assert.equal(
    manifest.apiVersion,
    "afm-extension.1",
    `${dir}: apiVersion must be afm-extension.1 (legacy packs install as disabled)`,
  );
  assert.equal(
    manifest.extensionKind,
    "service",
    `${dir}: the three shipped extensions host their own process → extensionKind=service`,
  );
  assert.ok(
    typeof manifest.main === "string" && manifest.main.length > 0,
    `${dir}: service extensions must declare a main entry`,
  );
  assert.ok(
    manifest.engines && manifest.engines.afm,
    `${dir}: engines.afm is required — it is what the host reverse-adapts on`,
  );
  assert.ok(
    typeof manifest.engines.python === "string" && manifest.engines.python.includes(">="),
    `${dir}: engines.python must be a version range so the platform interpreter can be checked`,
  );
  // 源码分发：产物不再是预编译 exe，`main` 必须指向包内 `src/`；
  // 该目录由 `build_pack_feed.py pack-src` 在打包时从上游仓库拷入（故不进仓库，见 .gitignore）。
  assert.ok(
    manifest.main.startsWith("src/"),
    `${dir}: main must point into the pack's src/ (source distribution, not a prebuilt exe)`,
  );
  assert.ok(
    !JSON.stringify(manifest).includes("feature-pack.1"),
    `${dir}: must not carry the legacy apiVersion anywhere`,
  );
  // 源码分发之后 sidecar 的 command 是包内脚本，必须由共享解释器执行：
  // 漏掉 runtime.shared 会被当成 argv0 直接 spawn 一个 .py（Windows 上直接失败，
  // 且 sidecar 的 stdout/stderr 是 null，界面上只看到「服务不可用」）。
  for (const sidecar of manifest.contributions?.sidecars ?? []) {
    assert.equal(
      sidecar.runtime?.shared,
      "python",
      `${dir}/${sidecar.id}: source distribution must declare runtime.shared=python`,
    );
    assert.ok(
      sidecar.command.startsWith("src/"),
      `${dir}/${sidecar.id}: sidecar command must point into the pack's src/`,
    );
  }

  // 界面必须是 pack 自带的 Webview（ADR 0037 §3），不是宿主内置组件：
  // section 的 entry 指向 `webview:<packId>/<id>`，且该 id 真的声明在 webviews 里。
  const sections = manifest.contributions?.extensionsSections ?? [];
  const webviews = manifest.contributions?.webviews ?? [];
  assert.ok(webviews.length > 0, `${dir}: must contribute at least one webview page`);
  for (const section of sections) {
    const m = /^webview:([^/]+)\/(.+)$/.exec(section.entry ?? "");
    assert.ok(
      m && m[1] === manifest.id,
      `${dir}/${section.id}: section entry must be webview:<packId>/<webviewId> (was ${section.entry})`,
    );
    assert.ok(
      webviews.some((wv) => wv.id === m[2]),
      `${dir}/${section.id}: section points at undeclared webview '${m[2]}'`,
    );
  }
  // file-gateway pack 现在贡献自己的「Resource Gateway」分区：内置 Providers 承接
  // config-mode 用户自跑实例的附着兜底，pack 自带的 webview 页接管 awam:// 资源网关。
  // 两者并列显示、互不遮蔽（见 ExtensionsView.vue 「静态分区始终可见」注释）。
  if (pack === "file-gateway") {
    const fgSection = sections.find((s) => s.id === "file-gateway");
    assert.equal(
      fgSection?.labelKey,
      "extensions.sections.resourceGateway",
      "file-gateway section labelKey must be 'extensions.sections.resourceGateway' (pack has its own menu entry)",
    );
    assert.equal(
      webviews.find((wv) => wv.id === "main")?.titleKey,
      "extensions.sections.resourceGateway",
      "file-gateway webview titleKey must match the pack's own menu name (Resource Gateway)",
    );
  }
  for (const wv of webviews) {
    assert.ok(
      typeof wv.entry === "string" && wv.entry.startsWith("ui/"),
      `${dir}/${wv.id}: page entry must live under ui/ (built packs/<id>/ui, default at runtime)`,
    );
    assert.equal(
      wv.place,
      "extensionPage",
      `${dir}/${wv.id}: shipped pages open as extension pages`,
    );
    for (const command of wv.permissions ?? []) {
      assert.ok(
        ALLOWED_COMMANDS.has(command),
        `${dir}/${wv.id}: '${command}' is not in the host webview command whitelist`,
      );
    }
    for (const event of wv.events ?? []) {
      assert.ok(
        ALLOWED_EVENTS.has(event),
        `${dir}/${wv.id}: '${event}' is not in the host webview event whitelist`,
      );
    }
  }
}

// 打包侧必须仍有「把上游源码并入 pack/src」的通道，否则新包无从生成。
const buildFeed = read("scripts/build_pack_feed.py");
assert.ok(
  buildFeed.includes("def pack_src") && buildFeed.includes("source_subdir"),
  "build_pack_feed.py must keep the pack-src (source + config) packaging path",
);
assert.ok(
  read(".gitignore").includes("packs/*/src/"),
  "packs/*/src/ is a packaging input — it must stay out of git",
);

// 模板要跟着迁移，否则新建 pack 一开始就是旧代清单。
const template = json("packs/_template/pack.json");
assert.equal(
  template.apiVersion,
  "afm-extension.1",
  "packs/_template/pack.json must model the current manifest generation",
);

// --- 2. host: generation detection + normalization + runtime metadata -------------------------
const typesV2 = read("src-tauri/src/extension_host/types_v2.rs");
assert.ok(
  typesV2.includes('"afm-extension.1"') && typesV2.includes('"feature-pack.1"'),
  "types_v2 must name both API generations",
);
assert.ok(
  typesV2.includes("fn detect_generation") && typesV2.includes("fn validate"),
  "types_v2 must expose generation detection and manifest validation",
);
assert.ok(
  /enum ExtensionKind[\s\S]{0,200}Script[\s\S]{0,120}Service[\s\S]{0,120}UiOnly/.test(typesV2),
  "ExtensionKind must keep script / service / uiOnly",
);

const packFs = read("src-tauri/src/extension_host/pack_fs.rs");
assert.ok(
  packFs.includes("fn read_manifest_any") && packFs.includes("enum AnyManifest"),
  "pack_fs must dispatch on apiVersion instead of assuming one generation",
);

const host = read("src-tauri/src/extension_host/host.rs");
assert.ok(
  host.includes("LEGACY_MANIFEST_MARKER") && host.includes("fn normalize_manifest"),
  "host must normalize both generations and mark legacy packs",
);
assert.ok(
  host.includes("fn pack_runtime_meta") && host.includes("struct PackRuntimeMeta"),
  "host must expose per-pack runtime metadata (kind/main/engines) to the hook dispatcher",
);

// --- 3. plugin process protocol --------------------------------------------------------------
const runtime = read("src-tauri/src/extension_host/runtime.rs");
for (const method of ["activate", "invokeHook", "deactivate"]) {
  assert.ok(
    runtime.includes(`"${method}"`),
    `runtime must speak the ${method} RPC method`,
  );
}
assert.ok(
  runtime.includes("impl Drop for PluginSession"),
  "PluginSession must kill its child on drop (no orphaned plugin processes)",
);

// 托管拉起与 tool_runtime 都「按装好的目录直接读 sidecar / gatewayCompat」。
// 这两处若只认旧清单，v2 包会静默变成「没有 sidecar」——服务起不来且没有错误可查。
for (const [file, needle] of [
  ["src-tauri/src/managed_dependency/orchestrator.rs", "read_sidecars"],
  ["src-tauri/src/tool_runtime/sidecar.rs", "read_sidecars"],
  ["src-tauri/src/tool_runtime/mod.rs", "read_gateway_compat"],
]) {
  const text = read(file);
  assert.ok(text.includes(needle), `${file} must read manifests generation-agnostically (${needle})`);
  assert.ok(
    !text.includes("read_pack_json"),
    `${file} must not go back to the legacy-only reader (silently drops v2 sidecars)`,
  );
}
assert.ok(
  typesV2.includes("gateway_compat"),
  "the v2 manifest must keep gatewayCompat — dropping it silently disables the version check",
);

const engines = read("src-tauri/src/extension_host/engines.rs");
assert.ok(
  engines.includes("fn resolve_python") && engines.includes("fn decide"),
  "engines must decide platform-vs-provisioned before spawning a plugin",
);

// 依赖落点：源码分发的包没有 exe，第三方依赖必须真装进扩展自己的 venv，
// 而且 spawn 时**必须**用那个 venv 的解释器——否则装了等于没装（用户看到的是
// 「依赖明明装好了还是 ImportError」）。
const deps = read("src-tauri/src/extension_host/deps.rs");
assert.ok(
  deps.includes("fn ensure_pack_venv_with") && deps.includes("fn ensure_pack_venv"),
  "deps.rs must own venv provisioning (create + pip install -r)",
);
assert.ok(
  deps.includes("fn pack_venv_python") && deps.includes('".venv"'),
  "deps.rs must expose the per-pack venv interpreter path",
);
assert.ok(
  deps.includes(".afm-deps"),
  "deps.rs must stamp requirements sha so health retries do not rerun pip",
);
// 随包依赖（离线安装的主路径）：`pip install --target deps` 的产物，装完不再联网。
assert.ok(
  deps.includes("BUNDLED_DEPS_DIR") &&
    deps.includes("fn has_bundled_deps") &&
    deps.includes("fn pack_pythonpath"),
  "deps.rs must support dependencies shipped inside the pack (fully offline install)",
);
assert.ok(
  deps.includes("fn bundled_native_abi") &&
    deps.includes("fn resolve_pack_python") &&
    deps.includes("bundled_deps_match_interpreter"),
  "bundled deps must match the interpreter ABI before short-circuiting pip (ADR 0044)",
);
assert.ok(
  deps.includes("if has_bundled_deps(pack_dir) && !venv_ready"),
  "an existing pack venv must win over bundled deps so a mismatched ABI cannot leak back in",
);
const sidecarSrc = read("src-tauri/src/tool_runtime/sidecar.rs");
assert.ok(
  sidecarSrc.includes("fn spawn_env") && sidecarSrc.includes("pack_pythonpath"),
  "sidecar spawn must put the bundled deps dir on PYTHONPATH (deps are invisible otherwise)",
);
assert.ok(
  read("src-tauri/src/extension_host/hook_dispatch.rs").includes("spawn_with_env"),
  "hook dispatch must pass PYTHONPATH too (script plugins share the same deps)",
);
assert.ok(
  sidecarSrc.includes("deps::ensure_pack_venv") &&
    sidecarSrc.includes("deps::pack_venv_python"),
  "sidecar spawn must provision the pack venv and prefer it over the platform interpreter",
);
const hookDispatch = read("src-tauri/src/extension_host/hook_dispatch.rs");
assert.ok(
  hookDispatch.includes("deps::pack_venv_python") &&
    hookDispatch.includes("deps::ensure_pack_venv") &&
    hookDispatch.includes("deps::resolve_pack_python"),
  "hook dispatch must provision deps and resolve a pack-matched interpreter",
);
assert.ok(
  hookDispatch.includes("fn dispatch") && hookDispatch.includes("event_is_declared"),
  "hooks must go through the Hook Dispatcher module (dispatch + event allowlist)",
);
assert.ok(
  hookDispatch.includes("is ui-only and has no executable code"),
  "hooks must reject ui-only extensions",
);
assert.ok(
  hookDispatch.includes("is a service extension"),
  "hooks must reject service extensions (their main is a long-running server, stdio RPC would hang)",
);
assert.ok(
  hookDispatch.includes("does not declare hook event"),
  "hooks must reject events absent from contributes.hooks[]",
);

const commands = read("src-tauri/src/extension_host/commands.rs");
assert.ok(
  commands.includes("extension_host_invoke_hook") && commands.includes("fn invoke_hook_inner"),
  "the hook dispatcher command must exist in commands.rs",
);
assert.ok(
  commands.includes("hook_dispatch::dispatch"),
  "commands must delegate hook execution to hook_dispatch::dispatch",
);
assert.ok(
  read("src-tauri/src/lib.rs").includes("extension_host::extension_host_invoke_hook"),
  "extension_host_invoke_hook must be registered in lib.rs invoke_handler",
);

const managedBinding = read("src-tauri/src/extension_host/managed_binding.rs");
assert.ok(
  managedBinding.includes("fn decide_enable_binding") &&
    managedBinding.includes("fn on_pack_enabled") &&
    managedBinding.includes("fn on_pack_disabled"),
  "managed binding decisions must live in managed_binding (not inline in ExtensionHost)",
);
assert.ok(
  read("src-tauri/src/extension_host/host.rs").includes("managed_binding::on_pack_enabled"),
  "set_pack_enabled must delegate managed sync to managed_binding::on_pack_enabled",
);

const permissionsGate = read("src-tauri/src/extension_host/permissions.rs");
assert.ok(
  permissionsGate.includes("fn map_v2_permission_token") &&
    permissionsGate.includes("fn resolve_v2_permissions") &&
    permissionsGate.includes("Unknown permission"),
  "v2 permissions must reject unknown tokens via the Permission Gate",
);
assert.ok(
  permissionsGate.includes("fn webview_command_allowed") &&
    permissionsGate.includes("webview_api::command_allowed"),
  "webview command allowlist must be reached through the Permission Gate",
);
assert.ok(
  read("src-tauri/src/extension_host/host.rs").includes("permissions::resolve_v2_permissions"),
  "normalize_manifest must resolve v2 permissions through the Permission Gate",
);
assert.ok(
  read("src-tauri/src/extension_host/types_v2.rs").includes(
    "permissions::webview_command_allowed",
  ),
  "webview contribution validation must go through the Permission Gate",
);

// --- 4. frontend: webview pages + hook buttons ----------------------------------------------
const contributions = read("src/state/featurePack/contributions.ts");
assert.ok(
  contributions.includes('"extension_host_invoke_hook"'),
  "contributions.ts must be the single invoke site for hooks",
);
assert.ok(
  contributions.includes("getWebviewExtras") && contributions.includes("getHookExtras"),
  "contributions must expose webview + hook accessors",
);
// v2 pack 的分区入口是 webview:<packId>/<id>。解析收在 contributionEntry；
// contributions 必须委托过去，只认 builtin 会把三个 pack 的分区全过滤掉。
const contributionEntry = read("src/state/featurePack/contributionEntry.ts");
assert.ok(
  contributionEntry.includes('WEBVIEW_ENTRY_PREFIX = "webview:"') &&
    contributionEntry.includes("export function isPackPageEntry"),
  "extensions sections must accept webview: entries via contributionEntry",
);
assert.ok(
  contributions.includes('from "./contributionEntry.ts"'),
  "contributions.ts must delegate pack-page entry checks to contributionEntry",
);
assert.ok(
  !contributions.includes("builtinEntries[s.entry]"),
  "stale builtin-only section filter must stay removed",
);
const routerSource = read("src/router/index.ts");
assert.ok(
  routerSource.includes('path: "/extensions/:section"'),
  "extension pages need a catch-all route; unknown pack section ids must not blank the view",
);

const extensionsView = read("src/views/ExtensionsView.vue");
assert.ok(
  extensionsView.includes("getWebviewExtras") && extensionsView.includes("<ExtensionWebview"),
  "ExtensionsView must render v2 webview contributions as sections",
);
assert.ok(
  extensionsView.includes("parseWebviewEntry") &&
    extensionsView.includes("contributionEntry.ts"),
  "a section entry of `webview:<packId>/<id>` must resolve via contributionEntry",
);
assert.ok(
  extensionsView.includes("titleText"),
  "webview sections have no i18n key — the nav/panel title must fall back to manifest text",
);
// Providers（内置 config-mode 兜底）与 pack 自带的 Resource Gateway 分区**并列共存**：
// ExtensionsView 不再做「装包即隐藏 Providers」的接管，静态分区始终渲染，pack 分区
// 经 allSections 合并进来（getWebviewExtras 之上），两套菜单互不遮蔽。
for (const needle of [
  "STATIC_SECTIONS",
  '"providers"',
  "allSections",
]) {
  assert.ok(
    extensionsView.includes(needle),
    `ExtensionsView must keep built-in Providers and pack-contributed sections side by side (${needle})`,
  );
}

const webview = read("src/components/extensions/ExtensionWebview.vue");
const hostBridge = read("src/webview/hostBridge.ts");
assert.ok(
  webview.includes("convertFileSrc") && webview.includes("sandbox="),
  "extension pages load through the asset protocol inside a sandboxed iframe",
);
assert.ok(
  hostBridge.includes("export function isCommandAllowed") &&
    hostBridge.includes("export function buildInitMessage"),
  "host-side bridge semantics must live in webview/hostBridge",
);
// 页面没有 Tauri IPC：宿主必须实现桥（init / invoke / event / theme），
// 并且**再校验一次**命令白名单——页面可以伪造任意 postMessage。
for (const needle of [
  "buildInitMessage",
  '"afm:invoke-result"',
  "isCommandAllowed",
  'sandbox="allow-scripts',
  "collectFluentVars",
  '@load="sendInit"',
  'from "../../state/extensionConfig"',
]) {
  assert.ok(webview.includes(needle), `ExtensionWebview must implement the bridge (${needle})`);
}
assert.ok(
  !webview.includes('from "../../state/featurePack/contributions"'),
  "ExtensionWebview must not import contributions directly (use extensionConfig facade)",
);
// iframe 命中缓存时可能比 onMounted 更快发出 afm:ready —— message 监听必须
// 在 setup 阶段同步挂上，否则唯一的握手包丢失，页面永久空白。
assert.ok(
  webview.indexOf('window.addEventListener("message", onMessage)') < webview.indexOf("onMounted(() => {"),
  "the message listener must be registered before onMounted to not miss afm:ready",
);
const sdk = read("src/webview/sdk.ts");
assert.ok(
  sdk.includes("permissions.includes(command)"),
  "the page-side SDK must surface undeclared commands as errors, not silent failures",
);
assert.equal(
  json("package.json").scripts["build:pack-ui"] !== undefined,
  true,
  "pack UI is built separately (vite.webview.config.ts) — the script must exist",
);

const actions = read("src/components/extensions/ExtensionActionsPanel.vue");
assert.ok(
  actions.includes("invokeExtensionHook"),
  "the hook button must call invokeExtensionHook (no direct invoke duplication)",
);
assert.ok(
  read("src/components/extensions/ExtensionsPacksSection.vue").includes("ExtensionActionsPanel"),
  "pack rows must surface their declared hooks as action buttons",
);
// 配置改由各扩展自带页承载（中心「服务配置」分区已下线）：每个 service pack 页
// 必须内嵌 PackConfigForm，与中心页共用同一 settings key；同时 ExtensionsView 不得
// 再出现已退役的 config 分区。
for (const view of [
  "src/packs/file-gateway/FileGatewayView.vue",
  "src/packs/knowledge/KnowledgeView.vue",
  "src/packs/tool-runtime/ToolRuntimeView.vue",
  "src/packs/ditto/DittoView.vue",
]) {
  assert.ok(
    read(view).includes("PackConfigForm"),
    `${view} must host its own PackConfigForm (central 服务配置 page removed)`,
  );
}
assert.ok(
  !extensionsView.includes("extensions.sections.config"),
  "ExtensionsView must not keep the retired central 服务配置 section",
);

// --- 5. webview asset pipeline ---------------------------------------------------------------
const tauriConf = json("src-tauri/tauri.conf.json");
assert.equal(
  tauriConf.app?.security?.assetProtocol?.enable,
  true,
  "assetProtocol must be enabled or every extension page renders blank",
);
assert.ok(
  (tauriConf.app?.security?.assetProtocol?.scope ?? []).some((s) => s.includes("feature-packs")),
  "assetProtocol scope must stay limited to the installed packs directory",
);
assert.ok(
  /tauri\s*=\s*\{[^}]*"protocol-asset"/.test(read("src-tauri/Cargo.toml")),
  "the `protocol-asset` cargo feature must stay on (tauri-build hard-fails without it)",
);

// 页面源码入口（产物 `packs/<id>/ui/` 是构建结果，已 gitignore，故只钉源码与构建通道）。
for (const pack of PACKS) {
  assert.ok(
    existsSync(join(root, "src/packs", pack, "webview/main.ts")),
    `src/packs/${pack}/webview/main.ts must exist (page entry for the pack's UI)`,
  );
  assert.ok(
    existsSync(join(root, "src/packs", pack, "webview/index.html")),
    `src/packs/${pack}/webview/index.html must exist (manifest points at the built copy)`,
  );
}
assert.ok(
  existsSync(join(root, "vite.webview.config.ts")),
  "vite.webview.config.ts must exist — pages are built separately from the host",
);
assert.ok(
  read(".gitignore").includes("packs/*/ui/"),
  "packs/<id>/ui/ is a build artifact — it must stay out of git",
);

// 产物是 gitignore 的，打包前没跑 build:pack-ui 就会发出一个没有页面的 zip。
// 打包脚本必须自己挡这一手，而不是靠人记得。
const packager = read("scripts/package-feature-packs.mjs");
for (const needle of ["assertWebviewAssets", "build:pack-ui", "contributions?.webviews"]) {
  assert.ok(
    packager.includes(needle),
    `scripts/package-feature-packs.mjs must refuse packs whose webview assets are missing (${needle})`,
  );
}
assert.ok(
  /assertWebviewAssets\(p, dryRun\)/.test(packager),
  "the packager must run the webview-asset check for every pack, dry-run included",
);

// --- 5b-2. 线上 feed 打包通道（publish-feed）---------------------------------------------------
// 线上包少一样东西（页面 / upstream 源码）就是「装完不能用」，必须在打包期硬失败。
const feedBuilder = read("scripts/build_pack_feed.py");
for (const needle of [
  '"publish-feed"',
  "PACK_UPSTREAM",
  "ui/index.html missing",
  "missing upstream source",
  "def publish_feed",
]) {
  assert.ok(
    feedBuilder.includes(needle),
    `build_pack_feed.py publish-feed must keep ${needle}`,
  );
}
// 打包读的是上游工作树，不是远程。不校验就会把「落后远程 / 本地没提交」的代码发上线，
// 而且事后看不出来——所以来源闸门必须是 publish-feed 的一部分，且默认拒绝。
for (const needle of [
  "def git_source_state",
  "def check_source_release_ready",
  "--allow-stale",
  "--allow-unpushed",
  ".feed-src.json",
]) {
  assert.ok(
    feedBuilder.includes(needle),
    `publish-feed must keep the source-provenance guard (${needle})`,
  );
}
assert.ok(
  /check_source_release_ready\(name, repo, args\)/.test(feedBuilder),
  "publish-feed must run the source guard for every pack before copying src",
);
// 上游工作副本里的 __pycache__ / *.pyc 不该进 zip：换台机器全是垃圾，还让包变大。
assert.ok(
  /ARCHIVE_SKIP_DIRS[\s\S]{0,200}__pycache__/.test(feedBuilder),
  "zip_pack_dir must skip __pycache__",
);
assert.ok(
  /ARCHIVE_SKIP_SUFFIXES[\s\S]{0,80}\.pyc/.test(feedBuilder),
  "zip_pack_dir must skip *.pyc",
);
// src/ data/ deps/ 都是可重建的构建中间态 → 真删；走回收站在无回收站的盘上会直接失败。
assert.ok(
  feedBuilder.includes("_rmtree_build_dir") && !/shutil\.rmtree\(deps\)/.test(feedBuilder),
  "build intermediates must go through _rmtree_build_dir, not shutil.rmtree(deps)",
);

// --- 5c. 安装即启用 + 本地 feed 端到端 --------------------------------------------------------
// 装完落在「已安装待启用」等于把安装拆成两步，用户还得自己找开关。默认启用是行为契约：
// 新装必须 Enabled 且落盘，否则重启后又变回 Installed。
const hostSource = read("src-tauri/src/extension_host/host.rs");
for (const needle of [
  "fn enable_after_install",
  "self.enable_after_install(&mut record)",
  "fresh_install_is_enabled_without_a_second_step",
]) {
  assert.ok(
    hostSource.includes(needle),
    `host.rs must enable a fresh install in one step (${needle})`,
  );
}
assert.ok(
  read("src-tauri/src/extension_host/types.rs").includes("pub enabled: bool"),
  "InstallablePack must expose `enabled` so the store can tell 已安装 from 已启用",
);
const feedE2E = "src-tauri/src/extension_host/feed_e2e.rs";
assert.ok(existsSync(join(root, feedE2E)), `${feedE2E} must exist (local feed end-to-end)`);
assert.ok(
  read("src-tauri/src/extension_host/mod.rs").includes("mod feed_e2e"),
  "the local-feed e2e module must be wired in mod.rs",
);
const feedE2ESource = read(feedE2E);
for (const needle of [
  "TcpListener::bind",
  "sha256_hex",
  "install_pack_from_feed",
  "ExtensionRuntimeState::Enabled",
  "ui/index.html",
]) {
  assert.ok(
    feedE2ESource.includes(needle),
    `the local feed e2e must exercise the real chain, not mocks (${needle})`,
  );
}
// 安装/升级下载走 store.rs 的两个真网络函数。ureq 默认无超时：连接一旦停滞，
// spawn_blocking 里的安装 promise 永不落地，前端 busyId 锁永不释放——横幅永远
// 「正在更新…」且所有按钮禁用。真网络函数必须显式配超时。
const storeRsNet = read("src-tauri/src/managed_dependency/store.rs");
assert.ok(
  /fn fetch_manifest_text[\s\S]*?timeout_global\(/.test(storeRsNet),
  "fetch_manifest_text must bound the manifest fetch with a global timeout (a stalled fetch hangs the install spinner forever)",
);
assert.ok(
  /fn http_get_bytes[\s\S]*?timeout_connect\([\s\S]*?timeout_per_read\(/.test(storeRsNet),
  "http_get_bytes must bound connect + read stalls (a stalled download hangs the install spinner forever)",
);
const storeSource = read("src/components/extensions/ExtensionsPacksSection.vue");
for (const needle of ["enabled: boolean", 't("extensions.storeEnabled")']) {
  assert.ok(
    storeSource.includes(needle),
    `the pack row must say 已启用 rather than a blanket 已安装 (${needle})`,
  );
}
for (const locale of ["en", "zh-CN", "zh-TW", "ja", "de", "fr"]) {
  const copy = json(`src/i18n/locales/${locale}.json`).extensions?.storeEnabled;
  assert.ok(
    typeof copy === "string" && copy.length > 0,
    `locale ${locale} is missing extensions.storeEnabled`,
  );
}

// --- 6. six-locale strings -------------------------------------------------------------------
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const REQUIRED_KEYS = [
  "actionsTitle",
  "actionsMeta",
  "actionRunning",
  "actionHandler",
  "actionResultTitle",
  "actionResultEmpty",
  "webviewUnavailable",
  "packLazyActivation",
  "packLazyActivationHint",
  "noticePackLazyOn",
  "noticePackLazyOff",
];
for (const locale of LOCALES) {
  const doc = json(`src/i18n/locales/${locale}.json`);
  const extensions = doc.extensions ?? {};
  for (const key of REQUIRED_KEYS) {
    assert.ok(
      typeof extensions[key] === "string" && extensions[key].length > 0,
      `locale ${locale} is missing extensions.${key}`,
    );
  }
  // 文件网关页面（三扩展里唯一新建的页面）——缺键会让标题直接显示 key。
  assert.ok(
    typeof doc.nav?.fileGateway === "string" && doc.nav.fileGateway.length > 0,
    `locale ${locale} is missing nav.fileGateway`,
  );
  const page = doc.fileGatewayPage ?? {};
  for (const key of [
    "title",
    "meta",
    "service",
    "start",
    "startingNow",
    "started",
    "statusOnline",
    "statusOffline",
    "serviceUrl",
    "managedHint",
    "configHeading",
  ]) {
    assert.ok(
      typeof page[key] === "string" && page[key].length > 0,
      `locale ${locale} is missing fileGatewayPage.${key}`,
    );
  }
}

// --- 7. no orphaned v2 artifacts -------------------------------------------------------------
const extDir = join(root, "src-tauri/src/extension_host");
for (const name of readdirSync(extDir)) {
  assert.ok(!name.endsWith(".rs.orig"), `stray backup file in extension_host: ${name}`);
}

// --- 8. 按需加载（activationEvents 惰性激活）与 Webview CSP 接线 --------------------------------
const hostCommands = read("src-tauri/src/extension_host/commands.rs");
const libRs = read("src-tauri/src/lib.rs");
const managedCommands = read("src-tauri/src/managed_dependency/commands.rs");
const packsSection = read("src/components/extensions/ExtensionsPacksSection.vue");
const webviewVue = read("src/components/extensions/ExtensionWebview.vue");

for (const cmd of [
  "extension_host_set_pack_lazy",
  "extension_host_activate_pack",
  "extension_host_read_webview_html",
]) {
  assert.ok(
    hostCommands.includes(`pub fn ${cmd}`) || hostCommands.includes(`pub async fn ${cmd}`),
    `extension_host commands.rs must define ${cmd}`,
  );
  assert.ok(
    libRs.includes(cmd),
    `lib.rs invoke_handler must register ${cmd}`,
  );
}
// 后端门控 / 激活链锚点（行为由 extension_host::activation / host / webview_doc 的 cargo 测试把守）
assert.ok(
  managedCommands.includes("pack_auto_start_allowed") &&
    managedCommands.includes("activate_pack_on_demand"),
  "managed_dependency commands must gate auto-ensure on pack_auto_start_allowed and wake on demand",
);
assert.ok(
  read("src-tauri/src/extension_host/activation.rs").includes(
    "pub fn should_auto_start",
  ),
  "activation.rs must own should_auto_start",
);
assert.ok(
  read("src-tauri/src/extension_host/webview_doc.rs").includes(
    "pub fn read_webview_html",
  ),
  "webview_doc.rs must own read_webview_html",
);
// Packs 分区：逐包按需加载复选框 + 调用命令 + 失败回滚
assert.ok(
  packsSection.includes("onPackLazyChange") &&
    packsSection.includes('"extension_host_set_pack_lazy"'),
  "ExtensionsPacksSection must wire the per-pack 按需加载 checkbox to extension_host_set_pack_lazy",
);
assert.ok(
  packsSection.includes("packLazyActivationOf") &&
    packsSection.includes("noticePackLazyOn") &&
    packsSection.includes("noticePackLazyOff"),
  "ExtensionsPacksSection must read lazy state and toast both toggle directions",
);
// ExtensionWebview：srcdoc + 注入 CSP 文档 + 打开页面发 onView 激活信号
assert.ok(
  webviewVue.includes("buildWebviewDocument") &&
    webviewVue.includes(":srcdoc=") &&
    webviewVue.includes('"extension_host_read_webview_html"'),
  "ExtensionWebview must load srcdoc via extension_host_read_webview_html + buildWebviewDocument",
);
assert.ok(
  webviewVue.includes("extension_host_activate_pack") &&
    webviewVue.includes("onView:"),
  "ExtensionWebview must send onView:<webviewId> via extension_host_activate_pack on open",
);

console.log(
  `extension-host-v2: ok (${PACKS.length} shipped packs on afm-extension.1, ` +
    `${REQUIRED_KEYS.length} strings × ${LOCALES.length} locales)`,
);
