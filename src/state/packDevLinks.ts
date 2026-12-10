// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 本地扩展开发模式（dev link）的前端状态（模块级单例）。
 *
 * 后端 `extension_host::dev_link` 把「本地源目录 → 自动重装」做成宿主命令 +
 * 轮询监视线程，本模块是它的前端镜像：
 * - `extension_host_dev_links` 拉记录列表（链接/断开后刷新）；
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

/** 与后端 DevLinkRecord 同构（serde camelCase）。 */
export type PackDevLinkRecord = {
  packId: string;
  sourceDir: string;
};

/** 与后端 PackReloadedEvent 同构（serde camelCase）。 */
export type PackReloadedEvent = {
  packId: string;
  version: string;
  ok: boolean;
  error: string | null;
  ensureError: string | null;
};

/** 当前全部 dev 链接（按 packId 有序）。 */
export const devLinks = ref<PackDevLinkRecord[]>([]);

/**
 * packId → 重载次数（nonce）。后端每完成一次热重载 +1；
 * ExtensionWebview watch 它把 `?afm-reload=<nonce>` 拼进 iframe src 做 cache-bust。
 */
export const packReloadEpochs = reactive<Record<string, number>>({});

let starting: Promise<void> | null = null;

async function load(): Promise<void> {
  try {
    devLinks.value = await invoke<PackDevLinkRecord[]>("extension_host_dev_links");
  } catch {
    // IPC 不可用（vite-only）时保留上次列表。
  }
}

async function start(): Promise<void> {
  starting ??= (async () => {
    // 先注册监听再拉列表：查询期间到来的重载事件不至于丢（epoch 仍会 bump）。
    await listen<PackReloadedEvent>(PACK_RELOADED_EVENT, (event) => {
      const payload = event.payload;
      packReloadEpochs[payload.packId] = (packReloadEpochs[payload.packId] ?? 0) + 1;
      // 重载可能改了贡献（侧栏/路由/命令/分区导航）——立刻同步，无需手动刷新。
      void reloadContributions();
      if (payload.ok) {
        toastSuccess(i18n.global.t("extensions.devLinkReloaded", { id: payload.packId, version: payload.version }));
      } else {
        toastError(i18n.global.t("extensions.devLinkReloadFailed", {
          id: payload.packId,
          error: payload.error ?? "",
        }));
      }
    });
    await load();
  })();
  return starting;
}

/** App 挂载时调用一次：开始订阅并恢复链接列表（幂等，多入口共享同一单例）。 */
export function ensurePackDevLinksStarted(): Promise<void> {
  return start();
}

/** 链接本地扩展源目录：立即安装 + 起后端监视线程；返回链接记录。 */
export async function linkDevPack(sourceDir: string): Promise<PackDevLinkRecord> {
  const record = await invoke<PackDevLinkRecord>("extension_host_dev_link", { sourceDir });
  await load();
  return record;
}

/** 断开 dev 链接（停监视线程 + 删记录；已装 pack 保留）。 */
export async function unlinkDevPack(packId: string): Promise<void> {
  await invoke("extension_host_dev_unlink", { packId });
  await load();
}
