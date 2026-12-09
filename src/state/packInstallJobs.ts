// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Feature Pack 异步安装 job 的前端状态（模块级单例）。
 *
 * 后端 `extension_host::install_job` 把安装改成「enqueue 立即返回 + 后台执行 + 事件」，
 * 本模块是它的前端镜像：
 * - `extension_host_install_jobs` 拉快照恢复（页面刷新/重挂载后事件已丢，靠查询接上）；
 * - `extension-host:install-job` 事件实时驱动同一张响应式表。
 *
 * 模块级单例（同 packManagedLifecycle 一样走 @tauri-apps/api 直连）：扩展 webview 用不了
 * 这套（命令在 webview_api.rs 禁止清单里），主 app 任意挂载点共享同一份进度。
 */
import { reactive } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** 与 extension_host::install_job::EXTENSION_INSTALL_EVENT 一致。 */
export const EXTENSION_INSTALL_EVENT = "extension-host:install-job";

export type PackInstallPhase = "downloading" | "installing" | "ensuring";
export type PackInstallJobStatus = "running" | "done" | "failed";

export type PackInstallJobResult = {
  success: boolean;
  pack: { id: string; version: string; state: string } | null;
  error: string | null;
  updated: boolean;
  previousVersion: string | null;
};

/** 与后端 InstallJobSnapshot 同构（serde camelCase）。 */
export type PackInstallJobSnapshot = {
  jobId: string;
  packId: string;
  phase: PackInstallPhase;
  status: PackInstallJobStatus;
  error: string | null;
  ensureError: string | null;
  result: PackInstallJobResult | null;
};

/** packId → 该 pack 当前 job（running 或最近一次终态；后端注册表按 pack 有界）。 */
const jobsByPackId = reactive(new Map<string, PackInstallJobSnapshot>());

let starting: Promise<void> | null = null;

async function start(): Promise<void> {
  starting ??= (async () => {
    // 先注册监听再恢复快照：恢复查询期间到来的事件不至于丢。
    await listen<PackInstallJobSnapshot>(EXTENSION_INSTALL_EVENT, (event) => {
      jobsByPackId.set(event.payload.packId, event.payload);
    });
    try {
      const snapshots = await invoke<PackInstallJobSnapshot[]>("extension_host_install_jobs");
      for (const job of snapshots) jobsByPackId.set(job.packId, job);
    } catch {
      // 查询失败不致命：后续事件仍会驱动状态。
    }
  })();
  return starting;
}

/** 挂载时调用一次：开始订阅并恢复快照（幂等，多页面共享同一单例）。 */
export function ensurePackInstallJobsStarted(): Promise<void> {
  return start();
}

/** 响应式 job 表（写入只发生在本模块内；组件用它做行内进度/禁用态）。 */
export function packInstallJobs(): ReadonlyMap<string, PackInstallJobSnapshot> {
  return jobsByPackId;
}

/** enqueue 一个安装 job（后端同 pack 幂等；立即返回初始快照，不等待装完）。 */
export async function enqueuePackInstall(packId: string): Promise<PackInstallJobSnapshot> {
  return invoke<PackInstallJobSnapshot>("extension_host_install_pack_from_feed_async", { packId });
}

/** 该 pack 是否有 running job。 */
export function runningInstallJobFor(packId: string): PackInstallJobSnapshot | null {
  const job = jobsByPackId.get(packId);
  return job && job.status === "running" ? job : null;
}

/** 全部 running job（进度横幅逐条展示；批量并行时可能不止一个）。 */
export function runningPackInstallJobs(): PackInstallJobSnapshot[] {
  return [...jobsByPackId.values()].filter((job) => job.status === "running");
}
