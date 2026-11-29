// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0033 baseline gate: per-folder view memory (feature 1) + load system view (feature 2).
 *
 * ADR 0025 requires every external behavior to carry a baseline test in the same change.
 * The OS binary decoders are deliberately NOT here yet (see folder_view/system.rs), so this
 * gate pins the deterministic, already-shipped surface and executes the pure resolution:
 *   1. the four Tauri commands are registered in lib.rs;
 *   2. the frontend invokes exactly those names (ipc-parity covers the rest);
 *   3. settings keys + migration landed;
 *   4. the properties view panel + same-source refs + save + splitter are wired;
 *   5. resolution logic actually runs (folder-view-checks.ts, headless).
 * No cargo, no network, no e2e.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

// 1. backend registration
const lib = read("src-tauri/src/lib.rs");
assert.ok(lib.includes("mod folder_view;"), "folder_view module not declared in lib.rs");
for (const cmd of [
  "folder_view::folder_view_save",
  "folder_view::folder_view_load",
  "folder_view::folder_view_clear",
  "folder_view::folder_view_read_system",
  "folder_view::folder_view_probe_system",
]) {
  assert.ok(lib.includes(cmd), `command not registered in invoke_handler: ${cmd}`);
}

// 2. frontend invoke literals + integration points
const memory = read("src/state/folderViewMemory.ts");
for (const name of [
  "folder_view_load",
  "folder_view_save",
  "folder_view_clear",
  "folder_view_read_system",
]) {
  assert.ok(memory.includes(`"${name}"`), `folderViewMemory.ts must invoke ${name}`);
}
assert.ok(memory.includes("export async function saveCurrentFolderView"));
assert.ok(memory.includes("export async function applyFolderViewOnOpen"));
// feature-2 fixture probe (dev-only, registered command)
assert.ok(memory.includes('invoke("folder_view_probe_system"'), "probe command must be invoked from FE helper");
assert.ok(memory.includes("export async function probeSystemView"));
assert.ok(memory.includes("function applyResolvedView"), "refs applied non-persisting (no settings_set)");
assert.ok(!memory.includes('invoke("settings_set"'), "per-folder apply must never write the global default");
assert.ok(memory.includes("applyResolvedView(resolved)"));

const browse = read("src/state/navigatorBrowse.ts");
assert.ok(browse.includes('from "./folderViewMemory.ts"'), "navigatorBrowse imports the view module");
assert.ok(
  (browse.match(/applyFolderViewOnOpen\(/g) ?? []).length >= 2,
  "navigateTo must apply the folder view on both warm + fresh listing paths",
);

const core = read("src/state/folderViewCore.ts");
assert.ok(core.includes("export function resolveFolderView"));
assert.ok(core.includes('return { ...input.global, source: "default" }'), "global fallback present");
assert.ok(core.includes("source: \"memory\""), "memory precedence branch present");
assert.ok(core.includes("source: \"system\""), "system precedence branch present");
// grouping is part of the persisted view (v1 extended beyond mode + sort)
assert.ok(core.includes("groupBy"), "core models the group field");
assert.ok(core.includes("groupDirection"), "core models the group direction");
assert.ok(core.includes('"none"'), '"none" is a valid (explicitly un-grouped) group field');

// 3. settings surface
const defaults = read("src-tauri/src/settings/defaults.rs");
assert.ok(defaults.includes('"power.perPathOverridesEnabled"'), "feature-1 toggle key");
assert.ok(defaults.includes('"power.navigatorLoadSystemView"'), "feature-2 toggle key");
const migrate = read("src-tauri/src/settings/migrate.rs");
assert.ok(migrate.includes("(19, 20)"), "schema v19→v20 migration step");
const fields = read("src/i18n/settingsFields.ts");
assert.ok(fields.includes('"power.navigatorLoadSystemView"'), "new key registered in SCHEMA_SETTING_KEYS");

// 4. properties view panel wiring
const panel = read("src/components/navigator/PropertiesPanel.vue");
assert.ok(panel.includes("showViewConfig"), "view section gated to folders");
assert.ok(panel.includes("saveCurrentFolderView"), "save calls the store wrapper");
assert.ok(panel.includes('properties.viewSave'), "localized save label");
assert.ok(panel.includes('properties.viewConfig'), "localized section title");
// same-source: bound to the shared refs, not local copies
assert.ok(panel.includes("navigatorViewMode"), "panel binds the live view-mode ref");
assert.ok(panel.includes('v-model="sortColumn"'), "panel binds the live sort ref");
// grouping shares the navigator group refs (same source as the toolbar group menu)
assert.ok(panel.includes("navigatorGroupBy"), "panel binds the live group-field ref");
assert.ok(panel.includes("navigatorGroupDirection"), "panel binds the live group-direction ref");
assert.ok(panel.includes("setGroupField"), "group field change resets direction");
assert.ok(panel.includes("defaultDirectionForGroupField"), "group direction follows the field default");
// each select has its own accessible name (no shared "Direction" label)
assert.ok(panel.includes("properties.viewSortDirection"), "sort direction has a distinct label");
assert.ok(panel.includes("properties.viewGroupDirection"), "group direction has a distinct label");
assert.ok(!panel.includes("properties.viewDirection"), "the shared Direction label is gone");
assert.ok(
  panel.includes(':for="sortFieldId"') && panel.includes(':id="sortFieldId"'),
  "the sort caption is a real label bound to its select",
);
assert.ok(
  panel.includes(':for="groupFieldId"') && panel.includes(':id="groupFieldId"'),
  "the group caption is a real label bound to its select",
);
// responsive: reuses the established side-pane splitter
assert.ok(panel.includes('class="side-pane-splitter"'), "left-edge splitter reused");
assert.ok(panel.includes("onResizeStart") && panel.includes("onResizeMove") && panel.includes("onSplitterKey"));
assert.ok(panel.includes("setPropertiesPaneWidth"), "panel width persists via sidePaneWidth");

// the persisted payload must carry grouping (feature 1 saves what the panel edits)
const store = read("src-tauri/src/folder_view/store.rs");
assert.ok(store.includes("group_by"), "FolderView persists the group field");
assert.ok(store.includes("group_direction"), "FolderView persists the group direction");
// applying a resolved view must restore grouping into the live refs
assert.ok(
  memory.includes("navigatorGroupBy.value = resolved.groupBy"),
  "applyResolvedView restores the group field",
);
assert.ok(
  memory.includes("navigatorGroupDirection.value = resolved.groupDirection"),
  "applyResolvedView restores the group direction",
);

// i18n parity for the new panel strings across all six locales
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
for (const id of LOCALES) {
  const doc = JSON.parse(read(`src/i18n/locales/${id}.json`));
  for (const key of [
    "viewConfig",
    "viewMode",
    "viewSort",
    "viewSortDirection",
    "viewGroupDirection",
    "viewSave",
    "viewSaved",
    "resize",
  ]) {
    assert.ok(
      typeof doc.properties[key] === "string" && doc.properties[key].trim().length > 0,
      `${id}.properties.${key} missing`,
    );
  }
}

// 5. execute the pure resolution contract offline
const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/folder-view-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.status, 0, "folder-view-checks.ts failed");

console.log("folder-view checks OK (ADR 0033 feature 1 store + resolution + panel/splitter).");
