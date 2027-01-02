<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  flattenDialogCanConfirm,
  flattenDialogOpen,
  flattenDialogRequest,
  resolveFlattenDialog,
  setFlattenDialogDepthLimit,
  setFlattenDialogPrefixParent,
} from "../../state/quickTools/dialogs.ts";
import { rescanFlattenDialog } from "../../state/quickTools/operations.ts";
import { flattenScanTotals } from "../../state/quickTools/flatten.ts";

const { t } = useI18n();

const depthInput = ref("");
let rescanTimer: ReturnType<typeof setTimeout> | null = null;

const request = computed(() => flattenDialogRequest.value);
const totals = computed(() => flattenScanTotals(request.value?.scan));

watch(flattenDialogOpen, (open) => {
  if (!open) return;
  const limit = request.value?.depthLimit ?? 0;
  depthInput.value = limit > 0 ? String(limit) : "";
});

function clearRescanTimer() {
  if (rescanTimer != null) {
    clearTimeout(rescanTimer);
    rescanTimer = null;
  }
}

function foldersForRescan(): string[] {
  return (request.value?.scan.folders ?? []).map((folder) => folder.folder);
}

function applyDepth(raw: string, rescan: boolean) {
  const value = String(raw).trim();
  const parsed = value === "" ? 0 : Number(value);
  setFlattenDialogDepthLimit(Number.isFinite(parsed) ? parsed : 0);
  if (!rescan) return;
  clearRescanTimer();
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    const limit = request.value?.depthLimit ?? 0;
    void rescanFlattenDialog(foldersForRescan(), limit);
  }, 200);
}

function onDepthInput(event: Event) {
  depthInput.value = (event.target as HTMLInputElement).value;
  applyDepth(depthInput.value, true);
}

function onPrefixParentChange(event: Event) {
  setFlattenDialogPrefixParent((event.target as HTMLInputElement).checked);
}

function confirm() {
  resolveFlattenDialog(true);
}

function onKeydown(event: KeyboardEvent) {
  if (!flattenDialogOpen.value) return;
  if (event.key === "Escape") {
    resolveFlattenDialog(false);
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown, true);
  clearRescanTimer();
});
</script>

<template>
  <div
    v-if="flattenDialogOpen && request"
    id="afm-flatten-dialog"
    class="quick-dialog-backdrop"
    role="presentation"
    @click.self="resolveFlattenDialog(false)"
  >
    <div
      class="quick-dialog fluent-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="t('quickTools.flatten.title')"
    >
      <h2 class="quick-dialog-title">{{ t("quickTools.flatten.title") }}</h2>
      <p class="quick-dialog-hint">
        {{ t("quickTools.flatten.summary", { files: totals.files, dirs: totals.dirs }) }}
      </p>
      <ul class="quick-dialog-list">
        <li v-for="folder in request.scan.folders" :key="folder.folder" class="quick-dialog-row">
          <span class="quick-dialog-path" :title="folder.folder">{{ folder.folder }}</span>
          <span class="quick-dialog-meta">
            {{ t("quickTools.flatten.folderCounts", { files: folder.fileCount, dirs: folder.dirCount }) }}
          </span>
        </li>
      </ul>
      <p v-if="!request.scan.items.length" class="quick-dialog-empty">
        {{ t("quickTools.flatten.empty") }}
      </p>
      <p v-if="request.rescanning" class="quick-dialog-meta">
        {{ t("quickTools.flatten.rescanning") }}
      </p>
      <label class="quick-dialog-check">
        <input
          type="checkbox"
          class="fluent-field-check"
          :checked="request.prefixParent"
          @change="onPrefixParentChange"
        />
        <span>{{ t("quickTools.flatten.prefixParent") }}</span>
      </label>
      <label class="quick-dialog-field">
        <span class="quick-dialog-label">{{ t("quickTools.flatten.depthLimit") }}</span>
        <input
          id="afm-flatten-depth"
          type="number"
          min="0"
          max="5"
          step="1"
          class="fluent-control quick-dialog-number"
          :value="depthInput"
          :placeholder="t('quickTools.flatten.depthUnlimited')"
          :disabled="request.rescanning"
          @input="onDepthInput"
        />
        <span class="quick-dialog-meta">{{ t("quickTools.flatten.depthHint") }}</span>
      </label>
      <div class="quick-dialog-actions">
        <button type="button" class="fluent-control" @click="resolveFlattenDialog(false)">
          {{ t("common.cancel") }}
        </button>
        <button
          id="afm-flatten-dialog-ok"
          type="button"
          class="fluent-control fluent-control--accent"
          :disabled="!flattenDialogCanConfirm()"
          @click="confirm"
        >
          {{ t("quickTools.flatten.confirm") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.quick-dialog-backdrop {
  position: fixed;
  inset: 0;
  /* 与 ConfirmDialog 同级：盖在 toast(90) / 命令面板(1000) / 重名冲突模态(1100) 之下。 */
  z-index: 1090;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.quick-dialog {
  width: min(34rem, 100%);
  max-height: min(80vh, 40rem);
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.quick-dialog-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.quick-dialog-hint,
.quick-dialog-meta,
.quick-dialog-label {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-body);
  line-height: 1.45;
}

.quick-dialog-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  max-height: 12rem;
  overflow: auto;
}

.quick-dialog-row {
  display: flex;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-xs) var(--fluent-space-sm);
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-subtle);
}

.quick-dialog-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
  min-width: 0;
}

.quick-dialog-meta {
  flex: none;
  white-space: nowrap;
}

.quick-dialog-empty {
  margin: 0;
  color: var(--fluent-color-text-secondary);
}

.quick-dialog-check {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}

.quick-dialog-field {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
}

.quick-dialog-number {
  width: 8rem;
}

.quick-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--fluent-space-sm);
}
</style>
