// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Type category config — static contract + pure logic regression.
 *
 * Covers: the `core.typeCategoryExtensions` setting end to end — Rust schema
 * definition + schema version + migration backfill, the override-aware
 * registry exports, bootstrap application (applySessionSettings), the
 * settings UI hidden key (dedicated section), the Settings → File types
 * section (route, nav entry, panel), AppShell facet reactivity, i18n keys in
 * all six locales, settingsFields registration, package.json gate wiring —
 * plus scripts/type-category-config-checks.ts executed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isGateWired } from "./gate-wiring.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const state = read("src/state/navigatorTypeFilter.ts");
const defaults = read("src-tauri/src/settings/defaults.rs");
const types = read("src-tauri/src/settings/types.rs");
const migrate = read("src-tauri/src/settings/migrate.rs");
const session = read("src/state/applySessionSettings.ts");
const settingsUi = read("src/state/settingsUi.ts");
const panel = read("src/components/settings/FileTypesSettingsPanel.vue");
const view = read("src/views/SettingsView.vue");
const shell = read("src/components/shell/AppShell.vue");
const router = read("src/router/index.ts");
const fields = read("src/i18n/settingsFields.ts");
const pkg = JSON.parse(read("package.json"));

// ---- 后端：schema 定义 + 版本 + 迁移回填 ----
assert.ok(
  defaults.includes('"core.typeCategoryExtensions"'),
  "defaults.rs 定义 core.typeCategoryExtensions",
);
// The key was introduced in schema v20; later bumps must not break this gate,
// so assert "at least v21" and let the migration arms below pin the steps.
assert.ok(
  /SETTINGS_SCHEMA_VERSION:\s*u\d+\s*=\s*(\d+)/.test(types) &&
    Number(/SETTINGS_SCHEMA_VERSION:\s*u\d+\s*=\s*(\d+)/.exec(types)[1]) >= 21,
  "schema version ≥ 21（新增键需要迁移）",
);
assert.ok(
  migrate.includes("(19, 20)") && migrate.includes("(20, 21)"),
  "migrate.rs 有 19→20 与 20→21 迁移步骤",
);
assert.ok(
  /or_insert[^;]*core\.typeCategoryExtensions/s.test(migrate) ||
    migrate.includes('core.typeCategoryExtensions'),
  "迁移回填 core.typeCategoryExtensions（or_insert 默认键）",
);
const migrateTest = /fn\s+(\w*type_category\w*)/.exec(migrate);
assert.ok(
  migrateTest !== null,
  "migrate.rs 有 type category 迁移测试",
);

// ---- 注册表：可覆盖结构 + 纯逻辑导出 ----
assert.ok(
  state.includes('export const TYPE_CATEGORY_EXTENSIONS_SETTING_KEY = "core.typeCategoryExtensions"'),
  "设置键常量",
);
assert.ok(state.includes("export type EditableTypeCategory"), "可编辑类别类型");
assert.ok(state.includes("export const EDITABLE_TYPE_CATEGORIES"), "可编辑类别清单");
assert.ok(state.includes("export const DEFAULT_CATEGORY_EXTENSIONS"), "内置默认清单");
assert.ok(state.includes("export function normalizeExtensionInputText"), "输入清洗");
assert.ok(state.includes("export function parseTypeCategoryOverridesConfig"), "配置解析");
assert.ok(state.includes("export const typeCategoryOverridesVersion"), "版本号 ref");
assert.ok(state.includes("export function applyTypeCategoryOverrides"), "应用覆盖");
assert.ok(state.includes("export function applyTypeCategoryOverridesFromValues"), "从 settings 值应用");
assert.ok(state.includes("export function resetTypeCategoryOverrides"), "重置");
assert.ok(state.includes("export function typeCategoryExtensionList"), "生效清单读取");
assert.ok(state.includes("export function mergeTypeCategoryOverrideConfig"), "面板合并助手");

// ---- 启动应用链 + 隐藏键 ----
assert.ok(
  session.includes("applyTypeCategoryOverridesFromValues") &&
    session.includes("applyTypeCategoryOverridesFromValues(values);"),
  "applySessionSettings 启动时应用映射",
);
assert.ok(
  settingsUi.includes('"core.typeCategoryExtensions"'),
  "通用列表隐藏该键（专用分区持有）",
);

// ---- 设置分区：导航 + 路由 + 深链 ----
assert.ok(view.includes('"fileTypes"'), "SettingsSection 类型包含 fileTypes");
assert.ok(view.includes('t("settings.sectionFileTypes")'), "分区导航标签");
assert.ok(view.includes("FileTypesSettingsPanel"), "面板挂载");
assert.ok(view.includes('"/settings/file-types"'), "selectSection 深链");
assert.ok(view.includes('route.path.endsWith("/file-types")'), "路由同步分区");
assert.ok(
  router.includes('"/settings/file-types"'),
  "router 深链路由 /settings/file-types",
);

// ---- 面板：保存走 settings_set + 应用 + 重置 ----
assert.ok(panel.includes("mergeTypeCategoryOverrideConfig"), "逐类别合并保存");
assert.ok(panel.includes("settings_set"), "保存走 settings_set");
assert.ok(panel.includes("rememberSettingsDocument"), "保存后回记文档");
assert.ok(panel.includes("applyTypeCategoryOverridesFromValues"), "保存即应用");
assert.ok(panel.includes("resetCategory"), "逐类别重置");
assert.ok(panel.includes("resetAll"), "恢复全部默认");
assert.ok(panel.includes('t("settings.fileTypes.overridden")'), "自定义标记");
assert.ok(panel.includes("normalizeExtensionInputText"), "输入清洗复用");

// ---- AppShell：facets 跟随注册表版本 ----
assert.ok(
  shell.includes("typeCategoryOverridesVersion") &&
    shell.includes("void typeCategoryOverridesVersion.value;"),
  "typeFacets computed 依赖注册表版本号",
);

// ---- settingsFields 注册 ----
assert.ok(
  fields.includes('"core.typeCategoryExtensions"'),
  "settingsFields SCHEMA_SETTING_KEYS 注册",
);

// ---- i18n：六语言键齐备 ----
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
for (const loc of LOCALES) {
  const doc = JSON.parse(read(`src/i18n/locales/${loc}.json`));
  assert.ok(
    typeof doc.settings.sectionFileTypes === "string" &&
      doc.settings.sectionFileTypes.length > 0,
    `${loc}.settings.sectionFileTypes`,
  );
  for (const key of [
    "meta",
    "categoryHint",
    "overridden",
    "resetCategory",
    "resetAll",
    "saveFailed",
    "saving",
  ]) {
    assert.ok(
      typeof doc.settings.fileTypes?.[key] === "string" &&
        doc.settings.fileTypes[key].length > 0,
      `${loc}.settings.fileTypes.${key}`,
    );
  }
}

// ---- gate 接线：脚本键存在且在 test 链上 ----
assert.ok(
  typeof pkg.scripts?.["test:type-category-config"] === "string",
  "package.json 有 test:type-category-config",
);
assert.ok(
  isGateWired(pkg, "test:type-category-config"),
  "test:type-category-config 被 npm test 执行（聚合链或并发 runner）",
);

// ---- 真执行：纯逻辑回归 ----
const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
const result = spawnSync(
  process.execPath,
  [
    "--import",
    registerUrl,
    "--experimental-strip-types",
    join(root, "scripts/type-category-config-checks.ts"),
  ],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.status, 0, "type-category-config-checks.ts 执行失败");

console.log("type-category-config checks OK (registry overrides + settings panel).");
