// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展配置的存盘与托管重启（有 IPC，无 contributions）。
 * 宿主与 webview 共用；webview 构建里 `@tauri-apps/api/core` 会被 alias 成 shim。
 */
import { invoke } from "@tauri-apps/api/core";
import {
  coerceForInput,
  diffChangedKeys,
  isManagedMode,
  normalizeForSave,
  type ConfigRowLike,
} from "./extensionConfigCore";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "./settingsHydrate";

type ManagedRecord = { packId: string; mode: string };

/** 读取托管模式映射（packId → mode）。 */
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

/** 从 settings 文档读出这些行的当前值（缺失按类型默认）。 */
export async function loadConfigValues(
  rows: ReadonlyArray<ConfigRowLike>,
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

/** 重启受影响的托管服务：stop 仅作用于 AFM 自启 pid；附着/未拉起时 stop 会报错，忽略后 ensure。 */
export async function restartManagedPack(packId: string): Promise<void> {
  try {
    await invoke("managed_dependency_stop", { id: packId });
  } catch {
    /* 非自启实例，无需停 */
  }
  await invoke("managed_dependency_ensure", { id: packId });
}

/**
 * 保存这些行的值，并对「值有变化且处于托管模式」的 pack 重启使配置生效。
 * 返回已重启的 packId；抛错由调用方提示。
 */
export async function saveConfig(
  rows: ReadonlyArray<ConfigRowLike>,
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
      // 重启失败不阻断保存结果；调用方按 success 提示，服务健康页会显示真实状态。
    }
  }
  return restarted;
}
