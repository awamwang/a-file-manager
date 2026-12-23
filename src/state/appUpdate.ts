// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 应用自更新（ADR 0035）· 前端状态与调度。
 *
 * 分工：网络与安装全在 Rust（`app_update_*` 命令）；这里只负责「什么时候问、问到之后怎么显示、
 * 点了之后弹什么」。检查是**非模态**的——发现新版只点亮关于页的徽标，绝不打断用户。
 *
 * 调度：启动后 30s 静默查一次，此后每 24h 一次；`update.autoCheck` 关闭后只剩手动检查。
 */

import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { openConfirmDialog } from "./confirmDialog.ts";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "./settingsHydrate.ts";

export const UPDATE_AUTO_CHECK_KEY = "update.autoCheck";

/**
 * 托盘「检查更新 / 更新到 vX」被点击（Rust 侧 `system_tray` 发）。
 * 名字两处必须一致：`src-tauri/src/app_update/mod.rs` 的 `UPDATE_TRAY_CHECK_EVENT`。
 */
export const UPDATE_TRAY_CHECK_EVENT = "app-update:tray-check";

/** 启动后首次静默检查的延迟：避开启动高峰（首屏列表、图标、健康探测都在这几秒）。 */
const AUTO_CHECK_DELAY_MS = 30_000;
const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type UpdateStatus = {
  currentVersion: string;
  /** `mainline` | `lite` */
  flavor: string;
  target: string;
  /** `stable` | `beta` */
  channel: string;
  installSupported: boolean;
};

export type UpdateSidecar = {
  id: string;
  packId: string;
  pid: number;
};

export type UpdateCheckResult = {
  state: "available" | "upToDate";
  currentVersion: string;
  version: string;
  notes: string;
  notesUrl: string;
  pubDate: string;
  /** 清单是从哪个宿主读到的（`github` / `oss`）。 */
  sourceHost: string;
  manifestUrl: string;
  /** 安装包的可用源，按下载顺序。 */
  sourceHosts: string[];
  /** 装之前会被关掉的进程（确认框逐条列它们）。 */
  runningSidecars: UpdateSidecar[];
  installSupported: boolean;
  /** 发布流程标记的「推荐升级」：true 时右下角主动弹框，默认 false。 */
  recommended: boolean;
  /** 弹框自定义说明；留空时前端补默认提示词「推荐升级 xx 版本」。 */
  recommendedNotes: string;
};

export const updateStatus = ref<UpdateStatus | null>(null);
export const updateResult = ref<UpdateCheckResult | null>(null);
export const updateChecking = ref(false);
export const updateInstalling = ref(false);
export const updateError = ref<string | null>(null);
export const updateAutoCheck = ref(true);

/** 「有新版」只看后端的判定结果，前端不自己比版本号（避免两处 semver 实现打架）。 */
export const updateAvailable = computed(() => updateResult.value?.state === "available");

let inFlight: Promise<UpdateCheckResult | null> | null = null;

export async function loadUpdateStatus(): Promise<UpdateStatus | null> {
  try {
    const status = await invoke<UpdateStatus>("app_update_status");
    updateStatus.value = status;
    return status;
  } catch {
    updateStatus.value = null;
    return null;
  }
}

export async function loadUpdateAutoCheck(): Promise<boolean> {
  try {
    const doc = await hydrateSettings();
    updateAutoCheck.value = doc.values?.[UPDATE_AUTO_CHECK_KEY] !== false;
  } catch {
    updateAutoCheck.value = true;
  }
  return updateAutoCheck.value;
}

export async function persistUpdateAutoCheck(next: boolean): Promise<boolean> {
  const patch: Record<string, unknown> = { [UPDATE_AUTO_CHECK_KEY]: next };
  const doc = await invoke<SettingsDocument>("settings_set", { patch });
  rememberSettingsDocument(doc);
  updateAutoCheck.value = doc.values?.[UPDATE_AUTO_CHECK_KEY] !== false;
  return updateAutoCheck.value;
}

/**
 * 查一次更新。`silent` 用于自动检查：失败不写 `updateError`，免得用户没点任何东西就看到红字。
 * 并发调用合并成一次（启动检查与用户手点可能撞在一起）。
 */
export async function checkForUpdates(
  options: { silent?: boolean } = {},
): Promise<UpdateCheckResult | null> {
  if (inFlight) return inFlight;
  updateChecking.value = true;
  if (!options.silent) updateError.value = null;
  inFlight = (async () => {
    try {
      const result = await invoke<UpdateCheckResult>("app_update_check");
      updateResult.value = result;
      updateError.value = null;
      return result;
    } catch (err) {
      if (!options.silent) updateError.value = String(err);
      return null;
    } finally {
      updateChecking.value = false;
      inFlight = null;
    }
  })();
  return inFlight;
}

export type InstallLabels = {
  confirmTitle: string;
  confirmIntro: string;
  confirmApp: string;
  sidecarName: (id: string) => string;
  confirmFootNote: string;
  confirmOk: string;
  cancelLabel: string;
};

/**
 * 弹确认框 → 用户点头 → 下载/校验/停 sidecar/静默安装/拉起（全在 Rust，装完进程自己退出）。
 * 返回 `false` 表示用户取消或安装前置失败（失败信息写进 `updateError`）。
 */
export async function installUpdate(labels: InstallLabels): Promise<boolean> {
  const result = updateResult.value;
  if (!result || result.state !== "available") return false;

  const bullets = [
    labels.confirmApp,
    ...result.runningSidecars.map((sidecar) => labels.sidecarName(sidecar.id)),
  ];
  const { confirmed } = await openConfirmDialog({
    title: labels.confirmTitle,
    message: labels.confirmIntro,
    bullets,
    note: labels.confirmFootNote,
    confirmLabel: labels.confirmOk,
    cancelLabel: labels.cancelLabel,
  });
  if (!confirmed) return false;

  updateInstalling.value = true;
  updateError.value = null;
  try {
    await invoke("app_update_install", { version: result.version });
    // 正常情况下进程在几百毫秒内退出，这里等不到后续；能走到这儿说明安装器已拉起。
    return true;
  } catch (err) {
    updateError.value = String(err);
    updateInstalling.value = false;
    return false;
  }
}

/**
 * 启动自动检查。返回一个释放函数（组件卸载时清掉定时器）。
 * 时钟不依赖页面：即使窗口被收进托盘，只要 webview 还在，检查照跑。
 */
export function startUpdateAutoCheck(): () => void {
  let disposed = false;
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;

  void loadUpdateAutoCheck().then((enabled) => {
    if (!enabled || disposed) return;
    firstTimer = setTimeout(() => {
      void checkForUpdates({ silent: true });
      repeatTimer = setInterval(
        () => void checkForUpdates({ silent: true }),
        AUTO_CHECK_INTERVAL_MS,
      );
    }, AUTO_CHECK_DELAY_MS);
  });

  return () => {
    disposed = true;
    if (firstTimer) clearTimeout(firstTimer);
    if (repeatTimer) clearInterval(repeatTimer);
  };
}
