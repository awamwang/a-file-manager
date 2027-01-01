<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import FluentIcon from "../icons/FluentIcon.vue";
import CopyableFieldValue from "../common/CopyableFieldValue.vue";
import { toastSuccess } from "../../state/toast";
import { openConfirmDialog } from "../../state/confirmDialog";
import { newNavigatorTab, type NavigatorEntry } from "../../state/navigatorBrowse.ts";
import {
  isVirtualEntryPath,
  virtualEntryInfo,
  type VirtualEntryInfo,
} from "../../state/virtualEntryInfo.ts";
import type { PreviewLinkInfo } from "./PreviewPane.vue";
import {
  navigatorViewMode,
  navigatorGroupBy,
  navigatorGroupDirection,
  navigatorIconSize,
  effectiveIconSize,
  NAVIGATOR_VIEW_MODES,
  NAVIGATOR_GROUP_FIELDS,
  viewModeLabelKey,
  groupFieldLabelKey,
  defaultDirectionForGroupField,
} from "../../state/navigatorViewMode.ts";
import {
  DETAILS_COLUMN_ORDER,
  visibleDetailsColumns,
  detailsColumnWidthOverrides,
  type DetailsColumnId,
} from "../../state/navigatorColumns.ts";
import {
  sortColumn,
  sortDirection,
  NAVIGATOR_SORT_COLUMNS,
  sortColumnLabelKey,
} from "../../state/navigatorSort.ts";
import {
  FOLDER_ICON_SIZE_CHOICES,
  folderIconSizeFromIndex,
  folderIconSizeIndex,
  nearestFolderIconSize,
} from "../../state/folderIconSize.ts";
import {
  saveCurrentFolderViewNow,
  saveFolderView,
  clearFolderView,
  clearFolderViewForPath,
  loadFolderViewMemory,
  countFolderViewMemory,
} from "../../state/folderViewMemory.ts";
import {
  folderViewReset,
  globalViewFromValues,
} from "../../state/folderViewCore.ts";
import {
  clearTypeFilter,
  collectTypeFacets,
  toggleTypeFilterCategory,
  typeCategoryLabelKey,
  typeCategoryOverridesVersion,
  typeFilterActive,
  typeFilterCategories,
  typeFilterFacetEntries,
} from "../../state/navigatorTypeFilter.ts";
import { getCachedSettingsValues } from "../../state/settingsHydrate.ts";
import { applyShowHiddenLive, showHiddenItems } from "../../state/showHidden";
import type { PropertiesSection } from "../../state/propertiesRequest.ts";
import {
  propertiesPaneWidth,
  loadPropertiesPaneWidth,
  applyPropertiesPaneWidth,
  setPropertiesPaneWidth,
  SIDE_PANE_MIN_WIDTH,
  SIDE_PANE_MAX_WIDTH,
} from "../../state/sidePaneWidth.ts";

export type EntryStat = {
  name: string;
  path: string;
  kind: string;
  size: number;
  modifiedMs: number | null;
  createdMs: number | null;
  readonly: boolean;
  hidden: boolean;
  totalSize?: number | null;
  fileCount?: number | null;
  dirCount?: number | null;
  totalSizeTruncated?: boolean;
  /** Link metadata (target / 原目录) for shortcuts and reparse points. */
  link?: PreviewLinkInfo | null;
};

const props = defineProps<{
  path: string | null;
  open: boolean;
  /** Listing row for the path; supplies metadata for virtual/remote items. */
  entry?: NavigatorEntry | null;
  /** Section to reveal on open ("view" scrolls to the per-folder view config). */
  section?: PropertiesSection;
  /** Bumped per external request so the same path can be revealed again. */
  revealSeq?: number;
}>();

const emit = defineEmits<{ close: []; attributesChanged: [] }>();
const { t, locale } = useI18n();

const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const stat = ref<EntryStat | null>(null);
const virtualInfo = ref<VirtualEntryInfo | null>(null);
const draftReadonly = ref(false);
const draftHidden = ref(false);

const kindLabel = computed(() => {
  if (!stat.value) return "";
  return stat.value.kind === "dir" ? t("properties.kindFolder") : t("properties.kindFile");
});

// Link section (shortcuts / junctions / symlinks): 目标 / 原目录 rows.
const link = computed(() => stat.value?.link ?? null);

const linkKindText = computed(() => {
  const l = link.value;
  if (!l) return "";
  return l.kind === "symlink" ? t("preview.linkKindSymlink") : t("preview.linkKindShortcut");
});

const linkTarget = computed(() => link.value?.target ?? null);

