// SPDX-License-Identifier: GPL-3.0-or-later
/** Navigator guide page path + places APIs (drives / user folders) — AIA-148. */

import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { GUIDE_PATH, isGuidePath, normalizeGuideKey } from "./path.ts";

export { GUIDE_PATH, isGuidePath, normalizeGuideKey };

export type DriveKind =
  | "fixed"
  | "removable"
  | "remote"
  | "cdrom"
  | "ramdisk"
  | "unknown";

export type DriveInfo = {
  letter: string;
  path: string;
  label: string;
  kind?: DriveKind;
};

export type DiskSpaceInfo = {
  path: string;
  freeBytes: number;
  totalBytes: number;
};

export type UserFolders = {
  home: string;
  desktop: string | null;
  documents: string | null;
  downloads: string | null;
  pictures: string | null;
  music: string | null;
  videos: string | null;
  onedrive?: string | null;
};

export type LibraryPlace = {
  id: string;
  path: string;
};

export type NetworkPlace = {
  name: string;
  path: string;
};

export type ShellPlaces = {
  onedrive: string | null;
  libraries: LibraryPlace[];
  network: NetworkPlace[];
};

export type UserFolderId =
  | "home"
  | "desktop"
  | "documents"
  | "downloads"
  | "pictures"
  | "music"
  | "videos";

export type UserFolderItem = {
  id: UserFolderId;
  path: string;
};

export const drivesList = ref<DriveInfo[]>([]);
export const userFolders = ref<UserFolders | null>(null);
export const shellPlaces = ref<ShellPlaces | null>(null);
/** Mapped + LAN-discovered network shares (lazy, ADR 0026). Empty until loaded. */
export const networkShares = ref<NetworkPlace[]>([]);
/** Shared load state so the startup pre-warm and the tree/Guide stay in sync. */
export const networkSharesLoading = ref(false);
export const networkSharesLoaded = ref(false);

let drivesHydrate: Promise<DriveInfo[]> | null = null;
let networkSharesHydrate: Promise<NetworkPlace[]> | null = null;

export function guideTabName(translate: (key: string) => string): string {
  return translate("guide.tabName");
}

/** Cold-start: FolderTree + places share one `navigator_list_drives` flight. */
export function loadDrives(): Promise<DriveInfo[]> {
  if (drivesHydrate) return drivesHydrate;
  drivesHydrate = (async () => {
    const list = await invoke<DriveInfo[]>("navigator_list_drives");
    drivesList.value = list;
    return list;
  })().catch((err) => {
    drivesHydrate = null;
    throw err;
  });
  return drivesHydrate;
}

/** ADR 0045: hotplug / eject invalidates the single-flight cache and re-enumerates. */
export function reloadDrives(): Promise<DriveInfo[]> {
  drivesHydrate = null;
  return loadDrives();
}

export async function loadUserFolders(): Promise<UserFolders> {
  const folders = await invoke<UserFolders>("navigator_user_folders");
  userFolders.value = folders;
  return folders;
}

export async function loadShellPlaces(): Promise<ShellPlaces> {
  const places = await invoke<ShellPlaces>("navigator_shell_places");
  shellPlaces.value = places;
  return places;
}

/**
 * ADR 0026: lazy network-share discovery (`navigator_network_shares`). Shares
 * the result with the Guide network cards and the This PC → Network tree node,
 * so a cold start fires the (potentially slow) `net view` / `mount` probe once.
 */
export function loadNetworkShares(): Promise<NetworkPlace[]> {
  if (networkSharesHydrate) return networkSharesHydrate;
  networkSharesLoading.value = true;
  const run = (async () => {
    const list = await invoke<NetworkPlace[]>("navigator_network_shares");
    networkShares.value = list;
    return list;
  })().finally(() => {
    networkSharesLoading.value = false;
    networkSharesLoaded.value = true;
  });
  // Cache the resolved promise; reset the single-flight guard on failure so a
  // later expand can retry the (slow) WS-Discovery enumeration.
  networkSharesHydrate = run.catch((err) => {
    networkSharesHydrate = null;
    throw err;
  });
  return networkSharesHydrate;
}

export async function loadNavigatorPlaces(): Promise<void> {
  await Promise.all([
    loadDrives().catch(() => {
      drivesList.value = [];
    }),
    loadUserFolders().catch(() => {
      userFolders.value = null;
    }),
    loadShellPlaces().catch(() => {
      shellPlaces.value = null;
    }),
  ]);
}

/** Ordered common Windows user dirs that currently exist. */
export function userFolderItems(folders: UserFolders | null): UserFolderItem[] {
  if (!folders) return [];
  const order: Array<[UserFolderId, string | null | undefined]> = [
    ["home", folders.home],
    ["desktop", folders.desktop],
    ["documents", folders.documents],
    ["downloads", folders.downloads],
    ["pictures", folders.pictures],
    ["music", folders.music],
    ["videos", folders.videos],
  ];
  const out: UserFolderItem[] = [];
  for (const [id, path] of order) {
    const trimmed = (path ?? "").trim();
    if (trimmed) out.push({ id, path: trimmed });
  }
  return out;
}

export async function resolveHomePath(): Promise<string> {
  try {
    const { hydrateSettings } = await import("../settingsHydrate.ts");
    const doc = await hydrateSettings();
    const configured = String(doc.values?.["core.defaultLocation"] ?? "").trim();
    if (configured) return configured;
  } catch {
    /* fall through */
  }
  try {
    return await invoke<string>("navigator_default_path");
  } catch {
    return "C:\\";
  }
}

/** 查询卷可用/总容量；失败返回 null（引导页用量条静默跳过）。 */
export async function fetchDiskSpace(path: string): Promise<DiskSpaceInfo | null> {
  try {
    return await invoke<DiskSpaceInfo>("navigator_disk_space", { path });
  } catch {
    return null;
  }
}

/** 并行拉取多个驱动器容量；保持路径→容量映射，不阻塞引导页首屏。 */
export async function fetchDriveSpaces(
  drives: readonly DriveInfo[],
): Promise<Record<string, DiskSpaceInfo>> {
  const entries = await Promise.all(
    drives.map(async (drive) => {
      const info = await fetchDiskSpace(drive.path);
      return info ? ([drive.path, info] as const) : null;
    }),
  );
  const out: Record<string, DiskSpaceInfo> = {};
  for (const entry of entries) {
    if (entry) out[entry[0]] = entry[1];
  }
  return out;
}
