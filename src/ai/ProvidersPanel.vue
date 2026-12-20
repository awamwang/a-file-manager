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
import { aiEntryId, matchAiEntry, useAiEditor } from "./aiEditor";

const { t } = useI18n();

const document = ref<AiConfigDocument | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const selectedId = ref<string | null>(null);

const filterText = ref("");
const previousId = ref<string | null>(null);
const nameInput = ref<HTMLInputElement | null>(null);
const { draft, dirty, busy, load, reset, canLeave } = useAiEditor({
  displayName: "", id: "", baseUrl: "", apiKey: "", defaultModel: "",
});
defineExpose({ canLeave });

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
const filtered = computed(() => providers.value.filter((row) => matchAiEntry(filterText.value, row)));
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
  if (loading.value || !(await canLeave())) return;
  loading.value = true;
  error.value = null;
  try {
    document.value = await aiProvidersList();
    loadProvider(selected.value ?? providers.value.find((p) => p.enabled) ?? providers.value[0]);
  } catch (err) {
    error.value = mapError(err);
  } finally {
    loading.value = false;
  }
}

function loadProvider(row?: AiProvider) {
  selectedId.value = row?.id ?? null;
  load({
    displayName: row?.displayName ?? "",
    id: row?.id ?? "",
    baseUrl: row?.baseUrl ?? "",
    apiKey: row?.apiKey ?? "",
    defaultModel: row?.defaultModel ?? "",
  });
  error.value = null;
}

async function select(row: AiProvider) {
  if (row.id === selectedId.value || !(await canLeave())) return;
  loadProvider(row);
}

function cancelEdit() {
  if (selected.value) reset();
  else loadProvider(providers.value.find((p) => p.id === previousId.value) ?? providers.value[0]);
  error.value = null;
}

async function toggleEnabled(row: AiProvider) {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    document.value = await aiProvidersSetEnabled(row.id, !row.enabled);
    toastSuccess(
      row.enabled ? t("ai.providers.noticeDisabled") : t("ai.providers.noticeEnabled"),
    );
  } catch (err) {
    error.value = mapError(err);
  } finally {
    busy.value = false;
  }
}

function setProviderRenameInputEl(el: unknown) {
  providerRenameInputEl.value = el instanceof HTMLInputElement ? el : null;
}

/** Preset providers keep their built-in name; only Compatible rows are editable. */
function startProviderRename(row: AiProvider, event?: Event) {
  if (row.kind !== "compatible" || busy.value || dirty.value || row.id !== selectedId.value) return;
  event?.stopPropagation();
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
  if (!next || next === row.displayName || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    document.value = await aiProvidersUpdate(row.id, { displayName: next });
    loadProvider(selected.value ?? undefined);
    toastSuccess(t("ai.providers.noticeSaved"));
  } catch (err) {
    error.value = mapError(err);
  } finally {
    busy.value = false;
  }
}