const linkTargetDir = computed(() => link.value?.targetDir ?? null);

const linkTargetMissing = computed(() => {
  const l = link.value;
  return Boolean(l?.target && !l.targetExists);
});

const canOpenLinkTarget = computed(() => {
  const l = link.value;
  return Boolean(l?.target && l.targetExists && l.targetKind === "dir");
});

const canOpenLinkTargetDir = computed(() => {
  const l = link.value;
  return Boolean(l?.targetDir && l.targetDirExists);
});

async function openLinkTargetInNewTab() {
  const l = link.value;
  if (l?.target && l.targetExists && l.targetKind === "dir") {
    await newNavigatorTab(l.target);
  }
}

async function openLinkTargetDirInNewTab() {
  const l = link.value;
  if (l?.targetDir && l.targetDirExists) {
    await newNavigatorTab(l.targetDir);
  }
}

const rows = computed(() => {
  const s = stat.value;
  if (!s) return [] as Array<{
    key: string;
    label: string;
    value: string;
    mono?: boolean;
    copyable?: boolean;
  }>;
  const list: Array<{
    key: string;
    label: string;
    value: string;
    mono?: boolean;
    copyable?: boolean;
  }> = [
    { key: "name", label: t("properties.name"), value: s.name },
    { key: "kind", label: t("properties.kind"), value: kindLabel.value },
    { key: "path", label: t("properties.path"), value: s.path, mono: true },
  ];
  if (s.kind === "dir") {
    if (s.totalSize != null) {
      const sizeText = formatBytes(s.totalSize);
      list.push({
        key: "totalSize",
        label: t("properties.totalSize"),
        value: s.totalSizeTruncated
          ? `${sizeText} ${t("properties.truncatedHint")}`
          : sizeText,
      });
    }
    if (s.fileCount != null) {
      list.push({
        key: "fileCount",
        label: t("properties.fileCount"),
        value: String(s.fileCount),
      });
    }
    if (s.dirCount != null) {
      list.push({
        key: "dirCount",
        label: t("properties.dirCount"),
        value: String(s.dirCount),
      });
    }
  } else {
    list.push({ key: "size", label: t("properties.size"), value: formatBytes(s.size) });
  }
  list.push(
    { key: "modified", label: t("properties.modified"), value: formatTime(s.modifiedMs) },
    { key: "created", label: t("properties.created"), value: formatTime(s.createdMs) },
  );
  return list;
});

// Virtual/provider items have no `navigator_stat` result; show the metadata
// derived from the listing instead (same rows as the preview info card).
const displayRows = computed(() =>
  virtualInfo.value ? virtualInfo.value.rows : rows.value,
);

const dirty = computed(() => {
  if (!stat.value) return false;
  return (
    draftReadonly.value !== stat.value.readonly || draftHidden.value !== stat.value.hidden
  );
});

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(ms: number | null): string {
  if (ms == null) return t("properties.unknown");
  void locale.value;
  return new Date(ms).toLocaleString();
}

