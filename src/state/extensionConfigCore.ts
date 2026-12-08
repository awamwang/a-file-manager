// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展配置的纯计算（无 IPC、无 contributions）：类型 coerce、存盘规范化、diff、分组。
 * 宿主 facade 与 webview shim 共用，避免两份 implementation。
 */

export type ConfigKind =
  | "string"
  | "secret"
  | "folder"
  | "file"
  | "number"
  | "boolean"
  | "enum";

/** 配置读写所需的最小行形状（声明展示字段可选）。 */
export type ConfigRowLike = {
  id: string;
  kind: ConfigKind;
  settingKey: string;
  title?: string;
  titleKey?: string | null;
  description?: string | null;
  descriptionKey?: string | null;
  managedReadonly?: boolean;
  placeholder?: string | null;
  enumValues?: string[] | null;
  order?: number;
  packId?: string | null;
  packName?: string | null;
};

export type ConfigGroupLike<T extends ConfigRowLike = ConfigRowLike> = {
  packId: string;
  packName: string;
  items: T[];
};

export function isManagedMode(mode: string | undefined): boolean {
  return mode === "managed";
}

/** 把声明列表按 pack 分组（保持输入顺序）。 */
export function groupConfigRows<T extends ConfigRowLike>(
  rows: ReadonlyArray<T>,
): ConfigGroupLike<T>[] {
  const map = new Map<string, ConfigGroupLike<T>>();
  for (const item of rows) {
    if (!item.settingKey) continue;
    const packId = item.packId ?? "";
    if (!map.has(packId)) {
      map.set(packId, { packId, packName: item.packName ?? packId, items: [] });
    }
    map.get(packId)!.items.push(item);
  }
  return [...map.values()];
}

export function coerceForInput(row: ConfigRowLike, raw: unknown): unknown {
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

export function normalizeForSave(row: ConfigRowLike, val: unknown): unknown {
  switch (row.kind) {
    case "boolean":
      return val === true;
    case "number": {
      const n = Number(val);
      return Number.isFinite(n) ? n : 0;
    }
    default: {
      let text = val == null ? "" : String(val).trim();
      // 连接地址类（settingKey 以 Url 结尾）去掉尾斜杠，与迁移前一致。
      if (/url$/i.test(row.settingKey)) text = text.replace(/\/+$/, "");
      return text;
    }
  }
}

/** 值是否为空（"没存过" → 服务端会用自己的默认值）。 */
export function isEmptyValue(row: ConfigRowLike, value: unknown): boolean {
  if (row.kind === "boolean") return false;
  if (row.kind === "number") return value == null || value === "";
  return String(value ?? "").trim() === "";
}

/** 相对原始值，哪些 settingKey 真的变了。 */
export function diffChangedKeys(
  rows: ReadonlyArray<ConfigRowLike>,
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
