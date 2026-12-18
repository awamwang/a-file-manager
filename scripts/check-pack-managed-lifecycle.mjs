// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 四服务型扩展页面共用托管生命周期 module 的回归门禁。
 * 纯匹配行为 + 四页/搜索源接线针脚。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pure = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "scripts/pack-managed-lifecycle-checks.ts"],
  { cwd: root, encoding: "utf8" },
);
if (pure.status !== 0) {
  throw new Error(`pack-managed-lifecycle-checks failed:\n${pure.stdout}\n${pure.stderr}`);
}

const core = read("src/state/packManagedLifecycleCore.ts");
assert.ok(core.includes("export function matchManagedPackRecord"), "core match export");
assert.ok(core.includes("export function managedPackJustSpawned"), "core justSpawned export");
assert.ok(!core.includes("invoke("), "core must stay pure");

const lifecycle = read("src/state/packManagedLifecycle.ts");
assert.ok(lifecycle.includes('"managed_dependency_ensure"'), "ensure uses managed_dependency_ensure");
assert.ok(lifecycle.includes("MANAGED_HEALTH_EVENT"), "health event constant");
assert.ok(lifecycle.includes("subscribeManagedPackHealth"), "subscribe export");

const tools = read("src/search/sources/tools.ts");
assert.ok(tools.includes("hasAddressablePackSection"), "tools source uses addressable predicate");
assert.ok(tools.includes("TOOL_RUNTIME_SECTION_ID"), "tools source keys off section id");
assert.ok(!tools.includes("toolRuntimeRouteContribution"), "legacy builtin-only ref must go");

const contributions = read("src/state/featurePack/contributions.ts");
assert.ok(!contributions.includes("toolRuntimeRouteContribution"), "contributions drops special ref");
assert.ok(!contributions.includes('entry === "builtin:tool-runtime"'), "no builtin-only finder");

const views = [
  ["file-gateway", "src/packs/file-gateway/FileGatewayView.vue", "any"],
  ["knowledge", "src/packs/knowledge/KnowledgeView.vue", "pack"],
  ["ditto", "src/packs/ditto/DittoView.vue", "pack"],
  ["tool-runtime", "src/packs/tool-runtime/ToolRuntimeView.vue", "pack"],
];
for (const [label, path, mode] of views) {
  const text = read(path);
  assert.ok(text.includes("packManagedLifecycle"), `${label} imports shared lifecycle`);
  assert.ok(text.includes("ensureManagedPack") || text.includes("listManagedPackRecord"), `${label} uses lifecycle helpers`);
  if (mode === "any") {
    assert.ok(text.includes('"any"') || text.includes("'any'"), `${label} listens in any mode`);
  } else {
    assert.ok(text.includes("subscribeManagedPackHealth"), `${label} subscribes via lifecycle`);
  }
  assert.ok(text.includes("ensureManagedPackOnOpen"), `${label} auto-connects on page open`);
}

// 后台守护：已启用托管扩展掉线/失败时按退避自动重试，用户显式停止不被反弹。
const commands = read("src-tauri/src/managed_dependency/commands.rs");
assert.ok(commands.includes("pub fn spawn_managed_supervisor"), "backend supervisor entry");
assert.ok(commands.includes("supervisor_should_ensure"), "supervisor decision");
assert.ok(commands.includes("supervisor_retry_backoff"), "supervisor retry backoff");
assert.ok(read("src-tauri/src/lib.rs").includes("spawn_managed_supervisor"), "supervisor wired at startup");
assert.ok(
  read("src-tauri/src/managed_dependency/registry.rs").includes("stopped_by_user"),
  "registry records explicit user stop",
);

const toolView = read("src/packs/tool-runtime/ToolRuntimeView.vue");
assert.ok(toolView.includes("ensureManagedPack"), "tool-runtime page starts via managed ensure");
assert.ok(!toolView.includes("ensureGateway"), "tool-runtime page must not call ensureGateway");

const client = read("src/packs/tool-runtime/client.ts");
assert.ok(client.includes("listManagedPackRecord"), "client binding uses lifecycle");
assert.ok(!client.includes("tool_runtime_ensure_gateway"), "client drops parallel ensure IPC");

const packJson = JSON.parse(read("packs/tool-runtime/pack.json"));
const perms = packJson.contributions.webviews[0].permissions;
assert.ok(perms.includes("managed_dependency_ensure"), "pack still may ensure");
assert.ok(!perms.includes("tool_runtime_ensure_gateway"), "webview no longer declares parallel ensure");

console.log("check-pack-managed-lifecycle: ok");
