<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import FluentIcon from "../icons/FluentIcon.vue";
import type { FluentGlyphId } from "../icons/glyphs";
import { favoritesDoc, loadFavorites } from "../../state/favorites";
import { quickAccessList, loadVisitStats, deleteVisit, clearVisits } from "../../state/visitStats";
import {
  drivesList,
  fetchDriveSpaces,
  loadNavigatorPlaces,
  loadNetworkShares,
  networkShares,
  shellPlaces,
  userFolderItems,
  userFolders,
  type DiskSpaceInfo,
  type DriveInfo,
  type DriveKind,
  type NetworkPlace,
  type UserFolderId,
} from "../../state/guide";
import { formatBytes } from "../../state/formatBytes";
import {
  canEjectDrive,
  ejectVolumeWithConfirm,
  ejectingVolumePath,
  fetchVolumeInfo,
  type VolumeInfo,
} from "../../state/volumeLifecycle";
import { scheduleAfterPaint } from "../../state/scheduleIdle";
import { RECYCLE_PATH } from "../../state/recycle";
import {
  listProviderBackends,
  PROVIDER_ROOT,
  type ProviderBackendInfo,
} from "../../state/provider";
import { isExplanationHidden } from "../../i18n/hiddenExplanations";

const props = defineProps<{
  /** Navigate the current tab to this OS path. */
  openPath: (path: string) => void | Promise<void>;
}>();

const { t } = useI18n();

const folderRows = computed(() => userFolderItems(userFolders.value));
const providerBackends = ref<ProviderBackendInfo[]>([]);
const driveSpace = ref<Record<string, DiskSpaceInfo>>({});
/** ADR 0045: volume-level info (filesystem / recycle-bin support) per ejectable drive. */
const volumeInfo = ref<Record<string, VolumeInfo>>({});

const ejectableDrives = computed(() =>
  drivesList.value.filter((drive) => canEjectDrive(drive.kind)),
);

/**
 * ADR 0026: connected shares (`shellPlaces.network`, paints immediately) merged
 * with lazily discovered LAN shares, de-duplicated by path.
 */
const networkRows = computed<NetworkPlace[]>(() => {
  const seen = new Set<string>();
  const rows: NetworkPlace[] = [];
  for (const place of [...(shellPlaces.value?.network ?? []), ...networkShares.value]) {
    const key = place.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(place);
  }
  return rows;
});

type GuideTone =
  | "home"
  | "desktop"
  | "documents"
  | "downloads"
  | "pictures"
  | "music"
  | "videos"
  | "recent"
  | "favorites"
  | "drive-fixed"
  | "drive-removable"
  | "drive-remote"
  | "drive-cdrom"
  | "drive-ramdisk"
  | "drive-unknown"
  | "recycle"
  | "providers"
  | "onedrive"
  | "libraries"
  | "network";

const FOLDER_TONE: Record<UserFolderId, GuideTone> = {
  home: "home",
  desktop: "desktop",
  documents: "documents",
  downloads: "downloads",
  pictures: "pictures",
  music: "music",
  videos: "videos",
};

const FOLDER_ICON: Record<UserFolderId, FluentGlyphId> = {
  home: "home",
  desktop: "desktop",
  documents: "document",
  downloads: "download",
  pictures: "picture",
  music: "musicNote",
  videos: "video",
};

function folderLabel(id: UserFolderId): string {
  return t(`guide.folders.${id}`);
}

