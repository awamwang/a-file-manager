// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `state/extensionConfig` 的 shim（仅扩展页面构建使用）。
 *
 * 为什么不直接复用宿主模块：它静态 import `featurePack/contributions`，那条链会
 * 把宿主路由表、侧栏、甚至 `builtinEntries` 里的所有内置视图拖进页面 bundle。
 * 页面只需要「读声明 / 读值 / 存值 / 触发重启」这一小组能力，因此这里自包含实现
 * （读设置仍走 `settingsHydrate`，它只依赖 IPC）。
 */
import { ref } from "vue";
import { invoke } from "./tauriCore";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "../../state/settingsHydrate";

export type ConfigKind = "string" | "secret" | "number" | "boolean" | "enum";

/** 清单 `contributions.config[]` 的子集（页面侧只关心渲染需要的字段）。 */
export type ConfigRow = {
  id: string;
  title: string;
  titleKey?: string | null;
  description?: string | null;
  descriptionKey?: string | null;
  kind: ConfigKind;
  settingKey: string;
  managedReadonly?: boolean;
  placeholder?: string | null;
  enumValues?: string[] | null;
  order?: number;
  packId?: string | null;
  packName?: string | null;
};

export type ConfigGroup = { packId: string; packName: string; items: ConfigRow[] };

/** 由 `afm:init` 下发的声明（bootstrap 写入）。 */
export const configExtras = ref<ConfigRow[]>([]);

type ManagedRecord = { packId: string; mode: string };

export function configGroups(): ConfigGroup[] {
  const map = new Map<string, ConfigGroup>();
  for (const item of configExtras.value) {
    if (!item.settingKey) continue;
    const packId = item.packId ?? "";
    if (!map.has(packId)) {
      map.set(packId, { packId, packName: item.packName ?? packId, items: [] });
    }
    map.get(packId)!.items.push(item);
  }
  return [...map.values()];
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

export function isManagedMode(mode: string | undefined): boolean {
  return mode === "managed";
}

export async function loadManagedModes(): Promise<Record<string, string>> {
  try {
    const records = await invoke<ManagedRecord[]>("managed_dependency_list");
    const map: Record<string, string> = {};
    for (const record of records) map[record.packId] = record.mode;
    return map;
  } catch {
    return {};
  }
}

export function coerceForInput(row: ConfigRow, raw: unknown): unknown {
  switch (row.kind) {
    case "boolean":
      return raw === true;
    case "number":
      if (typeof raw === "number") return raw;
      if (raw != null && String(raw).trim() !== "") {
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
      }
      return 0;
    default:
      return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
  }
}

export function normalizeForSave(row: ConfigRow, val: unknown): unknown {
  switch (row.kind) {
    case "boolean":
      return val === true;
    case "number": {
      const n = Number(val);
      return Number.isFinite(n) ? n : 0;
    }
    default: {
      let text = val == null ? "" : String(val).trim();
      // 连接地址类（settingKey 以 Url 结尾）去掉尾斜杠，与宿主实现保持一致。
      if (/url$/i.test(row.settingKey)) text = text.replace(/\/+$/, "");
      return text;
    }
  }
}

export async function loadConfigValues(
  rows: ConfigRow[],
): Promise<Record<string, unknown>> {
  let doc: SettingsDocument | null = null;
  try {
    doc = await hydrateSettings();
  } catch {
    doc = null;
  }
  const values: Record<string, unknown> = {};
  for (const row of rows) {
    values[row.settingKey] = coerceForInput(row, doc?.values[row.settingKey]);
  }
  return values;
}

export function isEmptyValue(row: ConfigRow, value: unknown): boolean {
  if (row.kind === "boolean") return false;
  if (row.kind === "number") return value == null || value === "";
  return String(value ?? "").trim() === "";
}

export function diffChangedKeys(
  rows: ConfigRow[],
  values: Record<string, unknown>,
  original: Record<string, unknown>,
): string[] {
  const changed: string[] = [];
  for (const row of rows) {
    const next = normalizeForSave(row, values[row.settingKey]);
    const prev = normalizeForSave(row, original[row.settingKey]);
    if (JSON.stringify(next) !== JSON.stringify(prev)) changed.push(row.settingKey);
  }
  return changed;
}

export async function restartManagedPack(packId: string): Promise<void> {
  try {
    await invoke("managed_dependency_stop", { id: packId });
  } catch {
    /* 非自启实例，无需停 */
  }
  await invoke("managed_dependency_ensure", { id: packId });
}

export async function saveConfig(
  rows: ConfigRow[],
  values: Record<string, unknown>,
  original: Record<string, unknown>,
  managedModes: Record<string, string>,
): Promise<string[]> {
  const patch: Record<string, unknown> = {};
  for (const row of rows) {
    patch[row.settingKey] = normalizeForSave(row, values[row.settingKey]);
  }
  const doc = await invoke<SettingsDocument>("settings_set", { patch });
  rememberSettingsDocument(doc);

  const changed = new Set(diffChangedKeys(rows, values, original));
  const packs = new Set(
    rows
      .filter((row) => changed.has(row.settingKey))
      .map((row) => row.packId ?? "")
      .filter((packId) => packId && isManagedMode(managedModes[packId])),
  );
  const restarted: string[] = [];
  for (const packId of packs) {
    try {
      await restartManagedPack(packId);
      restarted.push(packId);
    } catch {
      /* 重启失败不阻断保存；服务健康页会显示真实状态 */
    }
  }
  return restarted;
}
