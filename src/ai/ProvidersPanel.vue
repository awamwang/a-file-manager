<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/** AIA-220 / A7 — AI Providers MVP: mainstream presets + Compatible. No billing. */
import { computed, nextTick, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { toastError, toastSuccess } from "../state/toast";
import { openConfirmDialog } from "../state/confirmDialog";
import {
  DISPLAY_NAME_LIMITS,
  invalidNameMessage,
  normalizeDisplayName,
} from "../state/displayName";
import {
  aiProvidersList,
  aiProvidersRemove,
  aiProvidersSetEnabled,
  aiProvidersUpdate,
  aiProvidersUpsertCompatible,
} from "./client";
import type { AiConfigDocument, AiProvider } from "./types";

const { t } = useI18n();

const document = ref<AiConfigDocument | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const selectedId = ref<string | null>(null);

const draftName = ref("");
const draftId = ref("");
const draftBaseUrl = ref("");
const draftApiKey = ref("");
const draftModel = ref("");

const renamingProviderId = ref<string | null>(null);
const providerRenameDraft = ref("");
const providerRenameInputEl = ref<HTMLInputElement | null>(null);

const ERROR_KEYS: Record<string, string> = {
  AI_PROVIDER_ID_EMPTY: "ai.providers.errorIdEmpty",
  AI_PROVIDER_ID_INVALID: "ai.providers.errorIdInvalid",
  AI_PROVIDER_NAME_EMPTY: "ai.providers.errorNameEmpty",
  AI_PROVIDER_UNKNOWN: "ai.providers.errorUnknown",
  AI_PROVIDER_BUILTIN_REMOVE: "ai.providers.errorBuiltinRemove",
  AI_PROVIDER_ID_CONFLICT: "ai.providers.errorIdConflict",
};

function mapError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [code, key] of Object.entries(ERROR_KEYS)) {
    if (raw.includes(code)) return t(key);
  }
  return raw;
}

const providers = computed(() => document.value?.aiProviders ?? []);
const selected = computed(
  () => providers.value.find((p) => p.id === selectedId.value) ?? null,
);
const summary = computed(() => {
  const all = providers.value;
  return t("ai.providers.summary", {
    total: all.length,
    enabled: all.filter((p) => p.enabled).length,
    compatible: all.filter((p) => p.kind === "compatible").length,
  });
});

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    document.value = await aiProvidersList();
    if (selectedId.value && !providers.value.some((p) => p.id === selectedId.value)) {
      selectedId.value = null;
    }
  } catch (err) {
    error.value = mapError(err);
  } finally {
    loading.value = false;
  }
}

function select(row: AiProvider) {
  selectedId.value = row.id;
  draftName.value = row.displayName;
  draftBaseUrl.value = row.baseUrl;
  draftApiKey.value = row.apiKey;
  draftModel.value = row.defaultModel;
}

async function toggleEnabled(row: AiProvider) {
  error.value = null;
  try {
    document.value = await aiProvidersSetEnabled(row.id, !row.enabled);
    toastSuccess(
      row.enabled ? t("ai.providers.noticeDisabled") : t("ai.providers.noticeEnabled"),
    );
  } catch (err) {
    error.value = mapError(err);
  }
}

function setProviderRenameInputEl(el: unknown) {
  providerRenameInputEl.value = el instanceof HTMLInputElement ? el : null;
}

/** Preset providers keep their built-in name; only Compatible rows are editable. */
function startProviderRename(row: AiProvider, event?: Event) {
  if (row.kind !== "compatible") return;
  event?.stopPropagation();
  selectedId.value = row.id;
  draftName.value = row.displayName;
  draftBaseUrl.value = row.baseUrl;
  draftApiKey.value = row.apiKey;
  draftModel.value = row.defaultModel;
  renamingProviderId.value = row.id;
  providerRenameDraft.value = row.displayName;
  void nextTick(() => {
    providerRenameInputEl.value?.focus();
    providerRenameInputEl.value?.select();
  });
}

