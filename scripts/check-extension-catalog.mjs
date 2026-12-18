// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展名称 / 简介「同源 + 由扩展包声明」回归基线（ADR-0042 + ADR-0025）。
 *
 * 单一来源 = packs/<official>/pack.json 的 `name` / `nameI18n` / `summary` / `summaryI18n`。
 * 本门钉住：
 *  1. 生成的 officialPacks.ts 与 pack.json 一致（陈旧即失败，须重跑 gen 脚本）；
 *  2. 每个官方 pack.json 都声明了全部 6 语言的 name + summary；
 *  3. 四个显示面（仪表盘 / 菜单分区 / Webview 标题 / 扩展包列表）都经 catalog 解析名称；
 *  4. 退役的宿主 i18n `extensions.cap.*` 名称键已从 6 语言移除（避免两套真相）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog, OFFICIAL_DIRS, OFFICIAL_LOCALES } from "./gen-extension-catalog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

// 1) 生成物新鲜度：committed officialPacks.ts 必须等于重新生成的结果。
const targetRel = "src/components/extensions/officialPacks.ts";
assert.equal(
  read(targetRel),
  buildCatalog(),
  `${targetRel} is stale — run \`node scripts/gen-extension-catalog.mjs\``,
);

// 2) pack.json 声明全部 6 语言的名称与简介。
for (const dir of OFFICIAL_DIRS) {
  const m = JSON.parse(read(`packs/${dir}/pack.json`));
  assert.ok(typeof m.name === "string" && m.name.length > 0, `packs/${dir}: name required`);
  assert.ok(typeof m.summary === "string" && m.summary.length > 0, `packs/${dir}: summary required`);
  for (const field of ["nameI18n", "summaryI18n"]) {
    const map = m[field];
    assert.ok(map && typeof map === "object", `packs/${dir}: ${field} required`);
    for (const locale of OFFICIAL_LOCALES) {
      assert.ok(
        typeof map[locale] === "string" && map[locale].length > 0,
        `packs/${dir}: ${field}.${locale} missing`,
      );
    }
  }
}

// 3) 四个显示面都经 catalog 解析名称。
const surfaces = {
  "ExtensionsDashboardSection.vue": "src/components/extensions/ExtensionsDashboardSection.vue",
  "ExtensionsView.vue": "src/views/ExtensionsView.vue",
  "ExtensionsPacksSection.vue": "src/components/extensions/ExtensionsPacksSection.vue",
};
assert.ok(read(surfaces["ExtensionsDashboardSection.vue"]).includes("officialSummary("), "dashboard must use catalog summary");
for (const [name, rel] of Object.entries(surfaces)) {
  assert.ok(read(rel).includes("officialName("), `${name} must resolve the pack-declared name via the catalog`);
}

// 4) 退役的宿主 i18n 名称键已从所有语言移除。
for (const locale of OFFICIAL_LOCALES) {
  const doc = JSON.parse(read(`src/i18n/locales/${locale}.json`));
  assert.ok(
    !(doc.extensions && doc.extensions.cap),
    `locale ${locale}: extensions.cap must be removed (names are now pack-declared)`,
  );
}

console.log(`extension-catalog: ok (${OFFICIAL_DIRS.length} packs × ${OFFICIAL_LOCALES.length} locales)`);
