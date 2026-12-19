// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展开发模式（dev mode）的前端状态（模块级单例）。
 *
 * 后端 `extension_host::dev_link` 把「监视仓库 packs 目录 → 自动重装」做成
 * 一个全局开关 + 轮询监视线程，本模块是它的前端镜像：
 * - `extension_host_dev_mode_status` 拉开关状态与被监视 pack 清单；
 * - `setPackDevMode` 一键开/关（开 = 安装 + 监视仓库全部扩展包）；
 * - `extension-host:pack-reloaded` 事件实时驱动重载：bump `packReloadEpochs`
 *   （ExtensionWebview 按它 cache-bust 重载 iframe）→ 重取贡献 → toast。
 *
 * 模块级单例（同 packInstallJobs 一样走 @tauri-apps/api 直连）：事件监听在
 * App 挂载时启动一次，非扩展页保存源文件也能收到提示；命令在 webview_api.rs
 * 禁止清单里，扩展 webview 用不了这套。
 */
import { reactive, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { i18n } from "../i18n/index.ts";
import { toastError, toastSuccess } from "./toast";
import { reloadContributions } from "./uiReload";

/** 与 extension_host::dev_link::PACK_RELOADED_EVENT 一致。 */
export const PACK_RELOADED_EVENT = "extension-host:pack-reloaded";

/** 与后端 DevModePack 同构（serde camelCase）。 */
export type DevModePackInfo = {
  packId: string;
  sourceDir: string;
};

/** 与后端 DevModeStatus 同构（serde camelCase）。 */
export type DevModeStatusInfo = {
  enabled: boolean;
  packsDir: string | null;
  packs: DevModePackInfo[];
};

/** 与后端 PackReloadedEvent 同构（serde camelCase）。 */
export type PackReloadedEvent = {
  packId: string;
  version: string;
  ok: boolean;
  error: string | null;
  ensureError: string | null;
};

/** 开发模式开关状态（null = 尚未加载 / IPC 不可用）。 */
export const devModeEnabled = ref<boolean | null>(null);

/** 仓库 packs 目录（编译期定位；null = 目录缺失，一般只在 release 出现）。 */
export const devModePacksDir = ref<string | null>(null);

/** 仓库 packs 目录里会被监视的扩展包清单（按 packId 有序，只读预览）。 */
export const devModePacks = ref<DevModePackInfo[]>([]);

/**
 * packId → 重载次数（nonce）。后端每完成一次热重载 +1；
 * ExtensionWebview watch 它并重读 HTML，把 `<!-- afm-reload:<nonce> -->` 注释拼进 srcdoc 强制重载。
 */
export const packReloadEpochs = reactive<Record<string, number>>({});

let starting: Promise<void> | null = null;

async function load(): Promise<void> {
  try {
    const status = await invoke<DevModeStatusInfo>("extension_host_dev_mode_status");
    devModeEnabled.value = status.enabled;
    devModePacksDir.value = status.packsDir;
    devModePacks.value = status.packs;
  } catch {
    // IPC 不可用（vite-only）时保留上次状态。
  }
}

async function start(): Promise<void> {
  starting ??= (async () => {
    // 先注册监听再拉状态：查询期间到来的重载事件不至于丢（epoch 仍会 bump）。
    await listen<PackReloadedEvent>(PACK_RELOADED_EVENT, (event) => {
      const payload = event.payload;
      packReloadEpochs[payload.packId] = (packReloadEpochs[payload.packId] ?? 0) + 1;
      // 重载可能改了贡献（侧栏/路由/命令/分区导航）——立刻同步，无需手动刷新。
      void reloadContributions();
      if (payload.ok) {
        toastSuccess(i18n.global.t("extensions.devModeReloaded", { id: payload.packId, version: payload.version }));
      } else {
        toastError(i18n.global.t("extensions.devModeReloadFailed", {
          id: payload.packId,
          error: payload.error ?? "",
        }));
      }
    });
    await load();
  })();
  return starting;
}

/** App 挂载时调用一次：开始订阅并恢复开关状态（幂等，多入口共享同一单例）。 */
export function ensurePackDevLinksStarted(): Promise<void> {
  return start();
}

/**
 * 一键开/关扩展开发模式（全部仓库 pack 一起，无逐包控制）。
 * 成功后刷新本地状态镜像；失败向上抛（调用方回滚 checkbox 并提示）。
 */
export async function setPackDevMode(enabled: boolean): Promise<void> {
  const status = await invoke<DevModeStatusInfo>("extension_host_dev_mode_set", { enabled });
  devModeEnabled.value = status.enabled;
  devModePacksDir.value = status.packsDir;
  devModePacks.value = status.packs;
}
