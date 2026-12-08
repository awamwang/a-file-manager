// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展页能力「顺序」回归基线（ADR-0023 + ADR-0025）。
 *
 * 顺序的单一来源是 officialPacks.ts（由 scripts/gen-extension-catalog.mjs 从
 * packs/<official>/pack.json 的 extensionsSections[].order 生成）。Dashboard 卡片与
 * 扩展页左侧分区菜单都以它排序，标准序列：文件网关 → 知识 → 工具运行时 → Ditto。
 *
 * 为什么不能只靠「已安装」清单的 order：运行时 order 来自 `%APPDATA%\feature-packs`，
 * `dev:pack-ui` 只同步 UI bundle、不改已安装 manifest，故仓库 order 改动不会即时反映到
 * 运行界面。菜单排序改用生成的登记表（officialOrder），对任意已安装版本都成立、且与
 * 仪表盘同源。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const CANONICAL = ["file-gateway", "knowledge", "tool-runtime", "ditto"];

// 1) 生成的 officialPacks.ts 的 order 序列必须等于标准序列，且 order 互异。
const catalog = read("src/components/extensions/officialPacks.ts");
const entries = [...catalog.matchAll(
  /packId:\s*"([^"]+)",\s*sectionId:\s*"([^"]+)",\s*order:\s*(\d+)/g,
)].map((m) => ({ packId: m[1], sectionId: m[2], order: Number(m[3]) }));
assert.equal(entries.length, CANONICAL.length, "catalog must list the 4 official capabilities");
const catalogSeq = [...entries]
  .sort((a, b) => a.order - b.order || a.sectionId.localeCompare(b.sectionId))
  .map((e) => e.sectionId);
assert.deepEqual(catalogSeq, CANONICAL, "officialPacks.ts order sequence must equal the canonical sequence");
const orders = entries.map((e) => e.order);
assert.equal(new Set(orders).size, orders.length, "official orders must be distinct so `order` is the lever");

// 2) pack.json 的 extensionsSections[].order 必须与登记表一致（pack.json 才是声明源）。
for (const e of entries) {
  const dir = e.sectionId;
  const manifest = JSON.parse(read(`packs/${dir}/pack.json`));
  assert.equal(manifest.id, e.packId, `packs/${dir}/pack.json id must be ${e.packId}`);
  const section = (manifest.contributions?.extensionsSections ?? [])[0];
  assert.ok(section, `packs/${dir}: must contribute an extensionsSection`);
  assert.equal(section.id, dir, `packs/${dir}: section id mismatch`);
  assert.equal(section.order, e.order, `packs/${dir}: pack.json order must match the catalog (pack.json is the source)`);
}

// 3) getExtensionsSectionExtras 以 officialOrder 为主键，且不再先按 packId 字母序。
const contrib = read("src/state/featurePack/contributions.ts");
assert.ok(
  contrib.includes('from "../../components/extensions/officialPacks.ts"'),
  "contributions.ts must import the generated catalog",
);
const fnStart = contrib.indexOf("export function getExtensionsSectionExtras");
assert.ok(fnStart >= 0, "contributions.ts must export getExtensionsSectionExtras");
const fnBody = contrib.slice(fnStart, contrib.indexOf("export function getConfigExtras", fnStart));
assert.ok(fnBody.includes("officialOrder("), "getExtensionsSectionExtras must sort by officialOrder (catalog) as the primary key");
assert.ok(
  fnBody.includes("a.order - b.order || a.id.localeCompare(b.id)"),
  "getExtensionsSectionExtras must keep manifest order/id as the fallback tiebreak",
);
assert.ok(!fnBody.includes("pa.localeCompare(pb)"), "getExtensionsSectionExtras must not sort by packId first (the order-ignored bug)");

// 4) Dashboard 从生成的登记表取名称/简介并按 order 排序（与菜单同源），不再依赖退役的 capabilityOrder 登记表。
const dashboard = read("src/components/extensions/ExtensionsDashboardSection.vue");
assert.ok(dashboard.includes('from "./officialPacks.ts"'), "dashboard must import the generated catalog");
assert.ok(dashboard.includes("officialName("), "dashboard cards must use the pack-declared localized name");
assert.ok(!dashboard.includes("capabilityOrder.ts"), "dashboard must not depend on the retired capabilityOrder registry");

console.log("extension-order: ok");
