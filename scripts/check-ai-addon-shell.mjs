// SPDX-License-Identifier: GPL-3.0-or-later
// AIA-214 / A1 + AIA-215 / A2: AI Add-on shell + Agent Target registry boundary.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const rustAi = read("src-tauri/src/ai/mod.rs");
const agents = read("src-tauri/src/ai/agents.rs");
const skills = read("src-tauri/src/ai/skills.rs");
const lib = read("src-tauri/src/lib.rs");
const sections = read("src/ai/sections.ts");
const index = read("src/ai/index.ts");
const view = read("src/views/AiView.vue");
const panel = read("src/ai/AgentTargetsPanel.vue");
const skillsPanel = read("src/ai/SkillsLibraryPanel.vue");
const router = read("src/router/index.ts");
const sideNav = read("src/shell/sideNav.ts");
const registry = read("src/commands/registry.ts");
const projectAiPanel = read("src/ai/ProjectAiPanel.vue");
const projectAiRust = read("src-tauri/src/ai/project_ai.rs");

assert.ok(lib.includes("mod ai;"), "lib.rs must declare AI Add-on module");
assert.ok(lib.includes("ai::ai_addon_status"), "ai_addon_status must be registered");
assert.ok(lib.includes("ai::ai_agent_targets_list"), "agent list IPC");
assert.ok(lib.includes("ai::ai_agent_targets_set_enabled"), "agent enable IPC");
assert.ok(lib.includes("ai::ai_agent_targets_upsert_custom"), "agent custom IPC");
assert.ok(lib.includes("ai::ai_agent_targets_update"), "agent update IPC");
assert.ok(lib.includes("ai::ai_agent_targets_remove"), "agent remove IPC");
assert.ok(lib.includes("ai::ai_agent_targets_discover"), "agent discover IPC");
assert.ok(lib.includes("ai::ai_skills_library_get"), "skills library IPC");
assert.ok(lib.includes("ai::ai_skills_import"), "skills import IPC");
assert.ok(lib.includes("ai::ai_skills_remove"), "skills remove IPC");
assert.ok(lib.includes("ai::ai_skills_library_set_root"), "skills root IPC");
assert.ok(lib.includes("ai::ai_skills_deploy"), "skills deploy IPC");
assert.ok(lib.includes("ai::ai_skills_undeploy"), "skills undeploy IPC");
assert.ok(lib.includes("ai::ai_skills_search_project"), "skills project search IPC");
assert.ok(lib.includes("ai::ai_mcp_catalog_list"), "mcp catalog list IPC");
assert.ok(lib.includes("ai::ai_mcp_catalog_upsert"), "mcp catalog upsert IPC");
assert.ok(lib.includes("ai::ai_mcp_deploy"), "mcp merge deploy IPC");
assert.ok(lib.includes("ai::ai_mcp_undeploy"), "mcp undeploy IPC");
assert.ok(lib.includes("ai::ai_harness_init"), "harness init IPC");
assert.ok(lib.includes("ai::ai_providers_list"), "providers list IPC");
assert.ok(lib.includes("ai::ai_providers_upsert_compatible"), "providers compatible IPC");
assert.ok(lib.includes("ai::ai_project_open_editor"), "project open editor IPC");
assert.ok(lib.includes("ai::ai_project_deployments"), "project deployments IPC");
assert.ok(rustAi.includes("managed_ids_in_file"), "read-only MCP status scan");
assert.ok(projectAiRust.includes("pub fn enabled_agent_ids"), "read-only project agent ids");

assert.ok(
  rustAi.includes("AI Add-on") && rustAi.includes("ADR 0007"),
  "Rust AI module must document Core vs Add-on boundary",
);
assert.ok(rustAi.includes("mod harness"), "harness module");
assert.ok(rustAi.includes("mod providers"), "providers module");
assert.ok(rustAi.includes("mod open_editor"), "open_editor module");
assert.ok(rustAi.includes('"agents"'), "agents section id");
assert.ok(agents.includes("ai-config.json"), "APPDATA AI config file");
assert.ok(agents.includes("mcp_usage_prompt"), "MCP usage prompt field");
assert.ok(
  agents.includes("placeholder") || agents.includes("Placeholder"),
  "MCP prompt must be documented as placeholder",
);
assert.ok(agents.includes("global_skills_dir"), "global skills dir");
assert.ok(skills.includes("SKILL.md"), "SKILL.md gate");
assert.ok(skills.includes("ERR_SKILL_MANIFEST_MISSING"), "manifest missing error");
assert.ok(skills.includes(String.raw`.agents\skills`) || skills.includes(".agents"), "default library path");
const deploy = read("src-tauri/src/ai/deploy.rs");
assert.ok(deploy.includes("mklink"), "A4 Junction deploy via mklink /J");
assert.ok(deploy.includes("search_project_skills"), "project skill search");