function favoriteLabel(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

function normalizeDriveKind(kind: DriveInfo["kind"]): DriveKind {
  return kind ?? "unknown";
}

function driveTone(kind: DriveInfo["kind"]): GuideTone {
  switch (normalizeDriveKind(kind)) {
    case "removable":
      return "drive-removable";
    case "remote":
      return "drive-remote";
    case "cdrom":
      return "drive-cdrom";
    case "ramdisk":
      return "drive-ramdisk";
    case "fixed":
      return "drive-fixed";
    default:
      return "drive-unknown";
  }
}

function driveIcon(kind: DriveInfo["kind"]): FluentGlyphId {
  switch (normalizeDriveKind(kind)) {
    case "removable":
      return "usbDrive";
    case "remote":
      return "globe";
    case "cdrom":
      return "opticalDrive";
    case "ramdisk":
      return "flash";
    case "fixed":
    default:
      return "hardDrive";
  }
}

function driveLabel(drive: DriveInfo): string {
  const letter = drive.letter;
  const label = (drive.label || "").trim();
  if (label && label.toLowerCase() !== letter.toLowerCase()) {
    return t("guide.driveNamed", { letter, label });
  }
  switch (normalizeDriveKind(drive.kind)) {
    case "removable":
      return t("guide.driveRemovable", { letter });
    case "remote":
      return t("guide.driveRemote", { letter });
    case "cdrom":
      return t("guide.driveCdrom", { letter });
    case "ramdisk":
      return t("guide.driveRamdisk", { letter });
    default:
      return t("guide.drive", { letter });
  }
}

function providerDetail(backend: ProviderBackendInfo): string {
  return backend.detail || backend.description || `awam://${backend.id}`;
}

function capacityText(info: DiskSpaceInfo | undefined): string {
  if (!info || !info.totalBytes) return "";
  return t("guide.driveCapacity", {
    free: formatBytes(info.freeBytes),
    total: formatBytes(info.totalBytes),
  });
}

function usedRatio(info: DiskSpaceInfo | undefined): number {
  if (!info || !info.totalBytes) return 0;
  const used = Math.max(0, info.totalBytes - info.freeBytes);
  return Math.min(1, used / info.totalBytes);
}

function usedPercent(info: DiskSpaceInfo | undefined): number {
  return Math.round(usedRatio(info) * 100);
}

function capacityCritical(info: DiskSpaceInfo | undefined): boolean {
  return usedRatio(info) >= 0.9;
}

function refreshDriveSpaces() {
  const drives = drivesList.value;
  if (!drives.length) {
    driveSpace.value = {};
    return;
  }
  // FIL-25：容量查询延后到首帧后，避免引导页路径栏/切换卡顿。
  scheduleAfterPaint(() => {
    void fetchDriveSpaces(drives).then((map) => {
      driveSpace.value = map;
    });
  });
}

/** ADR 0045: fetch filesystem / recycle-bin info for ejectable volumes only. */
function refreshVolumeInfo() {
  const drives = ejectableDrives.value;
  if (!drives.length) {
    volumeInfo.value = {};
    return;
  }
  void Promise.all(
    drives.map(async (drive) => {
      const info = await fetchVolumeInfo(drive.path);
      return info ? ([drive.path, info] as const) : null;
    }),
  ).then((entries) => {
    const out: Record<string, VolumeInfo> = {};
    for (const entry of entries) {
      if (entry) out[entry[0]] = entry[1];
    }
    volumeInfo.value = out;
  });
}

function volumeMeta(drive: DriveInfo): string {
  const info = volumeInfo.value[drive.path];
  if (!info) return "";
  const parts: string[] = [];
  const fs = info.fileSystem.trim();
  if (fs) parts.push(fs);
  parts.push(
    info.supportsRecycleBin
      ? t("guide.volumeRecycleSupported")
      : t("guide.volumeRecycleUnsupported"),
  );
  return parts.join(" · ");
}

async function onEjectDrive(drive: DriveInfo) {
  await ejectVolumeWithConfirm({ path: drive.path, name: driveLabel(drive) });
}

onMounted(() => {
  void loadNavigatorPlaces().then(() => {
    refreshDriveSpaces();
  });
  void loadFavorites().catch(() => undefined);
  void loadVisitStats().catch(() => undefined);
  void listProviderBackends()
    .then((list) => {
      providerBackends.value = list;
    })
    .catch(() => {
      providerBackends.value = [];
    });
  // ADR 0026: LAN discovery can be slow — start it after first paint so the
  // connected-share cards above never wait on `net view` / `mount`.
  scheduleAfterPaint(() => {
    void loadNetworkShares().catch(() => undefined);
  });
});

watch(drivesList, () => {
  refreshDriveSpaces();
});

watch(
  ejectableDrives,
  () => {
    refreshVolumeInfo();
  },
  { immediate: true },
);

/** 与 Navigator 列表一致：双击进入目录；键盘 Enter 同等打开。 */
function onOpen(path: string) {
  void props.openPath(path);
}

/** Hover close glyph on a Recent card: forget just this path. */
function onRemoveRecent(path: string) {
  void deleteVisit(path);
}

/** "Clear recent visits": drop the whole history. */
function onClearRecent() {
  void clearVisits();
}
</script>

<template>
  <div class="navigator-guide" role="region" :aria-label="t('guide.title')">
    <header class="guide-header">
      <h1 class="guide-title">{{ t("guide.title") }}</h1>
      <p class="guide-subtitle" v-if="!isExplanationHidden('guide.subtitle')">
        {{ t("guide.subtitle") }}
      </p>
    </header>

    <section class="guide-section" :aria-label="t('guide.sections.folders')">
      <h2 class="guide-section-title">{{ t("guide.sections.folders") }}</h2>
      <div class="guide-grid">
        <button
          v-for="item in folderRows"
          :key="item.id"
          type="button"
          class="guide-card fluent-surface"
          :class="`guide-card--${FOLDER_TONE[item.id]}`"
          :title="item.path"
          @dblclick="onOpen(item.path)"
          @keydown.enter.prevent="onOpen(item.path)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon :name="FOLDER_ICON[item.id]" size="md" />
          </span>
          <span class="guide-card-label">{{ folderLabel(item.id) }}</span>
          <span class="guide-card-path">{{ item.path }}</span>
        </button>
      </div>
      <p v-if="!folderRows.length" class="guide-empty">{{ t("guide.emptyFolders") }}</p>
    </section>

    <section class="guide-section" :aria-label="t('guide.sections.recent')">
      <div class="guide-section-head">
        <h2 class="guide-section-title">{{ t("guide.sections.recent") }}</h2>
        <button
          v-if="quickAccessList.length"
          type="button"
          class="guide-clear"
          @click="onClearRecent"
        >
          {{ t("quickAccess.clearAll") }}
        </button>
      </div>
      <div class="guide-grid">
        <div v-for="item in quickAccessList" :key="item.path" class="guide-cell">
          <button
            type="button"
            class="guide-card fluent-surface guide-card--recent"
            :title="item.path"
            @dblclick="onOpen(item.path)"
            @keydown.enter.prevent="onOpen(item.path)"
          >
            <span class="guide-card-icon" aria-hidden="true">
              <FluentIcon name="folderOpen" size="md" />
            </span>
            <span class="guide-card-label">{{ favoriteLabel(item.path) }}</span>
            <span class="guide-card-path">{{ item.path }}</span>
          </button>
          <button
            type="button"
            class="guide-card-remove"
            :title="t('quickAccess.remove')"
            :aria-label="t('quickAccess.remove')"
            @click.stop="onRemoveRecent(item.path)"
          >
            <FluentIcon name="close" size="sm" />
          </button>
        </div>
      </div>
      <p v-if="!quickAccessList.length" class="guide-empty">{{ t("quickAccess.empty") }}</p>
    </section>

    <section class="guide-section" :aria-label="t('guide.sections.favorites')">
      <h2 class="guide-section-title">{{ t("guide.sections.favorites") }}</h2>
      <div class="guide-grid">
        <button
          v-for="fav in favoritesDoc.favorites"
          :key="fav.path"
          type="button"
          class="guide-card fluent-surface guide-card--favorites"
          :title="fav.path"
          @dblclick="onOpen(fav.path)"
          @keydown.enter.prevent="onOpen(fav.path)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="star" size="md" />
          </span>
          <span class="guide-card-label">{{ favoriteLabel(fav.path) }}</span>
          <span class="guide-card-path">{{ fav.path }}</span>
        </button>
      </div>
      <p v-if="!favoritesDoc.favorites.length" class="guide-empty">
        {{ t("favorites.empty") }}
      </p>
    </section>

    <section class="guide-section" :aria-label="t('guide.sections.drives')">
      <h2 class="guide-section-title">{{ t("guide.sections.drives") }}</h2>
      <div class="guide-grid guide-grid--drives">
        <div v-for="drive in drivesList" :key="drive.path" class="guide-cell">
          <button
            type="button"
            class="guide-card fluent-surface guide-card--drive"
            :class="`guide-card--${driveTone(drive.kind)}`"
            :title="drive.path"
            @dblclick="onOpen(drive.path)"
            @keydown.enter.prevent="onOpen(drive.path)"
          >
            <span class="guide-card-icon" aria-hidden="true">
              <FluentIcon :name="driveIcon(drive.kind)" size="md" />
            </span>
            <span class="guide-card-label">{{ driveLabel(drive) }}</span>
            <span
              v-if="driveSpace[drive.path]"
              class="guide-capacity"
              :class="{ 'guide-capacity--critical': capacityCritical(driveSpace[drive.path]) }"
            >
              <span
                class="guide-capacity-track"
                role="progressbar"
                :aria-valuemin="0"
                :aria-valuemax="100"
                :aria-valuenow="usedPercent(driveSpace[drive.path])"
                :aria-label="capacityText(driveSpace[drive.path])"
              >
                <span
                  class="guide-capacity-fill"
                  :style="{ width: `${usedPercent(driveSpace[drive.path])}%` }"
                />
              </span>
              <span class="guide-capacity-text">{{ capacityText(driveSpace[drive.path]) }}</span>
            </span>
            <span v-else class="guide-card-path">{{ drive.path }}</span>
            <span v-if="volumeMeta(drive)" class="guide-card-meta">{{ volumeMeta(drive) }}</span>
          </button>
          <button
            v-if="canEjectDrive(drive.kind)"
            type="button"
            class="guide-card-eject"
            :disabled="ejectingVolumePath === drive.path"
            :title="t('guide.eject.action')"
            :aria-label="t('guide.eject.actionLabel', { name: driveLabel(drive) })"
            @click.stop="onEjectDrive(drive)"
          >
            <FluentIcon name="eject" size="sm" />
          </button>
        </div>
      </div>
      <p v-if="!drivesList.length" class="guide-empty">{{ t("guide.emptyDrives") }}</p>
    </section>

    <section class="guide-section" :aria-label="t('shellPlaces.network')">
      <h2 class="guide-section-title">{{ t("shellPlaces.network") }}</h2>
      <div class="guide-grid">
        <button
          v-for="item in networkRows"
          :key="item.path"
          type="button"
          class="guide-card fluent-surface guide-card--network"
          :title="item.path"
          @dblclick="onOpen(item.path)"
          @keydown.enter.prevent="onOpen(item.path)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="globe" size="md" />
          </span>
          <span class="guide-card-label">{{ item.name }}</span>
          <span class="guide-card-path">{{ item.path }}</span>
        </button>
      </div>
      <p v-if="!networkRows.length" class="guide-empty">
        {{ t("shellPlaces.networkEmpty") }}
      </p>
    </section>

    <section class="guide-section" :aria-label="t('recycleBin.section')">
      <h2 class="guide-section-title">{{ t("recycleBin.section") }}</h2>
      <div class="guide-grid">
        <button
          type="button"
          class="guide-card fluent-surface guide-card--recycle"
          :title="t('recycleBin.subtitle')"
          @dblclick="onOpen(RECYCLE_PATH)"
          @keydown.enter.prevent="onOpen(RECYCLE_PATH)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="recycle" size="md" />
          </span>
          <span class="guide-card-label">{{ t("recycleBin.tabName") }}</span>
          <span class="guide-card-path">{{ t("recycleBin.subtitle") }}</span>
        </button>
      </div>
    </section>

    <section class="guide-section" :aria-label="t('guide.sections.providers')">
      <h2 class="guide-section-title">{{ t("guide.sections.providers") }}</h2>
      <div class="guide-grid">
        <button
          type="button"
          class="guide-card fluent-surface guide-card--providers"
          :title="PROVIDER_ROOT"
          @dblclick="onOpen(PROVIDER_ROOT)"
          @keydown.enter.prevent="onOpen(PROVIDER_ROOT)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="cloud" size="md" />
          </span>
          <span class="guide-card-label">{{ t("guide.providersRoot") }}</span>
          <span class="guide-card-path">{{ PROVIDER_ROOT }}</span>
        </button>
        <button
          v-for="backend in providerBackends"
          :key="backend.id"
          type="button"
          class="guide-card fluent-surface guide-card--providers"
          :title="`awam://${backend.id}`"
          @dblclick="onOpen(`awam://${backend.id}`)"
          @keydown.enter.prevent="onOpen(`awam://${backend.id}`)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="cloud" size="md" />
          </span>
          <span class="guide-card-label">{{ backend.name || backend.id }}</span>
          <span class="guide-card-path">{{ providerDetail(backend) }}</span>
        </button>
      </div>
      <p v-if="!providerBackends.length" class="guide-empty">
        {{ t("guide.emptyProviders") }}
      </p>
    </section>

    <section
      v-if="shellPlaces?.onedrive"
      class="guide-section"
      :aria-label="t('shellPlaces.onedrive')"
    >
      <h2 class="guide-section-title">{{ t("shellPlaces.onedrive") }}</h2>
      <div class="guide-grid">
        <button
          type="button"
          class="guide-card fluent-surface guide-card--onedrive"
          :title="shellPlaces.onedrive"
          @dblclick="onOpen(shellPlaces.onedrive)"
          @keydown.enter.prevent="onOpen(shellPlaces.onedrive)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="cloud" size="md" />
          </span>
          <span class="guide-card-label">{{ t("shellPlaces.onedrive") }}</span>
          <span class="guide-card-path">{{ shellPlaces.onedrive }}</span>
        </button>
      </div>
    </section>

    <section
      v-if="shellPlaces?.libraries?.length"
      class="guide-section"
      :aria-label="t('shellPlaces.libraries')"
    >
      <h2 class="guide-section-title">{{ t("shellPlaces.libraries") }}</h2>
      <div class="guide-grid">
        <button
          v-for="lib in shellPlaces.libraries"
          :key="lib.id"
          type="button"
          class="guide-card fluent-surface guide-card--libraries"
          :title="lib.path"
          @dblclick="onOpen(lib.path)"
          @keydown.enter.prevent="onOpen(lib.path)"
        >
          <span class="guide-card-icon" aria-hidden="true">
            <FluentIcon name="library" size="md" />
          </span>
          <span class="guide-card-label">{{ t(`guide.folders.${lib.id}`) }}</span>
          <span class="guide-card-path">{{ lib.path }}</span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.navigator-guide {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--fluent-space-lg) var(--fluent-space-xl);
  background:
    radial-gradient(
      ellipse 70% 45% at 8% 0%,
      color-mix(in srgb, var(--fluent-color-stroke-focus) 14%, transparent),
      transparent 60%
    ),
    transparent;
}

