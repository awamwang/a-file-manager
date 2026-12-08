// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展配置宿主门面：声明来自 contributions；存盘/diff/重启走共享 core + persist。
 * webview 构建把本说明符换成 shims/extensionConfig（本地 configExtras，同套 core/persist）。
 */
import {
  groupConfigRows,
  type ConfigRowLike,
} from "./extensionConfigCore";
import {
  configExtras,
  type FeaturePackConfigContribution,
} from "./featurePack/contributions";

export {
  coerceForInput,
  diffChangedKeys,
  isEmptyValue,
  isManagedMode,
  normalizeForSave,
} from "./extensionConfigCore";
export {
  loadConfigValues,
  loadManagedModes,
  restartManagedPack,
  saveConfig,
} from "./extensionConfigPersist";

/**
 * 响应式的 Pack 配置声明列表（宿主由 `contributions` 维护）。对外导出，令本模块成为
 * 「配置」的单一门面：宿主侧读声明、扩展页共享入口（`webview/bootstrap`）注入 init 下发的
 * 声明都走这里。说明符保持一致 → 打包时 `vite.webview.config` 会把本模块整体换成同名 shim，
 * bootstrap 写入与页面组件读取命中同一实例。
 */
export { configExtras };

export type ConfigRow = FeaturePackConfigContribution & { settingKey: string };

export type ConfigGroup = { packId: string; packName: string; items: ConfigRow[] };

/** 已启用 pack 声明的配置项，按 pack 分组（保持 contributions 的稳定排序）。 */
export function configGroups(): ConfigGroup[] {
  const rows = configExtras.value.filter((item) => item.settingKey) as ConfigRow[];
  return groupConfigRows(rows as ConfigRowLike[]) as ConfigGroup[];
}

/** 指定 pack 的配置项（未知/未启用 → 空数组）。 */
export function configRowsFor(packId: string): ConfigRow[] {
  return configGroups().find((g) => g.packId === packId)?.items ?? [];
}

/** 按 settingKey 找配置声明（内联单项编辑用）。 */
export function findConfigRow(settingKey: string): ConfigRow | null {
  for (const group of configGroups()) {
    const hit = group.items.find((row) => row.settingKey === settingKey);
    if (hit) return hit;
  }
  return null;
}

/** 按 pack + 声明 id 找配置声明。 */
export function findConfigRowByPack(packId: string, id: string): ConfigRow | null {
  return configRowsFor(packId).find((row) => row.id === id) ?? null;
}