assert.ok(index.includes("AI_MENU_SECTIONS"), "src/ai public export");
assert.ok(index.includes("aiAddonStatus"), "typed client re-exported from index");
assert.ok(sections.includes('id: "providers"'));
assert.ok(sections.includes('id: "mcp"'));
assert.ok(sections.includes('id: "skills"'));
assert.ok(sections.includes('id: "agents"'));
assert.ok(sections.includes('id: "harness"'));
assert.ok(
  rustAi.includes('"providers"') &&
    rustAi.includes('"mcp"') &&
    rustAi.includes('"skills"') &&
    rustAi.includes('"agents"') &&
    rustAi.includes('"harness"'),
  "Rust AI section ids include Providers/Agents/MCP/Skills/Harness",
);
const client = read("src/ai/client.ts");
assert.ok(client.includes('"ai_addon_status"'), "typed client: addon status");
assert.ok(client.includes('"ai_agent_targets_list"'), "typed client: agent list");
assert.ok(client.includes('"ai_skills_import"'), "typed client: skills import");
assert.ok(client.includes('"ai_skills_deploy"'), "typed client: skills deploy");
assert.ok(client.includes('"ai_skills_search_project"'), "typed client: skills search");
assert.ok(client.includes('"ai_mcp_deploy"'), "typed client: mcp deploy");
assert.ok(client.includes('"ai_harness_init"'), "typed client: harness");
assert.ok(client.includes('"ai_providers_list"'), "typed client: providers list");
assert.ok(client.includes('"ai_providers_upsert_compatible"'), "typed client: providers compatible");
assert.ok(client.includes('"ai_project_open_editor"'), "typed client: open editor");
// AIA-263: left nav + Fluent selected UI (not purple-on-white / outline-only).
// 0f23a891 a11y: <aside role="tablist"> -> <nav aria-label>; role="tab"/aria-selected -> aria-current.
assert.ok(view.includes('<nav class="ai-nav'), "AI settings left nav landmark");
assert.ok(view.includes("aria-current"), "AI section nav active via aria-current");
assert.ok(view.includes("ai-nav-item--active"), "section nav selected class");
assert.ok(view.includes("fluent-color-fill-selected"), "Fluent selected fill on nav");
assert.ok(view.includes("data-ai-nav"), "nav items expose section ids");
assert.ok(view.includes("AgentTargetsPanel"));
assert.ok(view.includes("SkillsLibraryPanel"));
assert.ok(view.includes("aiAddonStatus"), "AiView uses typed client");
assert.ok(panel.includes("aiAgentTargetsList"));
assert.ok(panel.includes("mcpUsagePrompt"));
assert.ok(panel.includes("agents-list-item--active"), "agent row selected class");
assert.ok(panel.includes("fluent-color-fill-selected"), "agent selected uses Fluent fill");
assert.ok(skillsPanel.includes("aiSkillsImport"));
assert.ok(skillsPanel.includes("aiSkillsDeploy"));
// 3aa2fb8：面板改为单项目选择，项目搜索保留在 typed client 边界。
assert.ok(index.includes("aiSkillsSearchProject"));
assert.ok(skillsPanel.includes("skills-list-item--active"), "skill row selected class");
assert.ok(skillsPanel.includes("fluent-color-fill-selected"), "skill selected uses Fluent fill");
const mcpRs = read("src-tauri/src/ai/mcp.rs");
assert.ok(mcpRs.includes("afm__"), "managed MCP key prefix");
assert.ok(mcpRs.includes("mcpServers"), "mcpServers merge target");
assert.ok(mcpRs.includes("pub fn managed_ids_in_file"), "managed MCP ids reader");
assert.ok(view.includes("McpCatalogPanel"));
const mcpPanel = read("src/ai/McpCatalogPanel.vue");
assert.ok(mcpPanel.includes("aiMcpDeploy"));
assert.ok(mcpPanel.includes("mcp-list-item--active"), "mcp row selected class");
assert.ok(mcpPanel.includes("fluent-color-fill-selected"), "mcp selected uses Fluent fill");
// 项目 MCP / Skills：行首复选框 + 已添加状态 + 筛选唯一项回车切换。
assert.ok(client.includes('"ai_project_deployments"'), "typed client: deployments");
assert.ok(projectAiPanel.includes("refreshDeployments"), "deployment status refresh");
assert.ok(projectAiPanel.includes("project-ai-check"), "row-start checkbox");
assert.ok(projectAiPanel.includes("ai.project.added"), "added status marker");
assert.ok(projectAiPanel.includes("ai.project.notAdded"), "not-added status marker");
assert.ok(projectAiPanel.includes("toggleOnlyFiltered"), "Enter toggles the only filtered row");
assert.ok(projectAiPanel.includes("@keydown.enter.prevent"), "filter Enter handler");
// MCP：筛选后仍用 addedFirst；Skills：默认浏览 addedFirst，筛选时保持目录原序（避免勾选跳序）。
assert.ok(
  projectAiPanel.includes("addedFirst(matched"),
  "enabled MCP rows sort first (including filtered list)",
);
assert.ok(
  projectAiPanel.includes("return addedFirst([...skills.value]"),
  "enabled Skills rows sort first in default browse",
);
assert.ok(
  projectAiPanel.includes("正在筛选：命中项保持目录原序"),
  "Skills filter keeps catalog order while typing",
);
// Agent Target 是源头（ADR 0010 修订）：项目 chips / Harvest 源均按中央 enabled 过滤，
// 项目 fan-out 与项目内发现受中央 enabled 与 projectSkillsDir 真实配置驱动。
assert.ok(
  projectAiPanel.includes("filter((a) => a.enabled)"),
  "project chips driven by central enabled",
);
assert.ok(
  mcpPanel.includes("filter((a) => a.enabled)"),
  "mcp harvest source driven by central enabled",
);
assert.ok(
  skillsPanel.includes("filter((a) => a.enabled)"),
  "skills harvest source driven by central enabled",
);
assert.ok(projectAiRust.includes("t.enabled &&"), "project fan-out gated by central enabled");
const harvestRs = read("src-tauri/src/ai/harvest.rs");
assert.ok(
  harvestRs.includes("AI_HARVEST_AGENT_NOT_ENABLED"),
  "harvest rejects centrally disabled agent",
);
assert.ok(
  deploy.includes("central: &AiConfigDocument"),
  "project skill discovery is config-driven",
);
assert.ok(view.includes("HarnessInitPanel"));
const harness = read("src-tauri/src/ai/harness.rs");
assert.ok(harness.includes("AGENTS.md"), "writes AGENTS.md");
assert.ok(harness.includes("include_sdd"), "SDD option");
assert.ok(harness.includes("ERR_HARNESS_WORKSPACE"), "workspace gate");
const harnessPanel = read("src/ai/HarnessInitPanel.vue");
assert.ok(harnessPanel.includes("aiHarnessInit"));
assert.ok(harnessPanel.includes("includeSdd"));
assert.ok(harnessPanel.includes("reinforceContext"), "harness payload: CONTEXT.md note flag");
// Harness 与其他 AI 面板同一 UI 模式：目标 Workspace 从已知项目列表选，不手输绝对路径。
assert.ok(harnessPanel.includes("listProjectOptions"), "harness target picked from workspace list");
assert.ok(
  !harnessPanel.includes('type="text"'),
  "harness must not fall back to a free-text workspace path",
);
assert.ok(harnessPanel.includes('data-ai-panel="harness"'), "harness panel anchor");
assert.ok(harnessPanel.includes('role="switch"'), "harness options are Fluent switches");
assert.ok(harnessPanel.includes("aria-checked"), "harness switches expose checked state");
assert.ok(
  harnessPanel.includes("AI_HARNESS_WORKSPACE_INVALID") &&
    harnessPanel.includes("ai.harness.errorWorkspace"),
  "harness workspace error is localized",
);
// 区块标题/说明由 AI 视图的 section header 承担，面板内不得再叠一个同名标题。
assert.ok(!harnessPanel.includes("ai.harness.title"), "no duplicated panel title");
const enAi = JSON.parse(read("src/i18n/locales/en.json")).ai;
for (const key of ["pickProject", "noProjects", "running"]) {
  assert.ok(enAi.harness[key], `en locale: ai.harness.${key}`);
}
assert.ok(view.includes("ProvidersPanel"));
const providersRs = read("src-tauri/src/ai/providers.rs");
assert.ok(providersRs.includes("compatible"), "Compatible kind");
assert.ok(providersRs.includes("openai"), "OpenAI preset");
assert.ok(providersRs.includes("No billing"), "documents no billing panel");
const providersPanel = read("src/ai/ProvidersPanel.vue");
assert.ok(providersPanel.includes("aiProvidersList"));
assert.ok(providersPanel.includes("aiProvidersUpsertCompatible"));
assert.ok(providersPanel.includes("row--active"), "provider row selected class");
assert.ok(
  providersPanel.includes("fluent-color-fill-selected"),
  "provider selected uses Fluent fill",
);
const openEditor = read("src-tauri/src/ai/open_editor.rs");
assert.ok(openEditor.includes("CONTEXT.md"), "context-file tools open CONTEXT.md");
assert.ok(
  openEditor.includes("ide_launch"),
  "reuses the shared ide_launch open-tool registry",
);
const projectsView = read("src/views/ProjectsView.vue");
assert.ok(projectsView.includes("aiProjectOpenEditor"));
assert.ok(projectsView.includes("openInEditor"));
assert.ok(router.includes('path: "/ai"'));
assert.ok(sideNav.includes('id: "ai"'));
assert.ok(registry.includes('id: "view.ai"'));
const enLocale = read("src/i18n/locales/en.json");
assert.ok(enLocale.includes('"harness"'), "en locale has harness section");
assert.ok(
  !view.includes("#7c3aed") && !view.includes("purple"),
  "AI settings must not use purple-on-white accents",
);

