// SPDX-License-Identifier: GPL-3.0-or-later
// Guard: Quick Tools — Flatten folder / Merge files into folders (ADR 0046).
// Static wiring + FE↔BE command-name parity + FE pure-logic behavior unit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const shell = read("src/components/shell/AppShell.vue");
const contextModel = read("src/components/navigator/contextMenuModel.ts");
const contextMenu = read("src/components/navigator/NavigatorContextMenu.vue");
const registry = read("src/commands/registry.ts");
const commandTypes = read("src/commands/types.ts");
const fuzzy = read("src/commands/fuzzyFilter.ts");
const searchCommands = read("src/search/sources/commands.ts");
const operations = read("src/state/quickTools/operations.ts");
const prefs = read("src/state/quickTools/prefs.ts");
const prefixMerge = read("src/state/quickTools/prefixMerge.ts");
const flatten = read("src/state/quickTools/flatten.ts");
const dialogs = read("src/state/quickTools/dialogs.ts");
const undoIndex = read("src/state/fileUndo/index.ts");
const undoStack = read("src/state/fileUndo/stack.ts");
const flattenHost = read("src/components/shell/FlattenDialogHost.vue");
const mergeHost = read("src/components/shell/MergeDialogHost.vue");
const arrangeRs = read("src-tauri/src/file_ops/arrange.rs");
const libRs = read("src-tauri/src/lib.rs");
const modRs = read("src-tauri/src/file_ops/mod.rs");
const defaultsRs = read("src-tauri/src/settings/defaults.rs");
const settingsTypes = read("src-tauri/src/settings/types.rs");
const migrateRs = read("src-tauri/src/settings/migrate.rs");
const settingsFields = read("src/i18n/settingsFields.ts");
const settingsUi = read("src/state/settingsUi.ts");

// ---- Quick Tools entry: toolbar panel (reuses the drill container anchor) ----
assert.ok(shell.includes('id="navigator-drill-menu"'), "快捷工具容器沿用穿透菜单锚点");
assert.ok(shell.includes("t('quickTools.title')"), "操作栏按钮标题为快捷工具");
assert.ok(shell.includes('id="quick-tool-flatten"'), "面板内拆解入口");
assert.ok(shell.includes('id="quick-tool-merge"'), "面板内合并入口");
assert.ok(shell.includes("chooseFlattenTool") && shell.includes("chooseMergeTool"), "面板动作");
assert.ok(shell.includes("canRunFlatten") && shell.includes("canRunMerge"), "按选中项动态启用");
assert.ok(shell.includes("<FlattenDialogHost") && shell.includes("<MergeDialogHost"), "两个对话框已挂载");
assert.ok(
  shell.indexOf('class="drill-slider-block"') < shell.indexOf('id="quick-tool-flatten"'),
  "穿透块内联保留在快捷工具面板内",
);

// ---- context menu submenu ----
assert.ok(contextModel.includes("buildQuickToolsMenuItem"), "右键快捷工具子菜单构造");
assert.ok(contextModel.includes('id: "quickTools"'), "子菜单 id");
for (const id of ["quickToolsDrill", "quickToolsFlatten", "quickToolsMerge"]) {
  assert.ok(contextModel.includes(`id: "${id}"`) || contextModel.includes(`"${id}"`), `子菜单项 ${id}`);
  assert.ok(contextMenu.includes(`case "${id}"`), `右键 action ${id}`);
}
assert.ok(contextModel.includes("quickTools?: { canFlatten: boolean; canMerge: boolean }"), "可用性入参");
assert.ok(contextMenu.includes("canFlatten: canRunFlatten()"), "右键按选中项启用");

// ---- command palette group ----
assert.ok(commandTypes.includes('"QuickTools"'), "CommandGroup 新增 QuickTools");
assert.ok(registry.includes('group: "QuickTools"'), "命令面板快捷工具分组");
for (const id of ["quickTools.drill", "quickTools.flatten", "quickTools.merge"]) {
  assert.ok(registry.includes(`id: "${id}"`), `命令 ${id}`);
}
assert.ok(fuzzy.includes('"QuickTools"'), "分组排序包含 QuickTools");
assert.ok(searchCommands.includes('QuickTools: "commands.groups.quickTools"'), "搜索面板分组标签");

// ---- feature modules ----
assert.ok(prefixMerge.includes("export function firstDelimiterPrefix"), "前缀切分");
assert.ok(prefixMerge.includes("export function detectPrefixGroups"), "多组检测");
assert.ok(prefixMerge.includes("export function stripCommonPrefix"), "前缀剥离");
assert.ok(prefixMerge.includes("export function copyCandidateName"), "unique_dest_path 命名对齐");
assert.ok(flatten.includes("export function parentPrefixedName"), "拼父目录名");
assert.ok(flatten.includes("export const MAX_FLATTEN_DEPTH = 5"), "深度上限封顶 5");
assert.ok(dialogs.includes("export function openFlattenDialog"), "拆解确认框状态");
assert.ok(dialogs.includes("export function openMergeDialog"), "合并预览框状态");
assert.ok(flattenHost.includes('id="afm-flatten-dialog"'), "拆解对话框宿主");
assert.ok(mergeHost.includes('id="afm-merge-dialog"'), "合并对话框宿主");
assert.ok(mergeHost.includes('id="afm-merge-empty"'), "空前缀空态");
assert.ok(flattenHost.includes("rescanFlattenDialog"), "改深度重新扫描预览");
assert.ok(flattenHost.includes("flattenScanTotals"), "拆解计数预览");
assert.ok(operations.includes("resetNameConflictBatch()"), "每批冲突弹窗记忆重置");
assert.ok(operations.includes("resolveNameConflictChoice"), "复用现有冲突弹窗");
assert.ok(operations.includes("parentPrefixedName"), "拆解拼原路径");
assert.ok(operations.includes("flattenKeepCandidates"), "拆解保留两者拼源路径");
assert.ok(operations.includes("detectPrefixGroups"), "合并共同前缀检测");
assert.ok(operations.includes("recordArrangeUndo"), "整批一步撤销记录");

