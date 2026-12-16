// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * S1 建库作业（ADR 0040）：宿主 dry-run/apply 契约 + 知识扩展页建库分区静态针。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const pure = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/knowledge-build-job-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
assert.equal(pure.status, 0, `knowledge-build-job-checks failed:\n${pure.stdout}\n${pure.stderr}`);

const cargo = spawnSync(
  "cargo",
  [
    "test",
    "--lib",
    "knowledge_build_job",
    "--manifest-path",
    join(root, "src-tauri/Cargo.toml"),
    "--",
    "--nocapture",
  ],
  { cwd: root, encoding: "utf8" },
);
assert.equal(cargo.status, 0, `cargo knowledge_build_job tests failed:\n${cargo.stdout}\n${cargo.stderr}`);

const rust = read("src-tauri/src/knowledge_build_job.rs");
assert.ok(rust.includes("pub async fn knowledge_build_job_run"), "建库 Tauri 命令");
assert.ok(rust.includes("awam_knowledge.km_pipeline"), "须调用 km_pipeline");
assert.ok(rust.includes("awam_knowledge.wizard"), "须调用 wizard 写源配置");
assert.ok(rust.includes('"keep"'), "非交互删除项须为 keep");
// ADR 0043：源 id 由真源派生 + 只读探测，单一来源（Rust 复刻 suggest_id）。
assert.ok(rust.includes("pub fn suggest_source_id"), "源 id 须由 Rust 派生");
assert.ok(rust.includes("fn classify_probe"), "新建/更新/错配须纯逻辑可测");
assert.ok(rust.includes("pub async fn knowledge_source_probe"), "探测 Tauri 命令");

const lib = read("src-tauri/src/lib.rs");
assert.ok(lib.includes("knowledge_build_job::knowledge_build_job_run"), "命令已注册");
assert.ok(
  lib.includes("knowledge_build_job::knowledge_source_probe"),
  "探测命令已注册",
);

const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
assert.ok(
  webviewApi.includes('"knowledge_build_job_run"'),
  "webview 白名单须放行建库命令",
);
assert.ok(
  webviewApi.includes('"knowledge_source_probe"'),
  "webview 白名单须放行探测命令",
);

const packJson = read("packs/knowledge/pack.json");
assert.ok(
  packJson.includes("knowledge_build_job_run"),
  "knowledge webview permissions 须声明建库命令",
);
assert.ok(
  packJson.includes("knowledge_source_probe"),
  "knowledge webview permissions 须声明探测命令",
);

const view = read("src/packs/knowledge/KnowledgeView.vue");
assert.ok(
  view.includes('t("knowledgePage.buildJob.heading")'),
  "知识页须有建库作业分区标题",
);
assert.ok(
  view.includes("knowledge_build_job_run"),
  "知识页须 invoke 建库命令",
);
assert.ok(
  view.includes("knowledge_source_probe"),
  "知识页须 invoke 探测命令以派生源 id",
);
assert.ok(
  view.includes("KNOWLEDGE_SOURCE_ID_SETTING"),
  "建库保存须把派生源 id 写回索引配置",
);
assert.ok(
  view.includes("knowledgePage.sectionContent"),
  "内容索引分区仍须保留（6b29749 四段式重排后原索引配置分区并入内容索引）",
);
assert.ok(view.includes("validateBuildJobForm"), "页内须走共享校验");
assert.ok(view.includes("syncBuildJobFromIndexConfig"), "建库区须从索引配置同步源 id/数据根");
assert.ok(view.includes("onIndexConfigSaved"), "索引配置保存后须回写建库区");
assert.ok(!view.includes('id="build-source-id"'), "建库区不得再提供可编辑源 id 输入");
assert.ok(!view.includes('id="build-data-root"'), "建库区不得再提供可编辑数据根输入");
assert.ok(view.includes("browseFolder"), "真源/工作副本须支持目录选取");
assert.ok(
  read("vite.webview.config.ts").includes("shims/pluginDialog"),
  "知识页 webview 构建须使用 dialog shim",
);
assert.ok(
  read("src/webview/shims/pluginDialog.ts").includes("afm.pickDirectory"),
  "目录选取须经宿主桥",
);
assert.ok(
  read("src/packs/knowledge/knowledgeBuildJob.ts").includes("KNOWLEDGE_SOURCE_ID_SETTING"),
  "共享 setting key 须集中定义",
);

console.log("check-knowledge-build-job: ok");