.guide-header {
  margin-bottom: var(--fluent-space-lg);
}

.guide-title {
  margin: 0;
  font-size: 1.35rem;
  font-weight: 600;
  color: var(--fluent-color-text-primary);
}

.guide-subtitle {
  margin: var(--fluent-space-xs) 0 0;
  color: var(--fluent-color-text-secondary);
  font-size: 0.875rem;
}

.guide-section {
  margin-bottom: var(--fluent-space-xl);
}

.guide-section-title {
  margin: 0 0 var(--fluent-space-sm);
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--fluent-color-text-secondary);
}

/* Recent section: title row gets a "clear" affordance; each card hosts a
   hover close glyph in its top-right corner to forget just that path. */
.guide-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  margin-bottom: var(--fluent-space-sm);
}

.guide-section-head .guide-section-title {
  margin: 0;
}

.guide-clear {
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font: inherit;
  font-size: 0.75rem;
  padding: 2px 4px;
  border-radius: var(--fluent-radius-sm);
  cursor: pointer;
}

.guide-clear:hover {
  color: var(--fluent-color-text-primary);
  background: var(--fluent-color-fill-subtle-secondary);
}

.guide-cell {
  position: relative;
  display: flex;
}

/* The wrapper is the grid item; make the card fill it so Recent cards keep the
   same width/height as the other guide sections (path length must not shrink them). */
