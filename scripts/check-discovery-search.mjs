// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const types = readFileSync(join(root, "src-tauri/src/discovery/types.rs"), "utf8");
const service = readFileSync(join(root, "src-tauri/src/discovery/service.rs"), "utf8");
const blacklist = readFileSync(join(root, "src-tauri/src/discovery/blacklist.rs"), "utf8");
const modRs = readFileSync(join(root, "src-tauri/src/discovery/mod.rs"), "utf8");
const defaults = readFileSync(join(root, "src-tauri/src/settings/defaults.rs"), "utf8");
const view = readFileSync(join(root, "src/views/DiscoveryView.vue"), "utf8");
const files = readFileSync(join(root, "src/search/sources/files.ts"), "utf8");
const panel = readFileSync(join(root, "src/components/command/CommandPanel.vue"), "utf8");
const settingsView = readFileSync(join(root, "src/views/SettingsView.vue"), "utf8");
const settingsUi = readFileSync(join(root, "src/state/settingsUi.ts"), "utf8");
const fields = readFileSync(join(root, "src/i18n/settingsFields.ts"), "utf8");
const en = JSON.parse(readFileSync(join(root, "src/i18n/locales/en.json"), "utf8"));
const zh = JSON.parse(readFileSync(join(root, "src/i18n/locales/zh-CN.json"), "utf8"));

assert.ok(types.includes("DiscoveryIndexState"));
assert.ok(types.includes("estimated_item_count"));
assert.ok(types.includes("blacklist"));
assert.ok(service.includes("set_blacklist"));
assert.ok(service.includes("estimate_item_count"));
assert.ok(
  /estimated_item_count:\s*None/.test(service),
  "status() must not embed empty-query estimate (AIA-182)",
);
assert.ok(blacklist.includes("path_is_blacklisted"));
assert.ok(modRs.includes("discovery_set_blacklist"));
assert.ok(modRs.includes("discovery_estimate_count"));
assert.ok(defaults.includes('"core.discoveryBlacklist"'));
assert.ok(fields.includes('"core.discoveryBlacklist"'));
assert.ok(view.includes("discovery_set_blacklist"));
assert.ok(view.includes("discovery_estimate_count"));
assert.ok(view.includes("refreshEstimate"));
assert.match(modRs, /#\[tauri::command\]\s+pub fn discovery_search\(/);
assert.match(view, /invoke<DiscoverySearchResult>\("discovery_search"/);
assert.match(view, /if \(!isIndexedEngine\(response\.engine\)\)[\s\S]*?return;[\s\S]*?result\.value = response/);
assert.ok(!view.includes("result.value = await invoke<DiscoverySearchResult>"));
assert.ok(view.includes('v-if="indexUnavailable"') && view.includes("searchPalette.status.filesUnavailable"));
assert.match(view, /v-else-if="error"/);
assert.match(files, /async searchAll\([\s\S]*?if \(!isIndexedEngine\(result\.engine\)\) throw/);
assert.match(files, /async search\([\s\S]*?if \(!isIndexedEngine\(result\.engine\)\)\s*return \{ status: "unavailable"/);
assert.ok(panel.includes("allError") && panel.includes("searchPalette.status.filesUnavailable"));
assert.ok(view.includes("blacklistDraft"));
assert.ok(view.includes("engine-card"));
assert.ok(view.includes("selectEngineCard"));
assert.ok(view.includes("data-engine-config"));
assert.ok(!view.includes("status.detail"), "Discovery must not show raw status.detail");
assert.ok(!/engine-chip[\s\S]*activeEngine/.test(view), "no raw activeEngine chip");
// FIL-59/65/77：通用设置页的隐藏键改由 settingsUi.ts 集中声明（黑名单/Everything 在设置→搜索分区编辑）。
assert.ok(settingsUi.includes('"core.discoveryBlacklist"'));
assert.ok(settingsUi.includes('"core.everythingPreferred"'));
assert.ok(settingsView.includes("isSettingsUiHiddenKey"));
assert.ok(settingsView.includes("SearchSettingsPanel") || settingsView.includes("sectionSearch"));
assert.equal(en.discovery.engines.everything, "Everything");
assert.equal(zh.discovery.engines.fallback, "备用搜索");
assert.equal(zh.discovery.blacklistTitle, "排除文件夹");
assert.ok(en.settings.fields.core.discoveryBlacklist.title.length > 0);

console.log("Discovery index/blacklist + engine cards checks OK (AIA-61/87/89/182).");