const projectsMod = read("src-tauri/src/projects/mod.rs");
assert.ok(
  !projectsMod.includes("ai_agent_targets") &&
    !projectsMod.includes("ai_skills_") &&
    !projectsMod.includes("ai_harness_") &&
    !projectsMod.includes("ai_providers_") &&
    !projectsMod.includes("ai_project_open_editor"),
  "Core projects must not host AI Add-on IPC",
);

assert.ok(view.includes("onBeforeRouteLeave(canLeave)") && view.includes("await canLeave()"));
assert.ok(view.includes("@container ai-page") && view.includes("position: sticky"));
for (const source of [providersPanel, panel, mcpPanel, skillsPanel]) {
  assert.ok(source.includes("defineExpose({ canLeave })"), "分区切换必须保护草稿");
  assert.ok(source.includes("ai.editor.unsaved") && source.includes("common.cancel"));
  assert.ok(source.includes("@keydown.enter.prevent") && source.includes('type="search"'));
  assert.ok(source.includes(":aria-current") && !source.includes('role="option"'));
  assert.ok(source.includes("@container ai-panel"), "布局按面板可用宽度折叠");
}
for (const source of [providersPanel, panel, mcpPanel]) {
  assert.ok(source.includes("ai.editor.duplicateId") && source.includes("aiEntryId("));
  assert.ok(!source.includes("watch(selected,"), "开关或导入返回新对象时不得覆盖编辑内容");
}
assert.ok(providersPanel.includes('role="switch"') && providersPanel.includes(':aria-checked="row.enabled"'));
assert.ok(providersPanel.includes('type="password"') && providersPanel.includes('autocomplete="off"'));
assert.ok(mcpPanel.includes(':disabled="busy || dirty || !targetProjectPath"'));
const editorChecks = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/ai-editor-checks.ts")],
  { cwd: root, stdio: "inherit" },
);
assert.equal(editorChecks.status, 0, "AI 设置编辑行为检查失败");

const cargo = spawnSync(
  "cargo",
  ["test", "--manifest-path", "src-tauri/Cargo.toml", "ai::", "--", "--nocapture"],
  { cwd: root, encoding: "utf8" },
);
if (cargo.stdout) process.stdout.write(cargo.stdout);
if (cargo.stderr) process.stderr.write(cargo.stderr);
assert.equal(cargo.status, 0, "cargo test ai:: failed");

console.log(
  "AI Add-on checks OK (A1–A8 + AIA-263: shell · left-nav sections · selected Fluent UI · agents · skills · junction · MCP · harness · providers · open editor).",
);
