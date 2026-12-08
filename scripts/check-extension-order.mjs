// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展页能力顺序回归基线（ADR-0023 + ADR-0025）。
 *
 * 单一来源是 capabilityOrder.ts 的 CAPABILITY_ORDER 登记表：Dashboard 卡片与扩展页左侧
 * 分区菜单都以它排序，故两者顺序必然一致（标准序列 文件网关 → 知识 → 工具运行时 → Ditto）。
 *
 * 为什么菜单不能只靠 pack.json 的 `order`：运行时 order 取自「已安装」清单
 * （`%APPDATA%\feature-packs`），`dev:pack-ui` 只同步 UI bundle、不更新已安装 manifest，
 * 故仓库 order 改动不会即时反映到运行中的界面。登记表优先、清单 order 仅作未登记
 * 能力（第三方 Pack）的兜底，才能保证仪表盘 == 菜单。
 *
 * 本门钉住：
 *  1. 登记表 CAPABILITY_ORDER 与标准序列一致；
 *  2. 四包 pack.json 的 section/webview order 与登记表一致（兜底不漂移）；
 *  3. 复刻 getExtensionsSectionExtras 的「登记表 order 主键」排序 == 标准序列；
 *  4. getExtensionsSectionExtras 以 capabilityOrderOf 为主键、不再先按 packId 字母序；
 *  5. Dashboard 从登记表导入并按 capabilityOrderOf 排序。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

// 标准序列（依赖层次：底层网关 → 上层工具）。
const CANONICAL = ["file-gateway", "knowledge", "tool-runtime", "ditto"];

// 1) 共享登记表 capabilityOrder.ts 的 CAPABILITY_ORDER 必须编码标准序列。
const registry = read("src/components/extensions/capabilityOrder.ts");
const REGISTRY_ORDER = {};
for (const m of registry.matchAll(/\{\s*packId:\s*"([^"]+)"\s*,\s*order:\s*(\d+)\s*\}/g)) {
  REGISTRY_ORDER[m[1]] = Number(m[2]);
}
const expectedRegistry = Object.fromEntries(CANONICAL.map((id, i) => [`awam.${id}`, (i + 1) * 10]));
assert.deepEqual(REGISTRY_ORDER, expectedRegistry, "capabilityOrder.ts CAPABILITY_ORDER must encode the canonical sequence (file-gateway→knowledge→tool-runtime→ditto)");

const capabilityOrderOf = (packId) =>
  packId in REGISTRY_ORDER ? REGISTRY_ORDER[packId] : Number.MAX_SAFE_INTEGER;

// 2) 真实解析清单：每个 pack 一条 section，order 与登记表一致，webview order 同值。
const sections = [];
for (const id of CANONICAL) {
  const packId = `awam.${id}`;
  const manifest = JSON.parse(read(`packs/${id}/pack.json`));
  assert.equal(manifest.id, packId, `packs/${id}/pack.json id must be ${packId}`);

  const packSections = manifest.contributions?.extensionsSections ?? [];
  assert.equal(packSections.length, 1, `${id}: must contribute exactly one extensionsSection`);
  const section = packSections[0];
  assert.equal(section.id, id, `${id}: section id mismatch`);
  assert.equal(
    section.order,
    capabilityOrderOf(packId),
    `${id}: extensionsSections[].order must match the registry order (fallback stays consistent; was ${section.order})`,
  );
  sections.push({ id, order: section.order, packId });

  const webview = (manifest.contributions?.webviews ?? []).find((wv) => wv.id === "main");
  assert.ok(webview, `${id}: must declare a main webview page`);
  assert.equal(webview.order, section.order, `${id}: webview order must match its section order`);
}

// 3) 复刻 getExtensionsSectionExtras 的排序（登记表 order 主键，清单 order/id 兜底）。
const menuSeq = [...sections]
  .sort((a, b) => {
    const oa = capabilityOrderOf(a.packId);
    const ob = capabilityOrderOf(b.packId);
    if (oa !== ob) return oa - ob;
    return a.order - b.order || a.id.localeCompare(b.id);
  })
  .map((s) => s.id);
assert.deepEqual(menuSeq, CANONICAL, "menu sections sorted by the registry must equal the canonical sequence");

// 4) getExtensionsSectionExtras 以 capabilityOrderOf 为主键，且不再先按 packId 字母序。
const contrib = read("src/state/featurePack/contributions.ts");
assert.ok(
  contrib.includes('from "../../components/extensions/capabilityOrder.ts"'),
  "contributions.ts must import the shared capability registry",
);
const fnStart = contrib.indexOf("export function getExtensionsSectionExtras");
assert.ok(fnStart >= 0, "contributions.ts must export getExtensionsSectionExtras");
const fnBody = contrib.slice(fnStart, contrib.indexOf("export function getConfigExtras", fnStart));
assert.ok(fnBody.includes("capabilityOrderOf("), "getExtensionsSectionExtras must sort by capabilityOrderOf (registry) as the primary key");
assert.ok(
  fnBody.includes("a.order - b.order || a.id.localeCompare(b.id)"),
  "getExtensionsSectionExtras must keep manifest order/id as the fallback tiebreak",
);
assert.ok(
  !fnBody.includes("pa.localeCompare(pb)"),
  "getExtensionsSectionExtras must not sort by packId first (that is the order-ignored bug)",
);

// 5) Dashboard 从登记表导入并按 capabilityOrderOf 排序（与菜单同源）。
const dashboard = read("src/components/extensions/ExtensionsDashboardSection.vue");
assert.ok(dashboard.includes('from "./capabilityOrder.ts"'), "dashboard must import the shared capability registry");
assert.ok(dashboard.includes("capabilityOrderOf("), "dashboard cards must be sorted by the shared order");

console.log("extension-order: ok");
