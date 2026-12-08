// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展页能力顺序回归基线（ADR-0023 + ADR-0025）。
 *
 * 钉住两条互相一致：
 *  1. 左侧分区菜单的顺序——由 pack.json contributions.extensionsSections[].order
 *     经 getExtensionsSectionExtras（以 order 为主键）排序得到，必须等于标准序列
 *     文件网关 → 知识 → 工具运行时 → Ditto。
 *  2. Dashboard 卡片顺序——由 capabilityOrder.ts 的 CAPABILITY_ORDER 驱动，
 *     其 order 必须与各 pack.json 的 section order 一致（同一序列）。
 * 另外钉住 getExtensionsSectionExtras 仍以 order 为主键、按 id 兜底，且不再
 * 先按 packId 字母序（否则 order 跨 Pack 失效 = 本次 bug 复现）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

// 标准序列（依赖层次：底层网关 → 上层工具）与共享登记表 order。
const CANONICAL = ["file-gateway", "knowledge", "tool-runtime", "ditto"];
const REGISTRY_ORDER = {
  "awam.file-gateway": 10,
  "awam.knowledge": 20,
  "awam.tool-runtime": 30,
  "awam.ditto": 40,
};
const sectionOrder = (id) => {
  const packId = `awam.${id}`;
  assert.ok(packId in REGISTRY_ORDER, `unknown capability in canonical sequence: ${id}`);
  return REGISTRY_ORDER[packId];
};

// 1) 真实解析清单：每个 pack 只有一条对应 section，order 与登记表一致，webview order 同值。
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
    sectionOrder(id),
    `${id}: extensionsSections[].order must equal registry order ${sectionOrder(id)} (was ${section.order})`,
  );
  sections.push(section);

  const webview = (manifest.contributions?.webviews ?? []).find((wv) => wv.id === "main");
  assert.ok(webview, `${id}: must declare a main webview page`);
  assert.equal(
    webview.order,
    section.order,
    `${id}: webview order must match its section order (keep menu + webview list in sync)`,
  );
}

// 2) 复刻 getExtensionsSectionExtras 的 order 主键排序（order, id），结果必须等于标准序列。
const menuSeq = [...sections]
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  .map((s) => s.id);
assert.deepEqual(menuSeq, CANONICAL, "menu sections ordered by manifest `order` must equal the canonical sequence");

// order 必须互不相同，否则跨 Pack order 形同虚设（回归到按 id/packId 排序）。
const orders = sections.map((s) => s.order);
assert.equal(new Set(orders).size, orders.length, "section orders must be distinct so `order` is the lever");

// 3) 共享登记表 capabilityOrder.ts 的 CAPABILITY_ORDER 必须与 REGISTRY_ORDER 完全一致。
const registry = read("src/components/extensions/capabilityOrder.ts");
const parsedRegistry = {};
for (const m of registry.matchAll(/\{\s*packId:\s*"([^"]+)"\s*,\s*order:\s*(\d+)\s*,?\s*\}/g)) {
  parsedRegistry[m[1]] = Number(m[2]);
}
assert.deepEqual(parsedRegistry, REGISTRY_ORDER, "capabilityOrder.ts CAPABILITY_ORDER must match the manifest orders (single source)");

// Dashboard 卡片以 capabilityOrderOf 排序，且仍从登记表取能力清单（不再有本地硬编码列表）。
const dashboard = read("src/components/extensions/ExtensionsDashboardSection.vue");
assert.ok(dashboard.includes('from "./capabilityOrder.ts"'), "dashboard must import the shared capability registry");
assert.ok(dashboard.includes("capabilityOrderOf("), "dashboard cards must be sorted by the shared order");

// 4) getExtensionsSectionExtras 仍以 order 为主键，且不再先按 packId 字母序。
const contrib = read("src/state/featurePack/contributions.ts");
const fnStart = contrib.indexOf("export function getExtensionsSectionExtras");
assert.ok(fnStart >= 0, "contributions.ts must export getExtensionsSectionExtras");
const fnBody = contrib.slice(fnStart, contrib.indexOf("export function getConfigExtras", fnStart));
assert.ok(
  fnBody.includes("a.order - b.order || a.id.localeCompare(b.id)"),
  "getExtensionsSectionExtras must sort by `order` primary with `id` tiebreak",
);
assert.ok(
  !fnBody.includes("pa.localeCompare(pb)"),
  "getExtensionsSectionExtras must not sort by packId first (that is the order-ignored bug)",
);

console.log("extension-order: ok");
