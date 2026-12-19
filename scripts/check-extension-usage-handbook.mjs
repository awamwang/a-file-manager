// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * S3 操作手册（ADR 0041）：包根探测、四扩展页入口、通用 Markdown 弹窗打开通道。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const pure = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "scripts/pack-usage-handbook-checks.ts"],
  { cwd: root, encoding: "utf8" },
);
if (pure.status !== 0) {
  throw new Error(`pack-usage-handbook-checks failed:\n${pure.stdout}\n${pure.stderr}`);
}

const rustProbe = read("src-tauri/src/extension_host/usage_handbook.rs");
assert.ok(
  rustProbe.includes('pub const PACK_USAGE_HANDBOOK_REL: &str = "docs/usage.md"'),
  "Rust 约定路径 docs/usage.md",
);
assert.ok(
  rustProbe.includes("pub fn pack_usage_handbook_exists"),
  "Rust 探测函数",
);

const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
for (const cmd of [
  "extension_host_pack_usage_handbook_available",
  "extension_host_read_pack_usage_handbook",
]) {
  assert.ok(
    webviewApi.includes(`"${cmd}"`),
    `webview ALLOWED_COMMANDS 须包含 ${cmd}`,
  );
}

const protocol = read("src/webview/protocol.ts");
assert.ok(
  protocol.includes('"afm:open-pack-usage-handbook"'),
  "协议须声明宿主打开操作手册消息",
);
const webviewVue = read("src/components/extensions/ExtensionWebview.vue");
assert.ok(
  webviewVue.includes("afm:open-pack-usage-handbook") &&
    webviewVue.includes("openPackUsageHandbook"),
  "宿主须经 postMessage 打开 MarkdownDocumentDialog",
);
const mdShim = read("src/webview/shims/markdownDocument.ts");
assert.ok(
  mdShim.includes("afm.openPackUsageHandbook"),
  "扩展页手册 shim 须走 afm 桥",
);
const viteWebview = read("vite.webview.config.ts");
assert.ok(
  viteWebview.includes("state/markdownDocument") &&
    viteWebview.includes("shims/markdownDocument"),
  "webview 构建须替换 markdownDocument 为 shim",
);

const lib = read("src-tauri/src/lib.rs");
assert.ok(
  lib.includes("extension_host_pack_usage_handbook_available"),
  "探测命令已注册",
);
assert.ok(
  lib.includes("extension_host_read_pack_usage_handbook"),
  "读取命令已注册",
);

/** @param {string} viewPath @param {string} i18nKey */
function assertPackPageHandbook(viewPath, i18nKey) {
  const view = read(viewPath);
  assert.ok(
    view.includes("extension_host_pack_usage_handbook_available"),
    `${viewPath} 探测已安装包根手册`,
  );
  assert.ok(view.includes("openPackUsageHandbook"), `${viewPath} 打开手册入口`);
  assert.ok(view.includes(i18nKey), `${viewPath} 操作手册 i18n 键`);
}

assertPackPageHandbook(
  "src/packs/knowledge/KnowledgeView.vue",
  't("knowledgePage.openUsageHandbook")',
);
assert.ok(
  !read("src/packs/knowledge/KnowledgeView.vue").includes("openKnowledgeDoc"),
  "知识页不得走 openKnowledgeDoc",
);
assertPackPageHandbook(
  "src/packs/tool-runtime/ToolRuntimeView.vue",
  't("toolRuntime.openUsageHandbook")',
);
assertPackPageHandbook(
  "src/packs/file-gateway/FileGatewayView.vue",
  't("fileGatewayPage.openUsageHandbook")',
);
assertPackPageHandbook(
  "src/packs/ditto/DittoView.vue",
  't("dittoPage.openUsageHandbook")',
);