.guide-cell > .guide-card {
  flex: 1;
  min-width: 0;
}

.guide-card-remove {
  position: absolute;
  top: 0.4rem;
  right: 0.4rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.4rem;
  height: 1.4rem;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-layer, var(--fluent-color-fill-subtle));
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
}

.guide-cell:hover .guide-card-remove,
.guide-cell:focus-within .guide-card-remove {
  opacity: 1;
  pointer-events: auto;
}

.guide-card-remove:hover {
  color: var(--fluent-color-status-danger);
  background: var(--fluent-color-fill-control-hover);
}

/* ADR 0045: removable volume safe-eject action on the drive card. */
.guide-card-eject {
  position: absolute;
  top: 0.4rem;
  right: 0.4rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-layer, var(--fluent-color-fill-subtle));
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
}

.guide-card-eject:hover,
.guide-card-eject:focus-visible {
  color: var(--fluent-color-text-primary);
  background: var(--fluent-color-fill-control-hover);
  outline: none;
}

.guide-card-eject:disabled {
  opacity: 0.45;
  cursor: default;
}

.guide-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: var(--fluent-space-sm);
}

.guide-grid--drives {
  grid-template-columns: repeat(auto-fill, minmax(14.5rem, 1fr));
}

.guide-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-xs);
  min-height: 4.5rem;
  padding: var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  --guide-tone: var(--fluent-color-fill-accent);
  --guide-tone-wash: var(--fluent-color-icon-wash);
}

