// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `state/extensionConfig` 的 shim（仅扩展页面构建使用）。
 *
 * 不复用宿主门面：它静态 import `featurePack/contributions`，会把路由与 builtin 视图拖进
 * 页面 bundle。声明改由 `afm:init` 写入本地 `configExtras`；存盘/diff/重启与宿主共用
 * `extensionConfigCore` + `extensionConfigPersist`。
 */
import { ref } from "vue";
import {
  groupConfigRows,
  type ConfigKind,
  type ConfigRowLike,
} from "../../state/extensionConfigCore";

export {
  coerceForInput,
  diffChangedKeys,
  isEmptyValue,
  isManagedMode,
  normalizeForSave,
} from "../../state/extensionConfigCore";
export {
  loadConfigValues,
  loadManagedModes,
  restartManagedPack,
  saveConfig,
} from "../../state/extensionConfigPersist";

export type { ConfigKind };

/** 清单 `contributions.config[]` 的子集（页面侧只关心渲染需要的字段）。 */
export type ConfigRow = ConfigRowLike & {
  title: string;
};

export type ConfigGroup = { packId: string; packName: string; items: ConfigRow[] };

/** 由 `afm:init` 下发的声明（bootstrap 写入）。 */
export const configExtras = ref<ConfigRow[]>([]);

export function configGroups(): ConfigGroup[] {
  return groupConfigRows(configExtras.value) as ConfigGroup[];
}

export function configRowsFor(packId: string): ConfigRow[] {
  return configGroups().find((group) => group.packId === packId)?.items ?? [];
}

export function findConfigRow(settingKey: string): ConfigRow | null {
  for (const group of configGroups()) {
    const hit = group.items.find((row) => row.settingKey === settingKey);
    if (hit) return hit;
  }
  return null;
}

export function findConfigRowByPack(packId: string, id: string): ConfigRow | null {
  return configRowsFor(packId).find((row) => row.id === id) ?? null;
}
