// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * S3 操作手册（ADR 0041）：包根探测、知识页入口、通用 Markdown 弹窗打开通道。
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

const lib = read("src-tauri/src/lib.rs");
assert.ok(
  lib.includes("extension_host_pack_usage_handbook_available"),
  "探测命令已注册",
);
assert.ok(
  lib.includes("extension_host_read_pack_usage_handbook"),
  "读取命令已注册",
);

const knowledgeView = read("src/packs/knowledge/KnowledgeView.vue");
assert.ok(
  knowledgeView.includes("extension_host_pack_usage_handbook_available"),
  "知识页探测已安装包根手册",
);
assert.ok(
  knowledgeView.includes("openPackUsageHandbook"),
  "知识页打开手册入口",
);
assert.ok(
  knowledgeView.includes('t("knowledgePage.openUsageHandbook")'),
  "知识页操作手册 i18n 键",
);
assert.ok(
  !knowledgeView.includes("openKnowledgeDoc"),
  "知识页不得走 openKnowledgeDoc",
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

const appShell = read("src/components/shell/AppShell.vue");
assert.ok(appShell.includes("MarkdownDocumentDialog"), "AppShell 挂载通用弹窗");

const handbookPath = join(root, "packs/knowledge/docs/usage.md");
assert.ok(existsSync(handbookPath), "knowledge 包须含 docs/usage.md");

const feed = read("scripts/build_pack_feed.py");
assert.ok(
  /"knowledge":\s*\{[^}]*"include":\s*\[[^\]]*"docs"/.test(feed),
  "publish_feed 须把上游 docs 打进 knowledge 包",
);

console.log("check-extension-usage-handbook OK");