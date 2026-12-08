// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展页能力顺序的单一来源（ADR-0023）。
 *
 * 标准序列：文件网关 → 知识 → 工具运行时 → Ditto（自底层网关到上层工具的依赖层次）。
 * Dashboard 卡片（ExtensionsDashboardSection.vue）与扩展页左侧分区菜单
 * （contributions.getExtensionsSectionExtras）都以这份 order 为准；各 pack.json
 * 的 `contributions.extensionsSections[].order` 与此一致，由
 * `scripts/check-extension-order.mjs` 钉住，防止两处顺序再次漂移。
 */

export type CapabilityDef = {
  packId: string;
  nameKey: string;
  descKey: string;
};

/** 能力 → 显示顺序。order 与对应 pack.json extensionsSections[].order 对齐。 */
export const CAPABILITY_ORDER: ReadonlyArray<{ packId: string; order: number }> = [
  { packId: "awam.file-gateway", order: 10 },
  { packId: "awam.knowledge", order: 20 },
  { packId: "awam.tool-runtime", order: 30 },
  { packId: "awam.ditto", order: 40 },
];

/** 能力清单（Dashboard 卡片按 order 排序，与分区菜单同源）。 */
export const CAPABILITIES: readonly CapabilityDef[] = [
  {
    packId: "awam.file-gateway",
    nameKey: "extensions.cap.fileGateway.name",
    descKey: "extensions.cap.fileGateway.desc",
  },
  {
    packId: "awam.knowledge",
    nameKey: "extensions.cap.knowledge.name",
    descKey: "extensions.cap.knowledge.desc",
  },
  {
    packId: "awam.tool-runtime",
    nameKey: "extensions.cap.toolRuntime.name",
    descKey: "extensions.cap.toolRuntime.desc",
  },
  {
    packId: "awam.ditto",
    nameKey: "extensions.cap.ditto.name",
    descKey: "extensions.cap.ditto.desc",
  },
];

/** packId 在标准序列中的 order；未登记能力沉到末尾。 */
export function capabilityOrderOf(packId: string): number {
  const found = CAPABILITY_ORDER.find((c) => c.packId === packId);
  return found ? found.order : Number.MAX_SAFE_INTEGER;
}
