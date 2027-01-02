<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  mergeDialogCanConfirm,
  mergeDialogGroupProblem,
  mergeDialogOpen,
  mergeDialogRequest,
  mergeEntryFinalName,
  resolveMergeDialog,
  setMergeDialogGroupCancelled,
  setMergeDialogGroupName,
  setMergeDialogStripPrefix,
} from "../../state/quickTools/dialogs.ts";
import { isMacPlatform } from "../../config/platform.ts";

const { t } = useI18n();

const windows = !isMacPlatform();
const request = computed(() => mergeDialogRequest.value);
const groups = computed(() => request.value?.groups ?? []);
const hasGroups = computed(() => groups.value.length > 0);
const canConfirm = computed(() => mergeDialogCanConfirm({ windows }));

function problemOf(index: number): string | null {
  const req = request.value;
  if (!req) return null;
  const problem = mergeDialogGroupProblem(req, index, { windows });
  return problem ? t(`quickTools.merge.problem.${problem}`) : null;
}

function finalNameOf(index: number): string {
  const req = request.value;
  const group = groups.value[index];
  if (!req || !group) return "";
  return group.cancelled ? "" : t("quickTools.merge.folderTarget", { folder: group.folderName.trim() });
}

function previewName(index: number, entryName: string): string {
  const req = request.value;
  const group = groups.value[index];
  if (!req || !group) return entryName;
  return mergeEntryFinalName({ name: entryName }, group.prefix, req.stripPrefix);
}

function onNameInput(index: number, event: Event) {
  setMergeDialogGroupName(index, (event.target as HTMLInputElement).value);
}

function onCancelGroup(index: number, event: Event) {
  setMergeDialogGroupCancelled(index, (event.target as HTMLInputElement).checked);
}

function onStripPrefix(event: Event) {
  setMergeDialogStripPrefix((event.target as HTMLInputElement).checked);
}

function confirm() {
  resolveMergeDialog(true, { windows });
}

function onKeydown(event: KeyboardEvent) {
  if (!mergeDialogOpen.value) return;
  if (event.key === "Escape") {
    resolveMergeDialog(false, { windows });
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onUnmounted(() => window.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <div
    v-if="mergeDialogOpen && request"
    id="afm-merge-dialog"
    class="quick-dialog-backdrop"
    role="presentation"
    @click.self="resolveMergeDialog(false, { windows })"
  >
    <div
      class="quick-dialog fluent-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="t('quickTools.merge.title')"
    >
      <h2 class="quick-dialog-title">{{ t("quickTools.merge.title") }}</h2>
      <p class="quick-dialog-hint">
        {{ t("quickTools.merge.target", { dir: request.targetDir }) }}
      </p>
      <p v-if="!hasGroups" id="afm-merge-empty" class="quick-dialog-empty">
        {{ t("quickTools.merge.empty") }}
      </p>
      <template v-else>
        <section
          v-for="(group, index) in groups"
          :key="group.prefix + ':' + index"
          class="merge-group"
          :class="{ 'merge-group--cancelled': group.cancelled }"
        >
          <div class="merge-group-head">
            <span class="merge-group-prefix">{{ t("quickTools.merge.groupPrefix", { prefix: group.prefix }) }}</span>
            <span class="quick-dialog-meta">{{ finalNameOf(index) }}</span>
          </div>
          <label class="merge-group-name">
            <span class="quick-dialog-label">{{ t("quickTools.merge.folderName") }}</span>
            <input
              type="text"
              class="fluent-control merge-group-input"
              :value="group.folderName"
              :disabled="group.cancelled"
              autocomplete="off"
              spellcheck="false"
              @input="onNameInput(index, $event)"
            />
          </label>
          <p v-if="group.existing && !group.cancelled" class="merge-group-hint">
            {{ t("quickTools.merge.existingHint", { name: group.folderName.trim() }) }}
          </p>
          <p v-if="!group.cancelled && problemOf(index)" class="merge-group-problem">
            {{ problemOf(index) }}
          </p>
          <label class="quick-dialog-check">
            <input
              type="checkbox"
              class="fluent-field-check"
              :checked="group.cancelled"
              @change="onCancelGroup(index, $event)"
            />
            <span>{{ t("quickTools.merge.cancelGroup") }}</span>
          </label>
          <ul class="merge-group-items">
            <li v-for="entry in group.entries" :key="entry.path" class="merge-group-item">
              <span class="merge-item-name">{{ entry.name }}</span>
              <span v-if="!group.cancelled && previewName(index, entry.name) !== entry.name" class="merge-item-arrow">
                → {{ previewName(index, entry.name) }}
              </span>
            </li>
          </ul>
        </section>
        <label class="quick-dialog-check">
          <input
            id="afm-merge-strip-prefix"
            type="checkbox"
            class="fluent-field-check"
            :checked="request.stripPrefix"
            @change="onStripPrefix"
          />
          <span>{{ t("quickTools.merge.stripPrefix") }}</span>
        </label>
      </template>
      <div class="quick-dialog-actions">
        <button type="button" class="fluent-control" @click="resolveMergeDialog(false, { windows })">
          {{ t("common.cancel") }}
        </button>
        <button
          id="afm-merge-dialog-ok"
          type="button"
          class="fluent-control fluent-control--accent"
          :disabled="!canConfirm"
          @click="confirm"
        >
          {{ t("quickTools.merge.confirm") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.quick-dialog-backdrop {
  position: fixed;
  inset: 0;
  /* 盖在 toast(90) / 命令面板(1000) 之上，重名冲突模态(1100) 之下。 */
  z-index: 1090;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.quick-dialog {
  width: min(36rem, 100%);
  max-height: min(82vh, 46rem);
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

.quick-dialog-empty {
  margin: 0;
  color: var(--fluent-color-text-secondary);
}

.merge-group {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-sm);
}

.merge-group--cancelled {
  opacity: 0.6;
}

.merge-group-head {
  display: flex;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.merge-group-prefix {
  font-weight: var(--fluent-font-weight-semibold);
}

.merge-group-name {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
}

.merge-group-input {
  width: 100%;
}

.merge-group-hint {
  margin: 0;
  color: var(--fluent-color-text-secondary);
}

.merge-group-problem {
  margin: 0;
  color: var(--fluent-color-accent-danger, #c42b1c);
}

.merge-group-items {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 8rem;
  overflow: auto;
  font-size: var(--fluent-font-size-body);
}

.merge-group-item {
  display: flex;
  gap: var(--fluent-space-sm);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.merge-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.merge-item-arrow {
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-dialog-check {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}

.quick-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--fluent-space-sm);
}
</style>
