// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 服务型扩展页面共用的托管依赖生命周期：读记录、ensure、健康事件订阅。
 * 各扩展视图只保留自身深度行为（能力浏览器、知识库状态文案、Ditto 写库等）。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  managedPackNeedsEnsure,
  matchManagedPackRecord,
  type ManagedPackRecord,
} from "./packManagedLifecycleCore";

export {
  managedPackJustSpawned,
  managedPackNeedsEnsure,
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
 * 页面打开时的自动连接启动：读托管记录，仅当「已启用且不健康/未启动」才 ensure。
 * 失败不在这里吞掉重试——后端守护会按退避持续重试并广播健康事件，页面订阅后自动刷新。
 */
export async function ensureManagedPackOnOpen(
  packId: string,
): Promise<ManagedPackRecord | null> {
  const record = await listManagedPackRecord(packId);
  if (!managedPackNeedsEnsure(record)) return record;
  return ensureManagedPack(packId);
}

/**
 * 重启托管服务：先 stop（仅 AFM 自启 pid），再 ensure 重新拉起，让新配置 / env 生效。
 * AFM 自启的 sidecar 已纳入 KILL_ON_JOB_CLOSE job，stop 能真正杀掉，故 ensure 会 spawn
 * 全新实例并注入最新 env。附着的外部实例 stop 会拒绝——忽略后 ensure 退化为附着（等价连接）。
 */
export async function restartManagedPack(packId: string): Promise<ManagedPackRecord> {
  try {
    await invoke("managed_dependency_stop", { id: packId });
    // 给 OS 释放监听端口留一拍，避免 ensure 附着到正在退出的旧进程。
    await new Promise((resolve) => setTimeout(resolve, 800));
  } catch {
    /* 非自启 / 已停：无需停，直接 ensure */
  }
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
