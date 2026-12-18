// SPDX-License-Identifier: GPL-3.0-or-later
// Inline rename baseline for Work Group / Project cards, AI Provider and MCP
// catalog entries: FE pure normalization + BE shared validator + surface wiring.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");

// --- FE pure normalization layer -------------------------------------------
const pure = read("src/state/displayName.ts");
assert.ok(pure.includes("export function normalizeDisplayName"));
assert.ok(pure.includes("export function checkDisplayName"));
assert.ok(pure.includes("export const DISPLAY_NAME_LIMITS"));
assert.ok(pure.includes('problem: "too-long"'));
assert.ok(pure.includes("Array.from(value).length"));
assert.ok(!pure.includes("invoke("), "display-name helper must stay pure");
assert.ok(!pure.includes(" from \"vue\""), "display-name helper must not import Vue reactivity");

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/inline-display-name-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "inline display-name behavior checks failed");

// --- Shared inline style ----------------------------------------------------
const css = read("src/styles/inline-name.css");
assert.ok(css.includes(".inline-name-input"));
assert.ok(css.includes("field-sizing: content"));
assert.ok(css.includes("overflow-x: auto"));
assert.ok(css.includes("white-space: nowrap"));
assert.ok(css.includes(".inline-name-input--fill"));
assert.ok(css.includes(".inline-name-input--title"));
const main = read("src/main.ts");
assert.ok(main.includes('./styles/inline-name.css'), "shared inline style must be imported");

// --- Work Groups / Projects: card dblclick + commit via shared helper -------
const wg = read("src/views/WorkGroupsView.vue");
const projects = read("src/views/ProjectsView.vue");
for (const [name, source, commit] of [
  ["workGroups", wg, "commitInlineRename"],
  ["projects", projects, "commitProjectInlineRename"],
]) {
  assert.ok(source.includes('from "../state/displayName"'), `${name} imports shared helper`);
  assert.ok(source.includes("normalizeDisplayName("), `${name} commits normalized name`);
  assert.ok(source.includes("startListRename("), `${name} keeps list rename entry`);
  assert.ok(
    /@dblclick\.stop="startListRename\(/.test(source),
    `${name} list card must support double-click rename`,
  );
  assert.ok(source.includes("inline-name-input--fill"), `${name} list input uses shared style`);
  assert.ok(source.includes("inline-name-input--title"), `${name} detail input uses shared style`);
  assert.ok(source.includes(commit), `${name} detail commit kept`);
  assert.ok(source.includes("invalidNameMessage("), `${name} reports invalid names`);
  assert.ok(source.includes(":maxlength=\"DISPLAY_NAME_LIMITS."), `${name} caps input length`);
}

// --- AI Provider: inline rename on compatible rows only --------------------
const providers = read("src/ai/ProvidersPanel.vue");
assert.ok(providers.includes('from "../state/displayName"'));
assert.ok(providers.includes("startProviderRename"));
assert.ok(providers.includes("commitProviderRename"));
assert.ok(providers.includes('@dblclick.stop="startProviderRename(row)"'));
assert.ok(providers.includes("row.kind !== \"compatible\""), "preset providers must stay read-only");
assert.ok(providers.includes("aiProvidersUpdate(row.id, { displayName: next })"));
assert.ok(providers.includes("inline-name-input provider-inline-rename"));
assert.ok(providers.includes("onProviderRenameBlur") || providers.includes("onProviderRename"));
assert.ok(providers.includes(':maxlength="DISPLAY_NAME_LIMITS.provider"'));
assert.ok(providers.includes("invalidNameMessage("));

// --- MCP catalog: inline rename on list entries ----------------------------
const mcp = read("src/ai/McpCatalogPanel.vue");
assert.ok(mcp.includes('from "../state/displayName"'));
assert.ok(mcp.includes("startMcpRename"));
assert.ok(mcp.includes("commitMcpRename"));
assert.ok(mcp.includes('@dblclick.stop="startMcpRename(entry)"'));
assert.ok(mcp.includes('id: entry.id,\n      displayName: next,\n      serverJson: entry.serverJson'),
  "MCP inline rename must preserve the server JSON and id");
assert.ok(mcp.includes("inline-name-input mcp-inline-rename"));
assert.ok(mcp.includes("onMcpRenameBlur"));
assert.ok(mcp.includes(':maxlength="DISPLAY_NAME_LIMITS.mcpCatalog"'));
assert.ok(mcp.includes("invalidNameMessage("));

// --- i18n parity for the shared rename hint --------------------------------
for (const locale of ["en", "de", "fr", "ja", "zh-CN", "zh-TW"]) {
  const json = JSON.parse(read(`src/i18n/locales/${locale}.json`));
  assert.ok(json.common.renameHint, `${locale} missing common.renameHint`);
  assert.ok(json.common.nameTooLong?.includes("{max}"), `${locale} missing nameTooLong`);
  assert.ok(json.common.nameInvalidChars, `${locale} missing nameInvalidChars`);
}

// --- BE: shared validator wired into every rename path ---------------------
const rules = read("src-tauri/src/name_rules.rs");
assert.ok(rules.includes("pub fn validate_display_name"));
assert.ok(rules.includes("pub enum DisplayNameError"));
assert.ok(rules.includes("TooLong"), "BE validator must enforce the length cap");
assert.ok(rules.includes("MAX_WORK_GROUP_NAME"));
assert.ok(rules.includes("MAX_PROJECT_DISPLAY_NAME"));
assert.ok(rules.includes("MAX_PROVIDER_DISPLAY_NAME"));
assert.ok(rules.includes("MAX_MCP_CATALOG_DISPLAY_NAME"));
assert.ok(rules.includes("length_counts_unicode_scalar_values_at_the_boundary"));
assert.ok(rules.includes("#[test]"), "shared validator needs cargo contract tests");
const lib = read("src-tauri/src/lib.rs");
assert.ok(lib.includes("mod name_rules;"));
for (const [file, needle] of [
  ["src-tauri/src/work_groups/sync.rs", "crate::name_rules::validate_display_name"],
  ["src-tauri/src/projects/lifecycle.rs", "crate::name_rules::validate_display_name"],
  ["src-tauri/src/ai/providers.rs", "crate::name_rules::validate_display_name"],
  ["src-tauri/src/ai/mcp.rs", "crate::name_rules::validate_display_name"],
]) {
  assert.ok(read(file).includes(needle), `${file} must use the shared validator`);
}

console.log("inline display-name checks OK (WG/Project cards + Provider + MCP).");
