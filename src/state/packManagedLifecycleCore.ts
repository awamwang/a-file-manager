// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 托管依赖页面生命周期的纯计算（无 IPC）：记录匹配与「刚拉起」判定。
 */

/** 前端用到的托管记录子集（camelCase，对齐后端 ManagedDependencyRecord）。 */
export type ManagedPackRecord = {
  id: string;
  packId: string;
  mode: string;
  baseUrl: string;
  health: string;
  spawnedPid?: number | null;
};

/** 在 list 结果里按 id / packId 定位一条记录（两种键都接受）。 */
export function matchManagedPackRecord(
  records: ReadonlyArray<ManagedPackRecord>,
  packId: string,
): ManagedPackRecord | null {
  return records.find((item) => item.id === packId || item.packId === packId) ?? null;
}

/** ensure 刚返回时是否仍在预热（用于「已拉起 / 已附着」文案）。 */
export function managedPackJustSpawned(record: ManagedPackRecord): boolean {
  return record.health === "starting";
}

/**
 * 页面打开时是否应主动 ensure：只对「已存在托管记录 + managed 模式 + 非健康/非启动中」触发。
 * - 无记录（pack 未启用/被禁用）不调 ensure，避免 unknown id 报错；
 * - starting 交给后端健康收敛与守护，避免页面挂载与启动恢复并发重复拉起；
 * - config 模式不归 AFM 拉起。
 */
export function managedPackNeedsEnsure(record: ManagedPackRecord | null): boolean {
  if (!record || record.mode !== "managed") return false;
  return record.health !== "healthy" && record.health !== "starting";
}
