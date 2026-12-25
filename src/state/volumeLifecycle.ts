// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0045: removable volume lifecycle — native hotplug subscription,
 * OS-authoritative safe eject, and the shared confirm-and-eject flow.
 *
 * The backend watcher emits `navigator:volumes-changed`; we invalidate the
 * single-flight drives cache and re-enumerate without touching the current
 * browse/Work Group state (no polling).
 */

import { ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { i18n } from "../i18n";
import {
  getCachedPlatformCapabilities,
  hydratePlatform,
} from "../config/platform";
import { openConfirmDialog } from "./confirmDialog";
import { toastError, toastSuccess } from "./toast";
import { reloadDrives, type DriveInfo } from "./guide";

/** 与后端 `navigator::volume_watcher::VOLUMES_CHANGED_EVENT` 一致。 */
export const VOLUMES_CHANGED_EVENT = "navigator:volumes-changed";

/** 与后端 `platform::VolumeInfo` 同构（serde camelCase）。 */
export type VolumeInfo = {
  fileSystem: string;
  supportsRecycleBin: boolean;
  ejectable: boolean;
};

let watchStarting: Promise<void> | null = null;

/** Subscribe to native hotplug events once; a volume change reloads drives. */
export function ensureVolumesWatchStarted(): Promise<void> {
  if (!watchStarting) {
    watchStarting = listen(VOLUMES_CHANGED_EVENT, () => {
      // Only the volume list is invalidated — never interrupts the current browse.
      void reloadDrives().catch(() => undefined);
    })
      .then(() => undefined)
      .catch((err) => {
        // Allow a later retry instead of caching the rejection forever.
        watchStarting = null;
        throw err;
      });
  }
  return watchStarting;
}

/** Only removable media and optical drives may be ejected (mirrors backend). */
export function isEjectableDriveKind(kind: DriveInfo["kind"]): boolean {
  return kind === "removable" || kind === "cdrom";
}

/** Reactive capability mirror: sync cache first, refreshed by the single-flight IPC. */
const platformCaps = ref(getCachedPlatformCapabilities());

/** Re-read host capabilities (shared single-flight with bootstrap; never rejects). */
export function syncPlatformCaps(): Promise<void> {
  return hydratePlatform().then((resolved) => {
    platformCaps.value = resolved;
  });
}

/** ADR 0045: eject only when the host supports it and the volume is removable/CD-ROM. */
export function canEjectDrive(kind: DriveInfo["kind"] | undefined): boolean {
  return platformCaps.value.volumeEject && isEjectableDriveKind(kind);
}

/** ADR 0045: volume-level info; null when the host command is unavailable. */
export async function fetchVolumeInfo(path: string): Promise<VolumeInfo | null> {
  try {
    return await invoke<VolumeInfo>("navigator_volume_info", { path });
  } catch {
    return null;
  }
}

/** ADR 0045: OS-authoritative eject; rejects with the OS refusal reason. */
export async function ejectVolume(path: string): Promise<void> {
  await invoke("navigator_eject_volume", { path });
}

export type EjectTarget = {
  path: string;
  /** Human label shown in the confirm dialog and toasts. */
  name: string;
};

/** Path of the volume currently being ejected (single-flight per action). */
export const ejectingVolumePath = ref<string | null>(null);

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Card / menu entry point: 二次确认（弹出失败有数据丢失风险）→ OS eject →
 * success toast + reload drives；被拒绝时把系统原因以 error toast 常驻展示。
 */
export async function ejectVolumeWithConfirm(target: EjectTarget): Promise<void> {
  if (ejectingVolumePath.value) return;
  const t = i18n.global.t;
  const { confirmed } = await openConfirmDialog({
    title: t("guide.eject.title", { name: target.name }),
    message: t("guide.eject.message"),
    confirmLabel: t("guide.eject.confirm"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed) return;
  ejectingVolumePath.value = target.path;
  try {
    await ejectVolume(target.path);
    toastSuccess(t("guide.eject.success", { name: target.name }));
    await reloadDrives().catch(() => undefined);
  } catch (err) {
    toastError(t("guide.eject.failed", { name: target.name, reason: errorText(err) }));
  } finally {
    ejectingVolumePath.value = null;
  }
}