async function load() {
  stat.value = null;
  virtualInfo.value = null;
  if (!props.path) return;
  // SFTP / rclone remotes, bookmarks and other `awam://` items (plus guide /
  // recycle-bin pseudo paths) are not filesystem paths — `navigator_stat`
  // would fail with "Path does not exist". Show the listing metadata instead.
  if (isVirtualEntryPath(props.path)) {
    virtualInfo.value = virtualEntryInfo(props.path, props.entry, {
      t,
      formatTime,
    });
    error.value = null;
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = null;
  try {
    const next = await invoke<EntryStat>("navigator_stat", { path: props.path });
    stat.value = {
      ...next,
      hidden: Boolean(next.hidden),
      readonly: Boolean(next.readonly),
    };
    draftReadonly.value = stat.value.readonly;
    draftHidden.value = stat.value.hidden;
  } catch (err) {
    stat.value = null;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function applyAttributes() {
  if (!props.path || !stat.value || !dirty.value) return;
  saving.value = true;
  error.value = null;
  try {
    const applied = await invoke<{ readonly: boolean; hidden: boolean }>(
      "navigator_set_attributes",
      {
        path: props.path,
        readonly: draftReadonly.value,
        hidden: draftHidden.value,
      },
    );
    stat.value = {
      ...stat.value,
      readonly: applied.readonly,
      hidden: applied.hidden,
    };
    draftReadonly.value = applied.readonly;
    draftHidden.value = applied.hidden;
    toastSuccess(t("properties.attributesSaved"));
    emit("attributesChanged");
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}

// ADR 0033 — per-folder view memory: the panel edits the SAME live refs the nav
// toolbar dropdowns bind (navigatorViewMode / sortColumn / sortDirection), so the
// two are same-source linked. Save writes those to this folder's memory entry only.
const savingView = ref(false);
const resizing = ref(false);
let resizeStartX = 0;
let resizeStartWidth = 0;

// Unique ids so the visible captions can be real <label for> pairs (each select
// then gets a distinct accessible name instead of a shared "Direction" label).
const uid = useId();
const sortFieldId = `${uid}-sort-field`;
const groupFieldId = `${uid}-group-field`;
const iconSizeId = `${uid}-icon-size`;
const showHiddenId = `${uid}-show-hidden`;

const iconSizeAuto = computed(() => navigatorIconSize.value == null);

/** Pixel size shown beside the slider: the override, or the view mode's own size. */
const displayedIconSize = computed(() => navigatorIconSize.value ?? effectiveIconSize.value);

const iconSizeIndex = computed(() => folderIconSizeIndex(displayedIconSize.value));

function onIconSizeAutoChange(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  navigatorIconSize.value = checked ? null : nearestFolderIconSize(effectiveIconSize.value);
}

function onIconSizeSlider(event: Event): void {
  const index = Number((event.target as HTMLInputElement).value);
  navigatorIconSize.value = folderIconSizeFromIndex(Number.isFinite(index) ? index : 0);
}

/** Visible Details columns; "name" is always on (the file itself must show). */
function columnChecked(id: DetailsColumnId): boolean {
  return !visibleDetailsColumns.value || visibleDetailsColumns.value.includes(id);
}

function toggleColumn(id: DetailsColumnId): void {
  const current = visibleDetailsColumns.value ?? [...DETAILS_COLUMN_ORDER];
  const next = current.includes(id)
    ? current.filter((item) => item !== id)
    : DETAILS_COLUMN_ORDER.filter((item) => item === id || current.includes(item));
  // The name column can never be hidden.
  visibleDetailsColumns.value = next.includes("name") ? next : [...DETAILS_COLUMN_ORDER];
}

const columnWidthSummary = computed(() => {
  const widths = detailsColumnWidthOverrides.value;
  if (!widths) return "";
  return DETAILS_COLUMN_ORDER.filter((id) => widths[id] !== undefined)
    .map((id) => `${id}:${widths[id]}`)
    .join(", ");
});

const showViewConfig = computed(
  () => Boolean(stat.value && stat.value.kind === "dir" && !virtualInfo.value),
);

/**
 * Type-filter field of the view section.
 *
 * The panel and the toolbar popover edit the SAME selection refs (same-source
 * linked, like view mode / sort / grouping), and both write it into the folder's
 * saved view. Facets describe the current rows — NavigatorView keeps them in
 * sync, so the panel only reads them.
 */
const filterFacets = computed(() => {
  // The category registry is module-level; this version ref re-collects facets
  // after Settings → File types edits the extension mapping.
  void typeCategoryOverridesVersion.value;
  return collectTypeFacets(typeFilterFacetEntries.value);
});

function typeFilterCategoryChecked(key: string): boolean {
  return typeFilterCategories.value.includes(key);
}

// Changing the group field mirrors the toolbar: the direction resets to that
// field's Explorer default (name/type asc, size/modified desc). Bound to the SAME
// live refs the nav dropdown uses, so panel ⇄ toolbar stay in sync; nothing is
// persisted until Save.
function setGroupField(field: typeof navigatorGroupBy.value): void {
  navigatorGroupBy.value = field;
  navigatorGroupDirection.value = defaultDirectionForGroupField(field);
}

function onGroupFieldChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if ((NAVIGATOR_GROUP_FIELDS as readonly string[]).includes(value)) {
    setGroupField(value as typeof navigatorGroupBy.value);
  }
}

/**
 * Show-hidden toggle (view settings). Live-only like the other view fields:
 * nothing is written to the global settings here — Save captures the flag into
 * this folder's view memory, Reset returns it to the global default.
 */
function onShowHiddenChange(event: Event): void {
  applyShowHiddenLive((event.target as HTMLInputElement).checked);
}

async function saveView() {
  if (!props.path) return;
  savingView.value = true;
  error.value = null;
  try {
    await saveCurrentFolderViewNow(props.path, t("properties.viewSaved"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingView.value = false;
  }
}

/**
 * Reset this folder's view: view mode and sort fall back to the global
 * defaults, grouping is turned off and the type filter is cleared. Applies to the
 * live refs immediately AND writes the folder's memory entry (the "grouping off"
 * marker plus an explicitly empty filter — mode and sort are omitted so the
 * folder keeps following the global defaults).
 */
async function resetView() {
  if (!props.path) return;
  const values = getCachedSettingsValues() ?? {};
  const { apply, stored } = folderViewReset(globalViewFromValues(values));
  navigatorViewMode.value = apply.viewMode;
  sortColumn.value = apply.sortColumn;
  sortDirection.value = apply.sortDirection;
  navigatorGroupBy.value = apply.groupBy;
  navigatorGroupDirection.value = apply.groupDirection;
  // Hidden-item visibility falls back to the global default too (live only;
  // the stored entry omits it so the folder keeps following the global value).
  applyShowHiddenLive(apply.showHidden);
  // Icon size + column layout fall back to the view mode / the default columns.
  navigatorIconSize.value = null;
  visibleDetailsColumns.value = null;
  detailsColumnWidthOverrides.value = null;
  clearTypeFilter();
  savingView.value = true;
  error.value = null;
  try {
    await saveFolderView(props.path, stored);
    toastSuccess(t("properties.viewResetDone"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingView.value = false;
  }
}

/**
 * Memory affordances for the view section: whether THIS folder has a saved entry
 * (so "forget this folder" is offered only when it does something) and how many
 * folders the store holds in total (so "clear all" can state its blast radius).
 */
const hasStoredView = ref(false);
const totalMemories = ref(0);
const clearingView = ref(false);

async function refreshMemoryState(): Promise<void> {
  if (!props.path || !showViewConfig.value) {
    hasStoredView.value = false;
    return;
  }
  const [entry, total] = await Promise.all([
    loadFolderViewMemory(props.path),
    countFolderViewMemory(),
  ]);
  hasStoredView.value = entry !== null;
  totalMemories.value = total;
}

/** Forget this folder's saved view; the folder falls back to system / global. */
async function clearStoredView(): Promise<void> {
  if (!props.path) return;
  clearingView.value = true;
  error.value = null;
  try {
    await clearFolderViewForPath(props.path);
    hasStoredView.value = false;
    toastSuccess(t("properties.viewCleared"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    clearingView.value = false;
  }
}

/**
 * Danger action: drop EVERY remembered folder. Confirmed first and the confirm
 * names the count, because unlike "reset" this leaves no entry behind.
 */
async function clearAllStoredViews(): Promise<void> {
  const { confirmed } = await openConfirmDialog({
    title: t("properties.viewClearAllTitle"),
    message: t("properties.viewClearAllMessage", { count: totalMemories.value }),
    note: t("properties.viewClearAllNote"),
    confirmLabel: t("properties.viewClearAllConfirm"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed) return;
  clearingView.value = true;
  error.value = null;
  try {
    await clearFolderView();
    hasStoredView.value = false;
    totalMemories.value = 0;
    toastSuccess(t("properties.viewClearAllDone"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    clearingView.value = false;
  }
}

/** Scroll the view-config section into view and focus it (toolbar request). */
const viewSectionEl = ref<HTMLElement | null>(null);

async function revealViewSection() {
  await nextTick();
  const el = viewSectionEl.value;
  if (!el) return;
  el.scrollIntoView({ block: "nearest" });
  el.focus({ preventScroll: true });
}

function onResizeStart(event: PointerEvent) {
  resizing.value = true;
  resizeStartX = event.clientX;
  resizeStartWidth = propertiesPaneWidth.value;
  const target = event.currentTarget;
  if (target instanceof HTMLElement) target.setPointerCapture(event.pointerId);
  window.addEventListener("pointermove", onResizeMove);
  window.addEventListener("pointerup", onResizeEnd);
  window.addEventListener("pointercancel", onResizeEnd);
}

function onResizeMove(event: PointerEvent) {
  if (!resizing.value) return;
  // Left-edge splitter on a right drawer: drag left widens; right edge stays pinned.
  const delta = resizeStartX - event.clientX;
  applyPropertiesPaneWidth(resizeStartWidth + delta, window.innerWidth);
}

function onResizeEnd() {
  if (!resizing.value) return;
  resizing.value = false;
  window.removeEventListener("pointermove", onResizeMove);
  window.removeEventListener("pointerup", onResizeEnd);
  window.removeEventListener("pointercancel", onResizeEnd);
  setPropertiesPaneWidth(propertiesPaneWidth.value, window.innerWidth);
}

function onSplitterKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 32 : 8;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    setPropertiesPaneWidth(propertiesPaneWidth.value + step, window.innerWidth);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    setPropertiesPaneWidth(propertiesPaneWidth.value - step, window.innerWidth);
  } else if (event.key === "Home") {
    event.preventDefault();
    setPropertiesPaneWidth(SIDE_PANE_MIN_WIDTH, window.innerWidth);
  } else if (event.key === "End") {
    event.preventDefault();
    setPropertiesPaneWidth(SIDE_PANE_MAX_WIDTH, window.innerWidth);
  }
}

watch(
  () =>
    [
      props.open,
      props.path,
      props.entry,
      props.section,
      props.revealSeq,
    ] as const,
  async ([open]) => {
    if (!open) return;
    loadPropertiesPaneWidth();
    await load();
    // Memory affordances depend on the stat (only real folders have a view entry),
    // so they refresh after the stat lands and never delay the reveal.
    void refreshMemoryState();
    // The toolbar request asks for the view-config section specifically; a
    // plain open (Alt+Enter / right click) must not scroll away from the top.
    if (props.section === "view") {
      await revealViewSection();
    }
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="props-backdrop"
      role="presentation"
      @click.self="emit('close')"
    >
      <aside
        class="props-panel fluent-surface"
        role="dialog"
        :aria-label="t('properties.title')"
        :style="{ width: `${propertiesPaneWidth}px` }"
      >
        <div
          class="side-pane-splitter"
          :class="{ 'side-pane-splitter--active': resizing }"
          role="separator"
          aria-orientation="vertical"
          tabindex="0"
          :aria-label="t('properties.resize')"
          @pointerdown="onResizeStart"
          @keydown="onSplitterKey"
        ></div>
        <header class="props-head">
          <h2>{{ t("properties.title") }}</h2>
          <button type="button" class="fluent-control" :aria-label="t('common.dismiss')" @click="emit('close')">
            <FluentIcon name="close" size="sm" />
          </button>
        </header>
        <p v-if="loading" class="fluent-banner">{{ t("common.loading") }}</p>
        <p v-else-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>
        <template v-else-if="stat || virtualInfo">
          <p v-if="virtualInfo?.hint" class="props-hint">{{ virtualInfo.hint }}</p>
          <ul class="props-list">
            <li v-for="row in displayRows" :key="row.key" class="props-row">
              <span class="props-label">{{ row.label }}</span>
              <span class="props-value" :class="{ mono: row.mono }" :title="row.value">
                <CopyableFieldValue
                  v-if="row.copyable"
                  :value="row.value"
                  :label="t('virtualInfo.copyMagnet')"
                />
                <template v-else>{{ row.value }}</template>
              </span>
            </li>
            <template v-if="link">
              <li class="props-row">
                <span class="props-label">{{ t("properties.linkKind") }}</span>
                <span class="props-value">{{ linkKindText }}</span>
              </li>
              <li v-if="linkTarget" class="props-row">
                <span class="props-label">{{ t("preview.linkTargetLabel") }}</span>
                <span class="props-value mono props-link-cell">
                  <button
                    v-if="canOpenLinkTarget"
                    type="button"
                    class="props-link-open"
                    :title="t('contextMenu.openInNewTab')"
                    @click="openLinkTargetInNewTab"
                    >{{ linkTarget }}</button
                  >
                  <template v-else>{{ linkTarget }}</template>
                  <span v-if="linkTargetMissing" class="props-link-badge">{{
                    t("preview.linkTargetMissingBadge")
                  }}</span>
                </span>
              </li>
              <li v-if="linkTargetDir" class="props-row">
                <span class="props-label">{{ t("preview.linkTargetDirLabel") }}</span>
                <span class="props-value mono">
                  <button
                    v-if="canOpenLinkTargetDir"
                    type="button"
                    class="props-link-open"
                    :title="t('contextMenu.openInNewTab')"
                    @click="openLinkTargetDirInNewTab"
                    >{{ linkTargetDir }}</button
                  >
                  <template v-else>{{ linkTargetDir }}</template>
                </span>
              </li>
            </template>
            <li v-if="stat" class="props-row props-row--attrs">
              <span class="props-label">{{ t("properties.attributes") }}</span>
              <div class="props-attrs">
                <label class="props-check">
                  <input v-model="draftReadonly" type="checkbox" />
                  <span>{{ t("properties.readonly") }}</span>
                </label>
                <label class="props-check">
                  <input v-model="draftHidden" type="checkbox" />
                  <span>{{ t("properties.hidden") }}</span>
                </label>
                <button
                  type="button"
                  class="fluent-control props-apply"
                  :disabled="!dirty || saving"
                  @click="applyAttributes"
                >
                  {{ saving ? t("common.loading") : t("properties.applyAttributes") }}
                </button>
              </div>
            </li>
          </ul>
          <section
            v-if="showViewConfig"
            id="props-view-section"
            ref="viewSectionEl"
            class="props-view"
            tabindex="-1"
          >
            <h3 class="props-view-title">
              <FluentIcon name="tune" size="sm" />
              <span>{{ t("properties.viewConfig") }}</span>
            </h3>

            <div class="props-view-field">
              <span class="props-view-label">{{ t("properties.viewMode") }}</span>
              <div class="props-view-chips" role="group" :aria-label="t('properties.viewMode')">
                <button
                  v-for="mode in NAVIGATOR_VIEW_MODES"
                  :key="mode"
                  type="button"
                  class="fluent-chip props-view-chip"
                  :class="{ 'fluent-chip--active': navigatorViewMode === mode }"
                  :aria-pressed="navigatorViewMode === mode"
                  @click="navigatorViewMode = mode"
                >
                  {{ t(viewModeLabelKey(mode)) }}
                </button>
              </div>
            </div>

            <div class="props-view-field">
              <label class="props-view-label" :for="sortFieldId">
                <FluentIcon name="sort" size="sm" />
                {{ t("properties.viewSort") }}
              </label>
              <div class="props-view-inline">
                <select :id="sortFieldId" v-model="sortColumn" class="fluent-control">
                  <option v-for="col in NAVIGATOR_SORT_COLUMNS" :key="col" :value="col">
                    {{ t(sortColumnLabelKey(col)) }}
                  </option>
                </select>
                <select
                  v-model="sortDirection"
                  class="fluent-control props-view-dir"
                  :aria-label="t('properties.viewSortDirection')"
                >
                  <option value="asc">{{ t("chrome.sortAscending") }}</option>
                  <option value="desc">{{ t("chrome.sortDescending") }}</option>
                </select>
              </div>
            </div>

            <div class="props-view-field">
              <label class="props-view-label" :for="groupFieldId">
                <FluentIcon name="group" size="sm" />
                {{ t("chrome.groupBy") }}
              </label>
              <div class="props-view-inline">
                <select
                  :id="groupFieldId"
                  :value="navigatorGroupBy"
                  class="fluent-control"
                  @change="onGroupFieldChange"
                >
                  <option v-for="field in NAVIGATOR_GROUP_FIELDS" :key="field" :value="field">
                    {{ t(groupFieldLabelKey(field)) }}
                  </option>
                </select>
                <select
                  v-model="navigatorGroupDirection"
                  class="fluent-control props-view-dir"
                  :aria-label="t('properties.viewGroupDirection')"
                >
                  <option value="asc">{{ t("chrome.sortAscending") }}</option>
                  <option value="desc">{{ t("chrome.sortDescending") }}</option>
                </select>
              </div>
            </div>

            <!-- Order follows the toolbar's view group: mode → sort → group →
                 filter, then show-hidden (the item that lived as a standalone
                 toolbar eye button before moving into view settings). -->
            <div class="props-view-field">
              <span class="props-view-label">
                <FluentIcon name="filter" size="sm" />
                {{ t("properties.viewFilter") }}
              </span>
              <div
                class="props-view-chips"
                role="group"
                :aria-label="t('properties.viewFilter')"
              >
                <button
                  v-for="facet in filterFacets"
                  :key="facet.key"
                  type="button"
                  class="fluent-chip props-view-chip"
                  :class="{ 'fluent-chip--active': typeFilterCategoryChecked(facet.key) }"
                  :aria-pressed="typeFilterCategoryChecked(facet.key)"
                  @click="toggleTypeFilterCategory(facet.key)"
                >
                  {{ t(typeCategoryLabelKey(facet.key)) }}
                  <span class="props-view-chip-count">{{ facet.count }}</span>
                </button>
                <span v-if="!filterFacets.length" class="props-view-filter-empty">
                  {{ t("properties.viewFilterEmpty") }}
                </span>
              </div>
              <button
                v-if="typeFilterActive"
                type="button"
                class="props-view-filter-clear"
                @click="clearTypeFilter()"
              >
                {{ t("properties.viewFilterClear") }}
              </button>
            </div>

            <div class="props-view-field">
              <label class="props-view-label props-view-toggle" :for="showHiddenId">
                <FluentIcon :name="showHiddenItems ? 'eye' : 'eyeOff'" size="sm" />
                <span>{{ t("chrome.showHidden") }}</span>
                <input
                  :id="showHiddenId"
                  type="checkbox"
                  class="fluent-field-check props-view-toggle-input"
                  :checked="showHiddenItems"
                  @change="onShowHiddenChange"
                />
              </label>
            </div>

            <div class="props-view-field">
              <label class="props-view-label" :for="iconSizeId">
                <FluentIcon name="view" size="sm" />
                {{ t("properties.viewIconSize") }}
              </label>
              <div class="props-icon-size">
                <div class="props-icon-size-head">
                  <span class="props-icon-size-value">
                    {{ t("properties.viewIconSizeValue", { size: displayedIconSize }) }}
                  </span>
                  <label class="props-icon-size-auto">
                    <input
                      type="checkbox"
                      class="fluent-field-check"
                      :checked="iconSizeAuto"
                      @change="onIconSizeAutoChange"
                    />
                    <span>{{ t("properties.viewIconSizeAuto") }}</span>
                  </label>
                </div>
                <input
                  :id="iconSizeId"
                  class="props-icon-size-slider"
                  type="range"
                  min="0"
                  :max="FOLDER_ICON_SIZE_CHOICES.length - 1"
                  step="1"
                  :value="iconSizeIndex"
                  :aria-valuemin="0"
                  :aria-valuemax="FOLDER_ICON_SIZE_CHOICES.length - 1"
                  :aria-valuenow="iconSizeIndex"
                  :aria-valuetext="t('properties.viewIconSizeValue', { size: displayedIconSize })"
                  @input="onIconSizeSlider"
                />
              </div>
            </div>

            <div class="props-view-field">
              <span class="props-view-label">
                <FluentIcon name="list" size="sm" />
                {{ t("properties.viewColumns") }}
              </span>
              <div
                class="props-view-chips"
                role="group"
                :aria-label="t('properties.viewColumns')"
              >
                <button
                  v-for="column in DETAILS_COLUMN_ORDER"
                  :key="column"
                  type="button"
                  class="fluent-chip props-view-chip"
                  :class="{ 'fluent-chip--active': columnChecked(column) }"
                  :aria-pressed="columnChecked(column)"
                  :disabled="column === 'name'"
                  @click="toggleColumn(column)"
                >
                  {{ t(`navigator.col${column === 'modified' ? 'Modified' : column === 'name' ? 'Name' : column === 'type' ? 'Type' : 'Size'}`) }}
                </button>
              </div>
              <p v-if="columnWidthSummary" class="props-view-hint">
                {{ t("properties.viewColumnWidths") }}: {{ columnWidthSummary }}
              </p>
            </div>

            <div class="props-view-actions">
              <button
                type="button"
                class="fluent-control props-view-reset"
                :disabled="savingView"
                @click="resetView"
              >
                {{ t("properties.viewReset") }}
              </button>
              <button
                type="button"
                class="fluent-control fluent-control--accent props-view-save"
                :disabled="savingView"
                @click="saveView"
              >
                {{ savingView ? t("common.loading") : t("properties.viewSave") }}
              </button>
            </div>

            <!-- Memory is deleted, unlike Reset (which keeps an entry), so it gets its
                 own row: per-folder is offered only when an entry exists, and clearing
                 everything states how many folders it will drop. -->
            <div class="props-view-memory">
              <button
                type="button"
                class="fluent-control props-view-clear-one"
                :disabled="clearingView || !hasStoredView"
                @click="clearStoredView"
              >
                {{ t("properties.viewClearOne") }}
              </button>
              <button
                type="button"
                class="fluent-control props-view-clear-all"
                :disabled="clearingView || totalMemories === 0"
                @click="clearAllStoredViews"
              >
                {{ t("properties.viewClearAll", { count: totalMemories }) }}
              </button>
            </div>
          </section>
        </template>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.props-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  justify-content: flex-end;
  background: var(--fluent-overlay-scrim);
}

.props-panel {
  position: relative;
  width: min(24rem, 100%);
  min-width: 15rem;
  max-width: 100%;
  height: 100%;
  padding: 0;
  border-radius: 0;
  border-left: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  box-shadow: var(--fluent-shadow-flyout);
  overflow: auto;
  display: flex;
  flex-direction: column;
}

.props-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-md) var(--fluent-space-lg);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.props-head h2 {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.props-hint {
  margin: var(--fluent-space-sm) var(--fluent-space-lg) 0;
  padding: var(--fluent-space-sm);
  border-radius: var(--fluent-radius, 6px);
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 10%, transparent);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.props-list {
  list-style: none;
  margin: 0;
  padding: var(--fluent-space-sm) 0;
}

.props-row {
  display: grid;
  grid-template-columns: 7rem 1fr;
  gap: var(--fluent-space-md);
  align-items: start;
  padding: var(--fluent-space-sm) var(--fluent-space-lg);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.props-row:last-child {
  border-bottom: 0;
}

.props-label {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  padding-top: 0.1rem;
}

.props-value {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--fluent-font-size-body);
  -webkit-user-select: text;
  user-select: text;
}

.mono {
  font-family: var(--fluent-font-family-mono);
  font-size: var(--fluent-font-size-caption);
}

/* Link rows: existing dir targets / 原目录 open a new navigator tab. */
.props-link-cell {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  flex-wrap: wrap;
}

.props-link-open {
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  font-family: var(--fluent-font-family-mono);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-fill-accent);
  cursor: pointer;
  overflow-wrap: anywhere;
  white-space: normal;
}

.props-link-open:hover,
.props-link-open:focus-visible {
  text-decoration: underline;
}

.props-link-badge {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  background: color-mix(in srgb, var(--fluent-color-text-secondary) 14%, transparent);
}

.props-attrs {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
}

.props-check {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  font-size: var(--fluent-font-size-body);
}

.props-apply {
  align-self: flex-start;
}

/* ADR 0033: left-edge drag splitter (mirrors PreviewPane / DetailsPane). */
.side-pane-splitter {
  position: absolute;
  top: 0;
  left: 0;
  width: 6px;
  height: 100%;
  cursor: col-resize;
  background: transparent;
  z-index: 1;
}

.side-pane-splitter::after {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 2px;
  height: 100%;
  background: transparent;
}

.side-pane-splitter:hover::after,
.side-pane-splitter:focus-visible::after,
.side-pane-splitter--active::after {
  background: var(--fluent-color-fill-accent);
}

.props-view {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  margin: var(--fluent-space-sm) var(--fluent-space-lg) var(--fluent-space-lg);
  padding: var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-lg);
  background: var(--fluent-color-fill-layer-alt);
}

.props-view:focus {
  /* Focused programmatically (toolbar reveal) so screen readers announce the
     section — a stray ring around the whole card would be noise. */
  outline: none;
}

.props-view:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 2px;
}

.props-view-title {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  /* The caption is a group header, so it gets more air above the fields than
     the fields get from each other. */
  margin: 0 0 var(--fluent-space-xs);
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-secondary);
}

.props-view-field {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
}

.props-view-label {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.props-view-toggle {
  cursor: pointer;
  color: var(--fluent-color-text-primary);
}

.props-view-toggle-input {
  margin-inline-start: auto;
}

.props-view-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
}

.props-view-chip {
  min-height: 1.85rem;
  padding-inline: var(--fluent-space-sm);
  max-width: 100%;
  font-size: var(--fluent-font-size-caption);
}

.props-view-chip:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 1px;
}

.props-view-chip-count {
  margin-inline-start: var(--fluent-space-xs);
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.props-view-filter-empty {
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.props-view-filter-clear {
  align-self: flex-start;
  padding: 0;
  border: none;
  background: none;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-primary);
  cursor: pointer;
}

.props-view-filter-clear:hover {
  text-decoration: underline;
}

.props-view-filter-clear:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 2px;
}

.props-view-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-sm);
}

.props-icon-size {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
}

.props-icon-size-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.props-icon-size-value {
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--fluent-color-text-primary);
}

.props-icon-size-auto {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
}

.props-icon-size-slider {
  width: 100%;
  margin: 0;
  accent-color: var(--fluent-color-fill-accent);
  cursor: pointer;
}

.props-icon-size-slider:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 2px;
}

.props-view-inline > select:first-child {
  /* 10rem basis: on a narrow panel the direction select wraps to its own row
     instead of squeezing the field select into an unreadable width. */
  flex: 1 1 10rem;
  min-width: 0;
}

.props-view-dir {
  flex: 0 1 auto;
  min-width: 7rem;
}

.props-view-hint {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  overflow-wrap: anywhere;
}

.props-view-actions {
  display: flex;
  gap: var(--fluent-space-sm);
}
.props-view-reset {
  flex: 0 0 auto;
}

.props-view-save {
  flex: 1 1 auto;
}

/* Memory deletion sits below the save pair, divided off and quieter. "Clear all"
   is tinted with the danger token because it drops every entry at once. */
.props-view-memory {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
  padding-top: var(--fluent-space-sm);
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}
.props-view-clear-one,
.props-view-clear-all {
  flex: 1 1 auto;
}
.props-view-clear-all {
  color: var(--fluent-color-status-danger);
}
</style>