const mdDialog = read("src/components/markdown/MarkdownDocumentDialog.vue");
assert.ok(
  mdDialog.includes("markdown-document-dialog"),
  "通用 Markdown 文档弹窗组件",
);
assert.ok(
  mdDialog.includes("extension_host_read_pack_usage_handbook"),
  "弹窗经扩展宿主读包内文件",
);
assert.ok(
  !mdDialog.includes("KnowledgeSecretChip"),
  "手册弹窗不得挂载 vault chip",
);
assert.ok(
  !mdDialog.includes("knowledge_service_read_doc"),
  "手册弹窗不得走知识索引读文档",
);
assert.ok(!mdDialog.includes("openKnowledgeDoc"), "手册弹窗负针 openKnowledgeDoc");
// 弹窗模板复用了 KnowledgeDocDialog 的 knowledge-* 类名，但那套样式是 scoped 的、
// 不会作用到本组件 —— 本组件必须自带完整版式（遮罩/容器/正文排版），否则退化成裸排版。
assert.ok(
  /\.knowledge-dialog-backdrop\s*\{[^}]*position:\s*fixed/s.test(mdDialog),
  "手册弹窗须自带全屏遮罩样式（knowledge-* 样式在 KnowledgeDocDialog 内是 scoped 的）",
);
assert.ok(
  /\.knowledge-body\s*\{/.test(mdDialog) && /\.knowledge-doc\s*:deep\(h1\)/.test(mdDialog),
  "手册弹窗须自带正文排版样式",
);

const appShell = read("src/components/shell/AppShell.vue");
assert.ok(appShell.includes("MarkdownDocumentDialog"), "AppShell 挂载通用弹窗");

const packsSection = read("src/components/extensions/ExtensionsPacksSection.vue");
assert.ok(
  packsSection.includes("openPackUsageHandbook"),
  "Packs 列表须提供操作手册入口（已安装且包内存在手册的行）",
);
assert.ok(
  packsSection.includes("extension_host_pack_usage_handbook_available"),
  "Packs 列表须探测已安装包的操作手册",
);
assert.ok(
  packsSection.includes("packUsageHandbookEntryVisible"),
  "Packs 列表手册入口可见性须经共享纯判据",
);
assert.ok(
  packsSection.includes("row.installed && handbookAvailableIds.value[row.id]"),
  "Packs 列表操作手册入口须限定已安装且探测到手册的行（未安装包无本地手册文件）",
);
assert.ok(
  packsSection.includes('t("extensions.openUsageHandbook")'),
  "Packs 列表操作手册按钮须有 i18n 文案",
);

const extensionsView = read("src/views/ExtensionsView.vue");
assert.ok(
  extensionsView.includes("extension_host_pack_usage_handbook_available"),
  "扩展页标题栏须探测当前扩展包的 docs/usage.md",
);
assert.ok(
  extensionsView.includes("openPackUsageHandbook") &&
    extensionsView.includes('t("extensions.openUsageHandbook")'),
  "扩展页标题栏须提供操作手册入口（各扩展配置界面共用）",
);
assert.ok(
  extensionsView.includes("packUsageHandbookEntryVisible"),
  "扩展页标题栏手册入口可见性须经共享纯判据",
);
assert.ok(
  extensionsView.includes("activePackSection.value?.packId") &&
    extensionsView.includes("activeWebview.value?.packId"),
  "标题栏手册入口须按当前激活分区/webview 归属的 packId 解析（静态分区无入口）",
);
assert.ok(
  /class="ext-panel-head"[\s\S]*?ext-panel-handbook[\s\S]*?<\/header>/.test(extensionsView),
  "手册按钮须位于扩展面板标题栏（ext-panel-head）内",
);

for (const pack of ["knowledge", "tool-runtime", "file-gateway", "ditto"]) {
  const handbookPath = join(root, "packs", pack, "docs", "usage.md");
  assert.ok(existsSync(handbookPath), `${pack} 包须含 docs/usage.md`);
  const packJson = read(`packs/${pack}/pack.json`);
  for (const cmd of [
    "extension_host_pack_usage_handbook_available",
    "extension_host_read_pack_usage_handbook",
  ]) {
    assert.ok(packJson.includes(`"${cmd}"`), `${pack} webview permissions 须声明 ${cmd}`);
  }
}

const feed = read("scripts/build_pack_feed.py");
// 手册唯一来源 = packs/<id>/docs/usage.md。pack_src 会整目录覆盖 include 列出的目录，
// 所以上游三包的 include 不得带 "docs"，否则线上包手册被 upstream 那份替换、与本地漂移。
for (const pack of ["tool-runtime", "knowledge", "file-gateway"]) {
  const spec = new RegExp(`"${pack}":\\s*\\{[^}]*"include":\\s*\\[[^\\]]*"docs"`);
  assert.ok(
    !spec.test(feed),
    `publish_feed 不得把上游 docs 覆盖进 ${pack} 包（手册唯一来源是 packs 内那份）`,
  );
}
assert.ok(
  feed.includes('"tool-runtime": {"repo": "awam-tool-manager", "include": ["data"]}'),
  "tool-runtime 仍须 include data（list_tools 运行期数据，与手册无关）",
);

console.log("check-extension-usage-handbook OK");