async function saveSelected() {
  if (busy.value || !dirty.value) return;
  const fields = draft.value;
  const message = invalidNameMessage(fields.displayName, DISPLAY_NAME_LIMITS.provider);
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  const row = selected.value;
  const id = row?.id ?? aiEntryId(fields.id, fields.displayName);
  if (!row && providers.value.some((p) => p.id === id)) {
    error.value = t("ai.editor.duplicateId", { id });
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    document.value = row
      ? await aiProvidersUpdate(id, {
          displayName: row.kind === "compatible" ? fields.displayName : null,
          baseUrl: fields.baseUrl,
          apiKey: fields.apiKey,
          defaultModel: fields.defaultModel,
        })
      : await aiProvidersUpsertCompatible({ ...fields, id: fields.id.trim() || null });
    if (!row) filterText.value = "";
    loadProvider(providers.value.find((p) => p.id === id));
    toastSuccess(row ? t("ai.providers.noticeSaved") : t("ai.providers.noticeCompatibleAdded"));
  } catch (err) {
    error.value = mapError(err);
  } finally {
    busy.value = false;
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
  if (!result.confirmed || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    document.value = await aiProvidersRemove(selected.value.id);
    loadProvider(filtered.value[0] ?? providers.value[0]);
    toastSuccess(t("ai.providers.noticeRemoved"));
  } catch (err) {
    error.value = mapError(err);
  } finally {
    busy.value = false;
  }
}

async function startCompatibleDraft() {
  if (selected.value) {
    if (!(await canLeave())) return;
    previousId.value = selectedId.value;
    loadProvider();
    await nextTick();
  }
  nameInput.value?.focus();
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="providers-panel" data-ai-panel="providers" @pointerdown="onProviderPanelPointerDown">
    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" class="fluent-banner fluent-banner--error" role="alert">
      {{ error }}
      <button v-if="!document" type="button" class="fluent-control" @click="refresh">
        {{ t("common.retry") }}
      </button>
    </p>

    <template v-if="document && !loading">
    <div class="toolbar">
      <input
        v-model="filterText"
        type="search"
        class="fluent-control filter"
        :placeholder="t('ai.editor.filter')"
        :aria-label="t('ai.editor.filter')"
        @keydown.enter.prevent="filtered.length === 1 && select(filtered[0]!)"
      />
      <button type="button" class="fluent-control" :disabled="busy" @click="startCompatibleDraft">
        {{ t("ai.providers.addCompatible") }}
      </button>
      <button type="button" class="fluent-control" :disabled="busy" @click="refresh">
        {{ t("ai.providers.refresh") }}
      </button>
    </div>
    <p class="summary">{{ summary }}</p>
    <div class="provider-split">
    <aside class="fluent-surface provider-list">
    <p v-if="!filtered.length" class="fluent-hint">
      {{ providers.length ? t("searchPalette.empty") : t("ai.providers.emptyHint") }}
    </p>
    <ul class="list" role="list" :aria-label="t('ai.sections.providers.title')">
      <li
        v-for="row in filtered"
        :key="row.id"
        class="row"
        :class="{ 'row--active': selectedId === row.id }"
        role="listitem"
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
          <button
            v-else
            type="button"
            class="provider-name"
            :aria-current="selectedId === row.id ? 'true' : undefined"
            :disabled="busy"
            :title="row.kind === 'compatible' ? t('common.renameHint') : undefined"
            @click.stop="select(row)"
            @dblclick.stop="startProviderRename(row)"
            @keydown.f2.prevent="startProviderRename(row)"
          >{{ row.displayName }}</button>
          <span class="meta">{{ row.id }} · {{ row.kind === "preset" ? t("ai.agents.kindBuiltin") : t("ai.agents.kindCustom") }}</span>
        </div>
        <button
          type="button"
          class="fluent-switch"
          :class="{ 'fluent-switch--on': row.enabled }"
          role="switch"
          :aria-checked="row.enabled"
          :aria-label="`${t('ai.providers.enable')} ${row.displayName}`"
          :title="row.enabled ? t('ai.providers.disable') : t('ai.providers.enable')"
          :disabled="busy"
          @click.stop="toggleEnabled(row)"
        >
          <span class="fluent-switch-thumb" aria-hidden="true"></span>
        </button>
      </li>
    </ul>

    </aside>
    <form class="fluent-surface editor" @submit.prevent="saveSelected">
      <h3>{{ selected ? selected.displayName : t("ai.providers.compatibleTitle") }}</h3>
      <label class="field">
        <span>{{ t("ai.providers.fieldName") }}</span>
        <input
          ref="nameInput"
          v-model="draft.displayName"
          class="fluent-control"
          type="text"
          :maxlength="DISPLAY_NAME_LIMITS.provider"
          :disabled="busy || selected?.kind === 'preset'"
        />
      </label>
      <label v-if="!selected" class="field">
        <span>{{ t("ai.providers.fieldId") }}</span>
        <input v-model="draft.id" class="fluent-control" type="text" :disabled="busy" :placeholder="t('ai.agents.fieldIdHint')" />
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldBaseUrl") }}</span>
        <input v-model="draft.baseUrl" class="fluent-control" type="text" :disabled="busy" placeholder="https://" spellcheck="false" />
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldApiKey") }}</span>
        <input v-model="draft.apiKey" class="fluent-control" type="password" autocomplete="off" :disabled="busy" />
        <span class="meta">{{ t("ai.providers.hint") }}</span>
      </label>
      <label class="field">
        <span>{{ t("ai.providers.fieldModel") }}</span>
        <input v-model="draft.defaultModel" class="fluent-control" type="text" :disabled="busy" spellcheck="false" />
      </label>
      <div class="ai-editor-actions">
        <button
          type="submit"
          class="fluent-control fluent-control--accent"
          :disabled="busy || !dirty || !draft.displayName.trim()"
        >
          {{ selected ? t("ai.providers.save") : t("ai.providers.saveCompatible") }}
        </button>
        <button v-if="dirty || !selected" type="button" class="fluent-control" :disabled="busy" @click="cancelEdit">
          {{ t("common.cancel") }}
        </button>
        <span v-if="dirty" role="status" class="ai-dirty">{{ t("ai.editor.unsaved") }}</span>
        <button
          v-if="selected?.kind === 'compatible'"
          type="button"
          class="fluent-control ai-remove"
          :disabled="busy"
          @click="removeSelected"
        >
          {{ t("ai.providers.remove") }}
        </button>
      </div>
    </form>
    </div>
    </template>
  </div>
</template>

<style scoped>
.summary {
  margin: 0 0 var(--fluent-space-sm);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
  margin-bottom: var(--fluent-space-sm);
}
.filter { flex: 1 1 12rem; }
.provider-split {
  display: grid;
  grid-template-columns: minmax(13rem, 32%) minmax(0, 1fr);
  gap: var(--fluent-space-md);
  align-items: start;
}
.provider-list {
  max-height: 32rem;
  overflow: auto;
  padding: var(--fluent-space-sm);
}
@container ai-panel (max-width: 36rem) {
  .provider-split { grid-template-columns: minmax(0, 1fr); }
  .provider-list { max-height: 12rem; }
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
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
  min-width: 0;
  flex: 1;
  gap: 0.1rem;
}
.provider-name {
  padding: 0;
  border: 0;
  background: transparent;
  text-align: start;
  color: inherit;
  font: inherit;
  font-weight: var(--fluent-font-weight-semibold);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.provider-inline-rename {
  max-width: 100%;
}

.meta {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  font-weight: normal;
  overflow-wrap: anywhere;
}
.editor {
  padding: var(--fluent-space-md) var(--fluent-space-lg);
  min-width: 0;
}
.editor h3 {
  margin: 0 0 var(--fluent-space-md);
  overflow-wrap: anywhere;
  font-size: var(--fluent-font-size-body);
}
.field {
  display: flex;
  flex-direction: column;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  gap: var(--fluent-space-xs);
  margin-bottom: var(--fluent-space-md);
}
</style>
