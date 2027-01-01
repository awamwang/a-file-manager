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
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
  "folder_view::folder_view_count",
  "folder_view::folder_view_read_system",
  "folder_view::folder_view_probe_system",
]) {
  assert.ok(lib.includes(cmd), `command not registered in invoke_handler: ${cmd}`);
}

// 1b. clear semantics: one path drops that entry, no path drops the whole store,
// and the count command is what lets the UI state the blast radius first.
const modSrc = read("src-tauri/src/folder_view/mod.rs");
assert.ok(
  /folder_view_clear\([\s\S]*?path: Option<String>[\s\S]*?None => clear_entry/.test(modSrc),
  "folder_view_clear must treat an omitted path as clear-all",
);
assert.ok(
  /fn folder_view_count[\s\S]*?read_all_count/.test(modSrc),
  "folder_view_count must report the entry count",
);

// 2. frontend invoke literals + integration points
const memory = read("src/state/folderViewMemory.ts");
for (const name of [
  "folder_view_load",
  "folder_view_save",
  "folder_view_clear",
  "folder_view_count",
  "folder_view_read_system",
]) {
  assert.ok(memory.includes(`"${name}"`), `folderViewMemory.ts must invoke ${name}`);
}
assert.ok(memory.includes("export async function saveCurrentFolderView"));
assert.ok(memory.includes("export async function applyFolderViewOnOpen"));
// clear entry points: per-folder re-resolves so the effect is visible, clear-all does not
assert.ok(memory.includes("export async function clearFolderView"));
assert.ok(
  memory.includes("export async function clearFolderViewForPath"),
  "per-folder clear helper must exist so the panel can forget one folder",
);
assert.ok(
  /clearFolderViewForPath[\s\S]*?await clearFolderView\(path\)[\s\S]*?applyFolderViewOnOpen\(path\)/.test(
    memory,
  ),
  "forgetting a folder must re-resolve (system → global) instead of leaving a stale view",
);
assert.ok(
  memory.includes("export async function countFolderViewMemory"),
  "count helper must exist for the clear-all affordance",
);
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

// 2b. macOS .DS_Store decode readiness (ADR 0033 feature 2)
const system = read("src-tauri/src/folder_view/system.rs");
assert.ok(system.includes("parse_ds_store"), "macOS .DS_Store parser must exist in system.rs");
assert.ok(system.includes("captured_ds_store_fixtures_decode_to_expected_folder_views"),
  "real .DS_Store fixtures must be pinned by a cargo test");
assert.ok(system.includes("#[cfg(target_os = \"macos\")]"), "macOS-only decode branch must be gated");
assert.ok(system.includes("b\"icnv\"" ) && system.includes("b\"Nlsv\"")
  && system.includes("b\"clmv\"") && system.includes("b\"glyv\""),
  "all four measured Finder view-style codes must be mapped");
const readSystem = read("src-tauri/src/folder_view/mod.rs");
assert.ok(readSystem.includes("system::decode_system_view(&path)"),
  "folder_view_read_system must delegate to the OS decoder, not a constant None");
const probe = read("src-tauri/src/folder_view/probe.rs");
assert.ok(probe.includes("decoders_ready: cfg!(target_os = \"macos\")"),
  "probe decodersReady must reflect macOS decode availability");
const fixturesDir = join(root, "src-tauri/src/folder_view/fixtures");
const fixtures = readdirSync(fixturesDir).filter((f) => f.endsWith(".ds_store"));
assert.ok(fixtures.length >= 4, `expected at least 4 real .DS_Store fixtures, got ${fixtures.length}`);

// 2c. Windows Shell Bags decode readiness (ADR 0033 feature 2, Windows half)
const bags = read("src-tauri/src/folder_view/shell_bags.rs");
assert.ok(bags.includes("pub(crate) fn decode_sort"), "Windows sort blob decoder must exist");
assert.ok(bags.includes("pub(crate) fn view_mode_from"), "Windows view-mode mapping must exist");
assert.ok(bags.includes("Shell\\Bags"), "decoder must target the Shell Bags tree");
assert.ok(bags.includes("BagMRU"), "decoder must know the BagMRU path tree");
const bagFixturesDir = join(root, "src-tauri/src/folder_view/fixtures/shell_bags");
assert.ok(
  existsSync(bagFixturesDir),
  "captured Shell Bags fixtures directory must exist",
);
const bagFixtures = readdirSync(bagFixturesDir).filter((f) => f.endsWith(".json"));
assert.ok(
  bagFixtures.length >= 3,
  `expected at least 3 captured Shell Bags fixtures, got ${bagFixtures.length}`,
);
assert.ok(
  existsSync(join(root, "scripts/capture-shell-bags.py")),
  "the read-only capture tool must live in the repo",
);
// Windows: the icon size + the Details column layout are decoded too.
assert.ok(bags.includes("pub(crate) fn decode_col_info"), "Windows ColInfo decoder must exist");
assert.ok(bags.includes("icon_size"), "the bag decoder must carry the icon size");
assert.ok(bags.includes("column_widths"), "the bag decoder must carry the column widths");
// Windows: the private layout is version-gated — an unreadable or too-old build must
// stay silent instead of mislabelling a folder, while newer builds keep working.
assert.ok(
  /pub\(crate\) const SHELL_BAGS_MIN_BUILD: u32 = (\d+);/.exec(bags)?.[1] &&
    bags.includes("pub(crate) fn shell_bags_decode_allowed(build: Option<u32>) -> bool"),
  "Shell Bags decode must be gated on the Windows build",
);
const readWinView = bags.slice(
  bags.indexOf("pub(crate) fn read_system_view(path: &str) -> Option<FolderView> {"),
  bags.indexOf("#[cfg(not(windows))]"),
);
assert.ok(
  readWinView.includes("windows_build()") &&
    readWinView.includes("!shell_bags_decode_allowed(build)") &&
    readWinView.indexOf("shell_bags_decode_allowed") < readWinView.indexOf("win::read_system_view"),
  "the live read path must consult the gate BEFORE decoding",
);
assert.ok(
  bags.includes("HKEY_LOCAL_MACHINE") &&
    bags.includes("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion") &&
    bags.includes("CurrentBuildNumber"),
  "the build must be read from HKLM CurrentVersion\\CurrentBuildNumber",
);
const probeSrc = read("src-tauri/src/folder_view/probe.rs");
assert.ok(
  !probeSrc.includes("decoders_ready: cfg!(target_os = \"macos\"),"),
  "probe must not claim Windows decoders are missing now that they landed",
);
assert.ok(
  probeSrc.includes("shell_bags::decode_enabled()"),
  "probe must report the live gate state for diagnostics",
);
const dsStore = read("src-tauri/src/folder_view/system.rs");
assert.ok(dsStore.includes("columns_from_plist"), "macOS column layout decoder must exist");
assert.ok(dsStore.includes("column_widths"), "macOS decoder must carry the column widths");
const storeFile = read("src-tauri/src/folder_view/store.rs");
assert.ok(storeFile.includes("pub icon_size"), "FolderView must persist the icon size");
assert.ok(storeFile.includes("pub columns"), "FolderView must persist the column set");
assert.ok(storeFile.includes("pub column_widths"), "FolderView must persist the column widths");
assert.ok(storeFile.includes("pub show_hidden"), "FolderView must persist the show-hidden flag");
assert.ok(modSrc.includes("show_hidden_round_trips"), "Rust store must pin the show-hidden round-trip");

// FE: the refinements are applied to the live listing.
const coreFile = read("src/state/folderViewCore.ts");
assert.ok(coreFile.includes("iconSize"), "the FE view model must carry the icon size");
assert.ok(coreFile.includes("columns"), "the FE view model must carry the column set");
assert.ok(coreFile.includes("columnWidths"), "the FE view model must carry the column widths");
assert.ok(coreFile.includes("FOLDER_COLUMN_ORDER"), "the FE must normalize columns to its own order");
const modeFile = read("src/state/navigatorViewMode.ts");
assert.ok(modeFile.includes("export const navigatorIconSize"), "the icon size needs a live ref");
assert.ok(modeFile.includes("effectiveIconSize"), "the icon size must override the mode's size");
const columnsFile = read("src/state/navigatorColumns.ts");
assert.ok(columnsFile.includes("export const visibleDetailsColumns"), "visible columns need a live ref");
assert.ok(columnsFile.includes("export function detailsGridTemplate"), "the grid must follow the column set");
const navigatorView = read("src/views/NavigatorView.vue");
assert.ok(
  navigatorView.includes("detailsColumnVisible('type')"),
  "the listing must honour the visible column set",
);
assert.ok(
  navigatorView.includes("effectiveIconSize"),
  "the listing must use the effective icon size",
);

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
// icon size + column set (ADR 0033 follow-up)
assert.ok(
  panel.includes("properties.viewIconSize") && panel.includes("properties.viewColumns"),
  "the panel must offer the icon size and the column set",
);
assert.ok(panel.includes("navigatorIconSize"), "the panel edits the live icon size ref");
assert.ok(panel.includes("props-icon-size-slider"), "icon size is a stepped slider");
assert.ok(panel.includes('type="range"'), "icon size slider is a range input");
assert.ok(panel.includes("properties.viewIconSizeAuto"), "icon size keeps the follow-view-mode toggle");
assert.ok(panel.includes("folderIconSizeFromIndex"), "the slider writes a discrete icon-size step");
assert.ok(!panel.includes('<option value="auto">'), "the old icon-size dropdown is gone");
assert.ok(panel.includes(':for="iconSizeId"') && panel.includes(':id="iconSizeId"'), "the icon size caption labels the slider");
assert.ok(panel.includes("visibleDetailsColumns"), "the panel edits the live column set");
// same-source: bound to the shared refs, not local copies
assert.ok(panel.includes("navigatorViewMode"), "panel binds the live view-mode ref");
assert.ok(panel.includes('v-model="sortColumn"'), "panel binds the live sort ref");
// grouping shares the navigator group refs (same source as the toolbar group menu)
assert.ok(panel.includes("navigatorGroupBy"), "panel binds the live group-field ref");
assert.ok(panel.includes("navigatorGroupDirection"), "panel binds the live group-direction ref");
assert.ok(panel.includes("setGroupField"), "group field change resets direction");
assert.ok(panel.includes("defaultDirectionForGroupField"), "group direction follows the field default");
// reset: global defaults for mode/sort, grouping off, applied + persisted at once
assert.ok(panel.includes("resetView"), "panel has a reset action");
assert.ok(panel.includes("folderViewReset"), "reset uses the pure reset helper");
assert.ok(panel.includes("globalViewFromValues"), "reset reads the global defaults");
assert.ok(panel.includes("saveFolderView(props.path, stored)"), "reset persists the folder entry");
assert.ok(panel.includes("properties.viewReset"), "localized reset label");
// reveal: the toolbar request scrolls the view section into view
assert.ok(panel.includes('ref="viewSectionEl"'), "view section is ref'd for reveal");
assert.ok(panel.includes("revealViewSection"), "panel reveals the requested section");
assert.ok(panel.includes("scrollIntoView"), "reveal scrolls the section into view");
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

// the saved type filter rides along with the folder view (toolbar popover save +
// panel field both write the SAME selection the navigator filters rows with)
assert.ok(
  memory.includes("filterCategories: [...typeFilterCategories.value]"),
  "saveCurrentFolderView persists the live type-filter categories",
);
assert.ok(
  memory.includes("filterExtensions: [...typeFilterExtensions.value]"),
  "saveCurrentFolderView persists the live type-filter extensions",
);
assert.ok(
  memory.includes("resolveSavedTypeFilter"),
  "opening a folder resolves the saved type filter",
);
assert.ok(
  memory.includes("setTypeFilterSelection(savedFilter.categories"),
  "opening a folder restores the saved filter into the shared refs",
);
assert.ok(
  core.includes("export function resolveSavedTypeFilter"),
  "pure saved-filter resolution lives in folderViewCore",
);
assert.ok(
  core.includes("export function normalizeSavedTypeFilter"),
  "saved-filter coercion is pinned",
);
assert.ok(
  core.includes("export const SAVED_TYPE_FILTER_CATEGORIES"),
  "saved-filter category whitelist exists",
);
// the whitelist must stay in sync with the navigator's display order (the two
// modules cannot import each other: navigatorTypeFilter pulls in Vue)
const filterState = read("src/state/navigatorTypeFilter.ts");
const orderBlock = filterState.slice(
  filterState.indexOf("export const TYPE_FILTER_CATEGORY_ORDER"),
  filterState.indexOf("];", filterState.indexOf("export const TYPE_FILTER_CATEGORY_ORDER")),
);
for (const key of ["folder", "image", "video", "audio", "document", "archive", "code", "other"]) {
  assert.ok(orderBlock.includes(`"${key}"`), `navigator filter order lists ${key}`);
  assert.ok(
    core.slice(core.indexOf("SAVED_TYPE_FILTER_CATEGORIES")).includes(`"${key}"`),
    `folderViewCore whitelist lists ${key}`,
  );
}
assert.ok(
  filterState.includes("export function setTypeFilterSelection"),
  "shared selector-restore entry point exists",
);
// resetting a folder view must also clear the saved filter
assert.ok(
  core.includes("filterCategories: [],"),
  "folderViewReset stores an explicit empty filter",
);

// the toolbar filter popover carries its own save entry (like sort/group/view)
const shellForFilter = read("src/components/shell/AppShell.vue");
const filterMenuStart = shellForFilter.indexOf('id="navigator-type-filter-menu"');
const filterMenuEnd = shellForFilter.indexOf(
  'id="navigator-drill-menu"',
  filterMenuStart,
);
assert.ok(filterMenuStart > 0 && filterMenuEnd > filterMenuStart, "filter popover block located");
const filterMenuBlock = shellForFilter.slice(filterMenuStart, filterMenuEnd);
assert.ok(
  filterMenuBlock.includes("canSaveFolderView") &&
    filterMenuBlock.includes("onSaveCurrentFolderView") &&
    filterMenuBlock.includes("chrome.saveCurrentFolderView"),
  "filter popover bottom offers the shared save action",
);
// the filter button sits BEFORE the view-settings button (toolbar order)
const viewSettingsIndex = shellForFilter.indexOf(':disabled="!canOpenViewSettings"');
assert.ok(
  filterMenuStart > 0 && viewSettingsIndex > filterMenuStart,
  "filter button is rendered before the view-settings button",
);
const viewModeIndex = shellForFilter.indexOf('id="navigator-view-mode-menu"');
assert.ok(
  viewModeIndex > 0 && viewModeIndex < filterMenuStart,
  "filter button still follows the view-mode menu",
);

// the view-settings panel owns the filter too (same shared refs, not a copy)
assert.ok(
  panel.includes('t("properties.viewFilter")'),
  "view section carries a localized filter field",
);
assert.ok(
  panel.includes("toggleTypeFilterCategory(facet.key)"),
  "view section toggles the shared category selection",
);
assert.ok(
  panel.includes("typeFilterActive") && panel.includes("clearTypeFilter"),
  "view section can clear the filter",
);
assert.ok(panel.includes("clearTypeFilter();"), "reset also clears the type filter");
// show-hidden lives in the view panel, saved with the folder view, and resets to
// the global default.
assert.ok(
  panel.includes("onShowHiddenChange") && panel.includes("applyShowHiddenLive"),
  "view section owns the live show-hidden toggle",
);
assert.ok(
  memory.includes("showHidden: showHiddenItems.value"),
  "saveCurrentFolderView captures the live show-hidden flag",
);
assert.ok(
  memory.includes("applyShowHiddenLive(resolved.showHidden)"),
  "applyResolvedView restores the saved show-hidden flag",
);
assert.ok(
  panel.includes("applyShowHiddenLive(apply.showHidden)"),
  "reset returns hidden-item visibility to the global default",
);

// The view panel order mirrors the toolbar view group:
// view mode → sort → group → filter → show hidden → icon size → columns.
const panelFieldOrder = [
  't("properties.viewMode")',
  't("properties.viewSort")',
  't("chrome.groupBy")',
  't("properties.viewFilter")',
  't("chrome.showHidden")',
  't("properties.viewIconSize")',
  't("properties.viewColumns")',
].map((needle) => panel.indexOf(needle));
assert.ok(
  panelFieldOrder.every((idx) => idx > 0) &&
    panelFieldOrder.every((idx, i) => i === 0 || idx > panelFieldOrder[i - 1]),
  "view panel field order must match the toolbar view group order",
);

// the persisted payload must carry grouping (feature 1 saves what the panel edits)
const store = read("src-tauri/src/folder_view/store.rs");
assert.ok(store.includes("group_by"), "FolderView persists the group field");
assert.ok(store.includes("group_direction"), "FolderView persists the group direction");
assert.ok(store.includes("filter_categories"), "FolderView persists the filter categories");
assert.ok(store.includes("filter_extensions"), "FolderView persists the filter extensions");
// every field is optional so a "reset" entry can omit mode + sort and let the
// folder fall back to the global defaults dynamically.
assert.ok(
  /pub view_mode:\s*Option<String>/.test(store),
  "FolderView.view_mode is optional (reset entries omit it)",
);
assert.ok(
  /#\[serde\(default, skip_serializing_if = "Option::is_none"\)\]\s*\n\s*pub view_mode/.test(store),
  "view_mode defaults to None when absent",
);
// applying a resolved view must restore grouping into the live refs
assert.ok(
  memory.includes("navigatorGroupBy.value = resolved.groupBy"),
  "applyResolvedView restores the group field",
);
assert.ok(
  memory.includes("navigatorGroupDirection.value = resolved.groupDirection"),
  "applyResolvedView restores the group direction",
);
// reset helper + explicit save wrapper
assert.ok(core.includes("export function folderViewReset"), "pure reset helper exists");
assert.ok(memory.includes("export async function saveFolderView"), "explicit-view save wrapper exists");
assert.ok(memory.includes("export async function saveCurrentFolderViewNow"), "shared save action exists");
assert.ok(
  memory.includes("saveCurrentFolderView") && memory.includes("await saveFolderView(path"),
  "saveCurrentFolderView reuses the explicit wrapper",
);
// same-source: the panel button and the three toolbar dropdown entries share ONE action
const panelFile = read("src/components/navigator/PropertiesPanel.vue");
assert.ok(
  panelFile.includes("saveCurrentFolderViewNow(props.path"),
  "panel save uses the shared action",
);
// memory affordances: forget-this-folder only when an entry exists, clear-all gated
// behind a destructive confirm that names the count
assert.ok(
  panelFile.includes("props-view-clear-one") &&
    panelFile.includes('disabled="clearingView || !hasStoredView"'),
  "panel must offer per-folder forget, enabled only when an entry exists",
);
assert.ok(
  panelFile.includes("props-view-clear-all") &&
    panelFile.includes('disabled="clearingView || totalMemories === 0"'),
  "panel must offer clear-all, disabled when nothing is remembered",
);
assert.ok(
  panelFile.includes("clearAllStoredViews"),
  "clear-all action must exist",
);
const clearAllBody = panelFile.slice(
  panelFile.indexOf("async function clearAllStoredViews"),
  panelFile.indexOf("/** Scroll the view-config section"),
);
assert.ok(
  clearAllBody.includes("openConfirmDialog(") && clearAllBody.includes("danger: true"),
  "clear-all must confirm through the shared dialog marked destructive",
);
assert.ok(
  clearAllBody.includes("viewClearAllMessage") && clearAllBody.includes("count: totalMemories"),
  "the confirmation must state how many folders it will drop",
);
assert.ok(
  clearAllBody.includes("await clearFolderView()"),
  "clear-all must call the store clear with no path",
);

// toolbar "view settings" button (shell → panel request channel)
const shell = read("src/components/shell/AppShell.vue");
assert.ok(shell.includes("openViewSettings"), "shell has the view-settings action");
assert.ok(shell.includes("requestProperties(currentPath.value, \"view\")"), "button requests the view section");
assert.ok(shell.includes("chrome.viewSettings"), "localized toolbar label");
assert.ok(shell.includes("canOpenViewSettings"), "button is disabled for virtual/guide paths");
assert.ok(
  shell.includes("saveCurrentFolderViewNow("),
  "toolbar save entries use the shared action (same source as the panel)",
);
assert.ok(
  shell.includes("chrome.saveCurrentFolderView"),
  "localized toolbar save label",
);
const request = read("src/state/propertiesRequest.ts");
assert.ok(request.includes("export function requestProperties"), "request channel exposes the action");
const nav = read("src/views/NavigatorView.vue");
assert.ok(nav.includes("watch(propertiesRequest"), "navigator consumes the request");
assert.ok(nav.includes(':section="propertiesSection"'), "panel receives the requested section");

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
    "viewReset",
    "viewResetDone",
    "viewClearOne",
    "viewCleared",
    "viewClearAll",
    "viewClearAllTitle",
    "viewClearAllMessage",
    "viewClearAllConfirm",
    "viewClearAllNote",
    "viewClearAllDone",
    "viewIconSize",
    "viewIconSizeAuto",
    "viewIconSizeValue",
    "viewColumns",
    "viewColumnWidths",
    "resize",
  ]) {
    assert.ok(
      typeof doc.properties[key] === "string" && doc.properties[key].trim().length > 0,
      `${id}.properties.${key} missing`,
    );
  }
  // the count is interpolated from code, so every locale must keep the placeholder
  assert.ok(
    doc.properties.viewIconSizeValue.includes("{size}"),
    `${id}.properties.viewIconSizeValue must keep {size}`,
  );
  for (const key of ["viewClearAll", "viewClearAllMessage"]) {
    assert.ok(
      doc.properties[key].includes("{count}"),
      `${id}.properties.${key} must keep the {count} placeholder`,
    );
  }
  assert.ok(
    typeof doc.chrome.viewSettings === "string" && doc.chrome.viewSettings.trim().length > 0,
    `${id}.chrome.viewSettings missing`,
  );
  for (const key of ["saveCurrentFolderView", "saveCurrentFolderViewDone"]) {
    assert.ok(
      typeof doc.chrome[key] === "string" && doc.chrome[key].trim().length > 0,
      `${id}.chrome.${key} missing`,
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