// ---- FE↔BE command name parity (+ webdemo mock for E2E parity) ----
const vfsMock = read("webdemo/mocks/vfs.ts");
const commands = ["file_ops_flatten_scan", "file_ops_flatten_apply", "file_ops_arrange_undo"];
for (const name of commands) {
  assert.ok(operations.includes(`"${name}"`) || undoIndex.includes(`"${name}"`), `FE invokes ${name}`);
  assert.ok(arrangeRs.includes(`pub async fn ${name}(`), `BE command ${name}`);
  assert.ok(libRs.includes(`file_ops::arrange::${name}`), `lib.rs registers ${name}`);
  assert.ok(vfsMock.includes(`case "${name}"`), `webdemo mock implements ${name}`);
}
assert.ok(existsSync(join(root, "e2e/quick-tools.spec.ts")), "quick tools e2e spec exists");
// 合并的「剥离前缀」需要边移动边改名，所以与拆解共用 arrange apply 内核（不能只靠保留原名的 move）。
assert.ok(operations.includes('"file_ops_flatten_apply"'), "合并经 arrange apply 移动并改名");
assert.ok(operations.includes("mergeEntryFinalName"), "合并按剥离前缀计算目标名");
assert.ok(operations.includes('"file_ops_create_dir"'), "合并复用现有 create_dir 命令");
assert.ok(operations.includes('"file_ops_name_conflict_info"'), "冲突预检复用现有命令");
assert.ok(modRs.includes("pub(crate) mod arrange;"), "arrange 模块挂载");

// ---- undo (system restore by recorded paths) ----
assert.ok(undoStack.includes('kind: "arrange"'), "UndoRecord arrange 种类");
assert.ok(undoStack.includes("export function arrangeUndoRecord"), "arrange 记录构造");
assert.ok(undoStack.includes("case \"arrange\":"), "dirsAffectedByUndo 覆盖 arrange");
assert.ok(undoIndex.includes('case "arrange"'), "undoTop 分支");
assert.ok(undoIndex.includes("file_ops_arrange_undo"), "撤销调用后端还原命令");
assert.ok(undoIndex.includes("recordArrangeUndo"), "recordArrangeUndo 导出");
assert.ok(undoIndex.includes("contaminationCheck(record, targets)"), "撤销前污染检测");

// ---- settings (schema v23, additive) ----
assert.ok(settingsTypes.includes("SETTINGS_SCHEMA_VERSION: u32 = 23"), "schema v23");
for (const key of [
  "core.flattenWithParentPrefix",
  "core.flattenDepthLimit",
  "core.mergeStripPrefix",
]) {
  assert.ok(defaultsRs.includes(`"${key}"`), `defaults.rs ${key}`);
  assert.ok(settingsFields.includes(`"${key}"`), `settingsFields ${key}`);
  assert.ok(prefs.includes(key), `prefs ${key}`);
}
assert.ok(settingsUi.includes('"core.flattenWithParentPrefix"'), "对话框持有偏好，设置页隐藏");
assert.ok(migrateRs.includes("(22, 23)"), "v22→v23 增量迁移");
assert.ok(migrateRs.includes("migrates_v22_to_v23_filling_quick_tools_defaults"), "v23 迁移测试");

// ---- i18n: every locale carries the Quick Tools copy ----
for (const locale of ["en", "zh-CN", "zh-TW", "ja", "de", "fr"]) {
  const cat = JSON.parse(read(`src/i18n/locales/${locale}.json`));
  assert.ok(cat.quickTools?.title, `${locale} quickTools.title`);
  assert.ok(cat.quickTools?.flatten?.menu, `${locale} quickTools.flatten.menu`);
  assert.ok(cat.quickTools?.merge?.empty, `${locale} quickTools.merge.empty`);
  assert.ok(cat.quickTools?.merge?.problem?.duplicate, `${locale} quickTools.merge.problem.duplicate`);
  assert.ok(cat.commands?.groups?.quickTools, `${locale} commands.groups.quickTools`);
  assert.ok(cat.settings?.fields?.core?.flattenWithParentPrefix?.title, `${locale} settings field title`);
}

// ---- backend cargo tests exist (real temp-dir execution) ----
for (const test of [
  "scan_takes_nested_files_only_and_reports_removable_dirs_bottom_up",
  "scan_depth_limit_leaves_deeper_levels_untouched",
  "apply_moves_files_and_removes_emptied_dirs",
  "apply_stops_on_conflict_without_replace_and_keeps_prior_moves",
  "undo_restores_original_folders_names_and_recreates_removed_dirs",
  "undo_removes_created_folders_only_when_empty",
]) {
  assert.ok(arrangeRs.includes(`fn ${test}(`), `cargo test ${test}`);
}
assert.ok(existsSync(join(root, "docs/adr/0046-folder-flatten-and-prefix-merge.md")), "ADR 0046 存在");

// ---- FE pure-logic behavior unit ----
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/quick-tools-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "quick-tools behavior checks failed");

console.log("quick-tools gate OK (entry wiring, FE↔BE parity, undo, settings v23, i18n, pure logic).");
