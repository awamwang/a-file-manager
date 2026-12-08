// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 服务型扩展页面共用的托管依赖生命周期：读记录、ensure、健康事件订阅。
 * 各扩展视图只保留自身深度行为（能力浏览器、知识库状态文案、Ditto 写库等）。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  matchManagedPackRecord,
  type ManagedPackRecord,
} from "./packManagedLifecycleCore";

export {
  managedPackJustSpawned,
  matchManagedPackRecord,
  type ManagedPackRecord,
} from "./packManagedLifecycleCore";

/** 与 managed_dependency::commands::MANAGED_HEALTH_EVENT 一致。 */
export const MANAGED_HEALTH_EVENT = "managed-dependency:health-changed";

/** 健康事件过滤：只认本 pack，或任意托管健康变化都刷新。 */
export type ManagedHealthListenMode = "pack" | "any";

/** 拉取并匹配一条托管记录；无记录时返回 null。 */
export async function listManagedPackRecord(packId: string): Promise<ManagedPackRecord | null> {
  const records = await invoke<ManagedPackRecord[]>("managed_dependency_list");
  return matchManagedPackRecord(records, packId);
}

/** attach-or-spawn：统一走 managed_dependency_ensure。 */
export async function ensureManagedPack(packId: string): Promise<ManagedPackRecord> {
  return invoke<ManagedPackRecord>("managed_dependency_ensure", { id: packId });
}

/**
 * 订阅托管健康收敛事件。
 * - `pack`：payload 等于 packId 才回调（知识库 / 工具运行时 / Ditto）
 * - `any`：任意变化都回调（文件网关：list 再匹配）
 */
export async function subscribeManagedPackHealth(
  packId: string,
  onEvent: () => void,
  mode: ManagedHealthListenMode = "pack",
): Promise<UnlistenFn> {
  return listen<string>(MANAGED_HEALTH_EVENT, (event) => {
    if (mode === "any" || event.payload === packId) {
      onEvent();
    }
  });
}
