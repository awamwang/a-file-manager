// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Type category config — pure logic regression.
 *
 * Covers: built-in registry shape, extension input normalization, config
 * parsing (empty / invalid JSON / unknown categories / empty lists ignored),
 * per-category merge semantics (pin one category, absent ones keep defaults),
 * apply + version bump + reset, settings-values application, and that facet
 * collection follows the overridden registry.
 */
import assert from "node:assert/strict";
import {
  applyTypeCategoryOverrides,
  applyTypeCategoryOverridesFromValues,
  collectTypeFacets,
  DEFAULT_CATEGORY_EXTENSIONS,
  EDITABLE_TYPE_CATEGORIES,
  mergeTypeCategoryOverrideConfig,
  normalizeExtensionInputText,
  parseTypeCategoryOverridesConfig,
  resetTypeCategoryOverrides,
  typeCategoryExtensionList,
  typeCategoryForExtension,
  typeCategoryOverridesVersion,
  TYPE_CATEGORY_EXTENSIONS_SETTING_KEY,
} from "../src/state/navigatorTypeFilter.ts";

// ---- 内置注册表：六个可编辑大类，每个清单非空 ----
assert.equal(EDITABLE_TYPE_CATEGORIES.length, 6);
for (const category of EDITABLE_TYPE_CATEGORIES) {
  const list = DEFAULT_CATEGORY_EXTENSIONS[category];
  assert.ok(Array.isArray(list) && list.length > 0, `内置清单 ${category}`);
}
assert.equal(TYPE_CATEGORY_EXTENSIONS_SETTING_KEY, "core.typeCategoryExtensions");

// ---- 输入清洗：逗号/空白/分号分隔、去点、小写、去重 ----
assert.deepEqual(normalizeExtensionInputText(""), []);
assert.deepEqual(normalizeExtensionInputText("png"), ["png"]);
assert.deepEqual(normalizeExtensionInputText("PNG"), ["png"]);
assert.deepEqual(normalizeExtensionInputText(".png"), ["png"]);
assert.deepEqual(normalizeExtensionInputText("png, JPG .webp;png"), [
  "png",
  "jpg",
  "webp",
]);
assert.deepEqual(normalizeExtensionInputText("  \n png \t jpg "), ["png", "jpg"]);

// ---- 配置解析：不可用输入一律回落空对象 ----
assert.deepEqual(parseTypeCategoryOverridesConfig(""), {});
assert.deepEqual(parseTypeCategoryOverridesConfig("   "), {});
assert.deepEqual(parseTypeCategoryOverridesConfig("not json {"), {});
assert.deepEqual(parseTypeCategoryOverridesConfig("null"), {});
assert.deepEqual(parseTypeCategoryOverridesConfig("42"), {});
assert.deepEqual(parseTypeCategoryOverridesConfig('["image"]'), {});
assert.deepEqual(parseTypeCategoryOverridesConfig('{"folder":["x"],"other":["y"]}'), {
}, "结构类 category 不可覆盖");
assert.deepEqual(parseTypeCategoryOverridesConfig('{"image":[]}'), {}, "空清单忽略");
assert.deepEqual(parseTypeCategoryOverridesConfig('{"image":null}'), {});
// 合法配置：只认可编辑类别，元素清洗
assert.deepEqual(parseTypeCategoryOverridesConfig('{"image":["PNG",".jpg"]}'), {
  image: ["png", "jpg"],
});
assert.deepEqual(parseTypeCategoryOverridesConfig('{"image":["png"],"nope":["a"]}'), {
  image: ["png"],
}, "未知类别忽略");

// ---- 合并语义：pin / unpin / 保留其他类别 ----
const first = mergeTypeCategoryOverrideConfig("", "image", ["png", "jpg"]);
assert.deepEqual(JSON.parse(first), { image: ["png", "jpg"] });
const second = mergeTypeCategoryOverrideConfig(first, "code", ["rs"]);
assert.deepEqual(JSON.parse(second), { image: ["png", "jpg"], code: ["rs"] });
assert.equal(
  mergeTypeCategoryOverrideConfig(second, "image", null),
  '{"code":["rs"]}',
  "清空输入=移除该类别 pin",
);
assert.equal(
  mergeTypeCategoryOverrideConfig(second, "image", []),
  '{"code":["rs"]}',
  "空清单等同移除",
);
assert.equal(mergeTypeCategoryOverrideConfig('{"code":["rs"]}', "code", null), "");
assert.equal(mergeTypeCategoryOverrideConfig("", "video", null), "");

// ---- 应用 + 生效清单 + 版本号 ----
const versionBefore = typeCategoryOverridesVersion.value;
applyTypeCategoryOverrides({ image: ["png"] });
assert.equal(typeCategoryOverridesVersion.value, versionBefore + 1, "版本号自增");
assert.deepEqual(typeCategoryExtensionList("image"), ["png"], "pin 后清单替换");
assert.deepEqual(
  typeCategoryExtensionList("code"),
  [...DEFAULT_CATEGORY_EXTENSIONS.code],
  "未 pin 类别保持内置默认",
);

// ---- 匹配语义跟随覆盖注册表 ----
assert.equal(typeCategoryForExtension("png"), "image");
assert.equal(typeCategoryForExtension("jpg"), "other", "被 pin 排除的扩展落入其他");
assert.equal(typeCategoryForExtension("ts"), "code", "未 pin 类别匹配不变");

// ---- facets 跟随覆盖注册表 ----
const rows = [
  { kind: "file", name: "a.png" },
  { kind: "file", name: "b.jpg" },
  { kind: "file", name: "c.ts" },
] as const;
const facets = collectTypeFacets(rows);
const keys = facets.map((facet) => facet.key);
assert.ok(keys.includes("image"), "png 计入 image");
assert.ok(keys.includes("code"), "ts 计入 code");
assert.ok(keys.includes("other"), "jpg 被覆盖后落入 other");
const imageFacet = facets.find((facet) => facet.key === "image");
assert.ok(imageFacet);
assert.deepEqual(imageFacet.extensions, [{ ext: "png", count: 1 }]);

// ---- 幂等 + 重置恢复内置 ----
applyTypeCategoryOverrides({ image: ["png"] });
assert.equal(typeCategoryOverridesVersion.value, versionBefore + 2);
resetTypeCategoryOverrides();
assert.equal(typeCategoryForExtension("jpg"), "image", "重置恢复内置映射");
assert.deepEqual(
  typeCategoryExtensionList("image"),
  [...DEFAULT_CATEGORY_EXTENSIONS.image],
);

// ---- settings 值入口：读键、容错、应用 ----
applyTypeCategoryOverridesFromValues({
  [TYPE_CATEGORY_EXTENSIONS_SETTING_KEY]: '{"video":["mkv"]}',
});
assert.equal(typeCategoryForExtension("mkv"), "video");
assert.equal(typeCategoryForExtension("mp4"), "other");
applyTypeCategoryOverridesFromValues({
  [TYPE_CATEGORY_EXTENSIONS_SETTING_KEY]: "",
});
assert.equal(typeCategoryForExtension("mp4"), "video", "空串恢复内置");
applyTypeCategoryOverridesFromValues({
  [TYPE_CATEGORY_EXTENSIONS_SETTING_KEY]: "garbage{{",
});
assert.equal(typeCategoryForExtension("mp4"), "video", "非法 JSON 恢复内置");
applyTypeCategoryOverridesFromValues({});
assert.equal(typeCategoryForExtension("mp4"), "video", "缺键恢复内置");

console.log("type-category-config checks OK.");