function cancelProviderRename() {
  renamingProviderId.value = null;
  providerRenameDraft.value = "";
}

/** Transient blur (window switch) must not exit rename; outside pointerdown does. */
function onProviderRenameBlur() {
  queueMicrotask(() => {
    if (!renamingProviderId.value) return;
    const input = providerRenameInputEl.value;
    if (!input || window.document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

function onProviderPanelPointerDown(event: PointerEvent) {
  if (!renamingProviderId.value) return;
  const target = event.target as Node | null;
  if (target && providerRenameInputEl.value?.contains(target)) return;
  cancelProviderRename();
}

async function commitProviderRename(row: AiProvider) {
  if (renamingProviderId.value !== row.id) return;
  const raw = providerRenameDraft.value;
  const message = invalidNameMessage(raw, DISPLAY_NAME_LIMITS.provider);
  const next = normalizeDisplayName(raw, DISPLAY_NAME_LIMITS.provider);
  renamingProviderId.value = null;
  providerRenameDraft.value = "";
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  if (!next || next === row.displayName) return;
  error.value = null;
  try {
    document.value = await aiProvidersUpdate(row.id, { displayName: next });
    draftName.value = next;
    toastSuccess(t("ai.providers.noticeSaved"));
  } catch (err) {
    error.value = mapError(err);
  }
}

async function saveSelected() {
  if (!selected.value) return;
  const message = invalidNameMessage(draftName.value, DISPLAY_NAME_LIMITS.provider);
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  error.value = null;
  try {
    document.value = await aiProvidersUpdate(selected.value.id, {
      displayName: selected.value.kind === "compatible" ? draftName.value : null,
      baseUrl: draftBaseUrl.value,
      apiKey: draftApiKey.value,
      defaultModel: draftModel.value,
    });
    toastSuccess(t("ai.providers.noticeSaved"));
  } catch (err) {
    error.value = mapError(err);
  }
}

async function addCompatible() {
  const message = invalidNameMessage(draftName.value, DISPLAY_NAME_LIMITS.provider);
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  error.value = null;
  try {
    document.value = await aiProvidersUpsertCompatible({
      id: draftId.value.trim() || null,
      displayName: draftName.value,
      baseUrl: draftBaseUrl.value,
      apiKey: draftApiKey.value,
      defaultModel: draftModel.value,
    });
    toastSuccess(t("ai.providers.noticeCompatibleAdded"));
    const added = providers.value.find((p) => p.displayName === draftName.value.trim());
    if (added) select(added);
  } catch (err) {
    error.value = mapError(err);
  }
}

async function removeSelected() {
  if (!selected.value || selected.value.kind !== "compatible") return;
  const result = await openConfirmDialog({
    title: t("ai.providers.removeConfirmTitle"),
    message: t("ai.providers.removeConfirmMessage", { name: selected.value.displayName }),
    confirmLabel: t("ai.providers.remove"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!result.confirmed) return;
  error.value = null;
  try {
    document.value = await aiProvidersRemove(selected.value.id);
    selectedId.value = null;
    toastSuccess(t("ai.providers.noticeRemoved"));
  } catch (err) {
    error.value = mapError(err);
  }
}

function startCompatibleDraft() {
  selectedId.value = null;
  draftName.value = "";
  draftId.value = "";
  draftBaseUrl.value = "https://";
  draftApiKey.value = "";
  draftModel.value = "";
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="providers-panel" data-ai-panel="providers" @pointerdown="onProviderPanelPointerDown">
    <p class="hint">{{ t("ai.providers.hint") }}</p>
    <p class="summary">{{ summary }}</p>
    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>
    <p v-else-if="!providers.length" class="fluent-hint">
      {{ t("ai.providers.emptyHint") }}
    </p>

    <div class="toolbar">
      <button type="button" class="fluent-control" @click="startCompatibleDraft">
        {{ t("ai.providers.addCompatible") }}
      </button>
      <button type="button" class="fluent-control" :disabled="loading" @click="refresh">
        {{ t("ai.providers.refresh") }}
      </button>
    </div>

    <ul class="list" role="list" :aria-label="t('ai.sections.providers.title')">
      <li
        v-for="row in providers"
        :key="row.id"
        class="row"
        :class="{ 'row--active': selectedId === row.id }"
        role="listitem"
        :aria-current="selectedId === row.id ? 'true' : undefined"
        @click="select(row)"
      >
        <div class="row-main">
          <input
            v-if="renamingProviderId === row.id"
            :ref="setProviderRenameInputEl"
            v-model="providerRenameDraft"
            :maxlength="DISPLAY_NAME_LIMITS.provider"
            class="fluent-control inline-name-input provider-inline-rename"
            :aria-label="t('ai.providers.fieldName')"
            @click.stop
            @keydown.enter.prevent="commitProviderRename(row)"
            @keydown.escape.prevent="cancelProviderRename"
            @blur="onProviderRenameBlur"
          />
          <strong
            v-else
            class="provider-name"
            role="button"
            tabindex="0"
            :title="row.kind === 'compatible' ? t('common.renameHint') : undefined"
            @click.stop="select(row)"
            @dblclick.stop="startProviderRename(row)"
            @keydown.enter.prevent="select(row)"
            @keydown.space.prevent="select(row)"
          >{{ row.displayName }}</strong>
          <span class="meta">{{ row.id }} · {{ row.kind }}</span>
        </div>
        <button type="button" class="fluent-control" @click.stop="toggleEnabled(row)">
          {{ row.enabled ? t("ai.providers.disable") : t("ai.providers.enable") }}
        </button>
      </li>
    </ul>

    <div class="editor">
      <h3>{{ selected ? t("ai.providers.editTitle") : t("ai.providers.compatibleTitle") }}</h3>
      <label class="field">
        <span>{{ t("ai.providers.fieldName") }}</span>
        <input
          v-model="draftName"
          class="fluent-control"
          type="text"
          :maxlength="DISPLAY_NAME_LIMITS.provider"
          :disabled="!!selected && selected.kind === 'preset'"
        />
      </label>
      <label v-if="!selected" class="field">
        <span>{{ t("ai.providers.fieldId") }}</span>
        <input v-model="draftId" class="fluent-control" type="text" />
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldBaseUrl") }}</span>
        <input v-model="draftBaseUrl" class="fluent-control" type="text" />
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldApiKey") }}</span>
        <input v-model="draftApiKey" class="fluent-control" type="password" autocomplete="off" />
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldModel") }}</span>
        <input v-model="draftModel" class="fluent-control" type="text" />
      </label>
      <div class="actions">
        <button
          v-if="selected"
          type="button"
          class="fluent-control fluent-control--accent"
          @click="saveSelected"
        >
          {{ t("ai.providers.save") }}
        </button>
        <button
          v-else
          type="button"
          class="fluent-control fluent-control--accent"
          :disabled="!draftName.trim()"
          @click="addCompatible"
        >
          {{ t("ai.providers.saveCompatible") }}
        </button>
        <button
          v-if="selected?.kind === 'compatible'"
          type="button"
          class="fluent-control"
          @click="removeSelected"
        >
          {{ t("ai.providers.remove") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hint,
.summary {
  margin: 0 0 var(--fluent-space-sm);
  opacity: 0.85;
  font-size: 0.9rem;
}
.toolbar,
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
  margin-bottom: var(--fluent-space-sm);
}
.list {
  list-style: none;
  margin: 0 0 var(--fluent-space-md);
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  cursor: pointer;
}
.row:hover {
  background: var(--fluent-color-fill-control-hover);
}
.row--active {
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
  box-shadow: inset 3px 0 0 var(--fluent-color-stroke-accent-soft);
}
.row-main {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.provider-name {
  overflow-wrap: anywhere;
}

.provider-inline-rename {
  max-width: 100%;
}

.meta {
  opacity: 0.7;
  font-size: 0.8rem;
}
.editor h3 {
  margin: 0 0 var(--fluent-space-sm);
  font-size: 1rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-bottom: var(--fluent-space-sm);
}
</style>