.guide-card:hover,
.guide-card:focus-visible {
  background: var(--fluent-color-fill-selected);
  outline: none;
}

.guide-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: var(--fluent-radius-sm);
  background: var(--guide-tone-wash);
  color: var(--guide-tone);
}

.guide-card-label {
  font-weight: 600;
  color: var(--fluent-color-text-primary);
}

.guide-card-path {
  font-size: 0.75rem;
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
  -webkit-user-select: text;
  user-select: text;
}

.guide-capacity {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  width: 100%;
  margin-top: 2px;
  --guide-capacity-fill: var(--fluent-color-fill-accent);
}

.guide-capacity--critical {
  --guide-capacity-fill: var(--fluent-color-status-danger);
}

.guide-capacity-track {
  display: block;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fluent-color-stroke-divider) 80%, transparent);
  overflow: hidden;
}

.guide-capacity-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--guide-capacity-fill);
  transition: width 160ms ease;
}

.guide-capacity-text {
  font-size: 0.75rem;
  color: var(--fluent-color-text-secondary);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

/* ADR 0045: filesystem + recycle-bin hint under the capacity line. */
.guide-card-meta {
  font-size: 0.75rem;
  color: var(--fluent-color-text-secondary);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.guide-empty {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: 0.875rem;
  -webkit-user-select: text;
  user-select: text;
}

.guide-card--home {
  --guide-tone: var(--fluent-guide-tone-home);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-home) 14%, transparent);
}
.guide-card--desktop {
  --guide-tone: var(--fluent-guide-tone-desktop);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-desktop) 14%, transparent);
}
.guide-card--documents {
  --guide-tone: var(--fluent-guide-tone-documents);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-documents) 14%, transparent);
}
.guide-card--downloads {
  --guide-tone: var(--fluent-guide-tone-downloads);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-downloads) 14%, transparent);
}
.guide-card--pictures {
  --guide-tone: var(--fluent-guide-tone-pictures);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-pictures) 14%, transparent);
}
.guide-card--music {
  --guide-tone: var(--fluent-guide-tone-music);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-music) 14%, transparent);
}
.guide-card--videos {
  --guide-tone: var(--fluent-guide-tone-videos);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-videos) 14%, transparent);
}
.guide-card--recent {
  --guide-tone: var(--fluent-guide-tone-recent);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-recent) 14%, transparent);
}
.guide-card--favorites {
  --guide-tone: var(--fluent-guide-tone-favorites);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-favorites) 14%, transparent);
}
.guide-card--drive-fixed {
  --guide-tone: var(--fluent-guide-tone-drive-fixed);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-fixed) 14%, transparent);
}
.guide-card--drive-removable {
  --guide-tone: var(--fluent-guide-tone-drive-removable);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-removable) 14%, transparent);
}
.guide-card--drive-remote {
  --guide-tone: var(--fluent-guide-tone-drive-remote);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-remote) 14%, transparent);
}
.guide-card--drive-cdrom {
  --guide-tone: var(--fluent-guide-tone-drive-cdrom);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-cdrom) 14%, transparent);
}
.guide-card--drive-ramdisk {
  --guide-tone: var(--fluent-guide-tone-drive-ramdisk);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-ramdisk) 14%, transparent);
}
.guide-card--drive-unknown {
  --guide-tone: var(--fluent-guide-tone-drive-unknown);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-drive-unknown) 14%, transparent);
}
.guide-card--recycle {
  --guide-tone: var(--fluent-guide-tone-recycle);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-recycle) 12%, transparent);
}
.guide-card--providers {
  --guide-tone: var(--fluent-guide-tone-providers);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-providers) 14%, transparent);
}
.guide-card--onedrive {
  --guide-tone: var(--fluent-guide-tone-onedrive);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-onedrive) 14%, transparent);
}
.guide-card--libraries {
  --guide-tone: var(--fluent-guide-tone-libraries);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-libraries) 14%, transparent);
}
.guide-card--network {
  --guide-tone: var(--fluent-guide-tone-network);
  --guide-tone-wash: color-mix(in srgb, var(--fluent-guide-tone-network) 14%, transparent);
}

@media (max-width: 640px) {
  .navigator-guide {
    padding: var(--fluent-space-md);
  }

  .guide-grid,
  .guide-grid--drives {
    grid-template-columns: 1fr;
  }

  .guide-capacity-text {
    white-space: normal;
  }
}
</style>
