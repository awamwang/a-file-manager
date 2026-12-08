<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Settings → File types: the navigator type-filter category ↔ extension
 * mapping editor. Edits persist to `core.typeCategoryExtensions` (JSON
 * object; empty = built-in defaults). Only touched categories are pinned —
 * untouched ones keep the built-in registry so future default additions
 * still arrive. Clearing a category's field (or its Reset button) removes
 * the pin; "Restore all defaults" clears the whole config.
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import FluentIcon from "../icons/FluentIcon.vue";
import {
  DEFAULT_CATEGORY_EXTENSIONS,
  EDITABLE_TYPE_CATEGORIES,
  TYPE_CATEGORY_EXTENSIONS_SETTING_KEY,
  applyTypeCategoryOverridesFromValues,
  mergeTypeCategoryOverrideConfig,
  normalizeExtensionInputText,
  parseTypeCategoryOverridesConfig,
  typeCategoryExtensionList,
  type EditableTypeCategory,
} from "../../state/navigatorTypeFilter.ts";
import {
  hydrateSettings,
  rememberSettingsDocument,
  type SettingsDocument,
} from "../../state/settingsHydrate.ts";
import { openConfirmDialog } from "../../state/confirmDialog";
import { toastError } from "../../state/toast";

const { t } = useI18n();

/** Persisted raw JSON config ("" = all built-in defaults). */
const configRaw = ref("");
const drafts = ref<Record<EditableTypeCategory, string>>(
  Object.fromEntries(
    EDITABLE_TYPE_CATEGORIES.map((category) => [
      category,
      typeCategoryExtensionList(category).join(", "),
    ]),
  ) as Record<EditableTypeCategory, string>,
);
const saving = ref(false);
/** 挂载水合完成前禁止编辑 —— 否则用户改的是内置默认，加载后被真实配置覆盖。 */
const hydrated = ref(false);

/** Categories pinned by the config (badge + per-category Reset visibility). */
const overriddenCategories = computed(() =>
  new Set(Object.keys(parseTypeCategoryOverridesConfig(configRaw.value))),
);
const anyOverridden = computed(() => overriddenCategories.value.size > 0);

function categoryLabelKey(category: EditableTypeCategory): string {
  return `navigator.typeCat${category.charAt(0).toUpperCase()}${category.slice(1)}`;
}

function refreshDrafts(): void {
  drafts.value = Object.fromEntries(
    EDITABLE_TYPE_CATEGORIES.map((category) => [
      category,
      typeCategoryExtensionList(category).join(", "),
    ]),
  ) as Record<EditableTypeCategory, string>;
}

async function saveConfig(raw: string): Promise<void> {
  saving.value = true;
  try {
    const doc = await invoke<SettingsDocument>("settings_set", {
      patch: { [TYPE_CATEGORY_EXTENSIONS_SETTING_KEY]: raw },
    });
    rememberSettingsDocument(doc);
    configRaw.value = String(
      doc.values[TYPE_CATEGORY_EXTENSIONS_SETTING_KEY] ?? "",
    );
    applyTypeCategoryOverridesFromValues(doc.values);
    refreshDrafts();
  } catch (err) {
    toastError(
      `${t("settings.fileTypes.saveFailed")}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    // 保存失败：把输入框拉回真实持久化状态，UI 不能谎报"已保存"。
    refreshDrafts();
  } finally {
    saving.value = false;
  }
}

/** 被自定义行展示内置默认，让"重置会回到什么"一目了然。 */
function builtinDefaultText(category: EditableTypeCategory): string {
  return DEFAULT_CATEGORY_EXTENSIONS[category].join(", ");
}

/** Empty input = remove the pin (fall back to the built-in default list). */
async function onCategoryChange(
  category: EditableTypeCategory,
  event: Event,
): Promise<void> {
  const extensions = normalizeExtensionInputText(
    (event.target as HTMLInputElement).value,
  );
  await saveConfig(
    mergeTypeCategoryOverrideConfig(
      configRaw.value,
      category,
      extensions.length ? extensions : null,
    ),
  );
}

async function resetCategory(category: EditableTypeCategory): Promise<void> {
  await saveConfig(mergeTypeCategoryOverrideConfig(configRaw.value, category, null));
}

async function resetAll(): Promise<void> {
  const { confirmed } = await openConfirmDialog({
    title: t("settings.fileTypes.resetAllConfirmTitle"),
    message: t("settings.fileTypes.resetAllConfirmMessage"),
    confirmLabel: t("settings.fileTypes.resetAll"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed) return;
  await saveConfig("");
}

onMounted(async () => {
  try {
    const doc = await hydrateSettings();
    configRaw.value = String(doc.values[TYPE_CATEGORY_EXTENSIONS_SETTING_KEY] ?? "");
  } catch {
    // IPC unavailable (vite-only): drafts keep the built-in defaults.
  }
  hydrated.value = true;
  refreshDrafts();
});
</script>

<template>
  <div class="file-types-settings fluent-surface">
    <h2 class="file-types-title">{{ t("settings.sectionFileTypes") }}</h2>
    <p class="file-types-meta">{{ t("settings.fileTypes.meta") }}</p>

    <div class="file-types-toolbar">
      <button
        type="button"
        class="fluent-control"
        :disabled="saving || !hydrated || !anyOverridden"
        @click="resetAll"
      >
        {{ t("settings.fileTypes.resetAll") }}
      </button>
      <span v-if="saving" class="file-types-saving">
        {{ t("settings.fileTypes.saving") }}
      </span>
    </div>

    <div
      v-for="category in EDITABLE_TYPE_CATEGORIES"
      :key="category"
      class="file-types-row"
    >
      <span class="fluent-icon-wash file-types-icon">
        <FluentIcon name="filter" size="md" />
      </span>
      <div class="file-types-text">
        <label
          class="file-types-name"
          :for="`file-types-${category}`"
        >
          {{ t(categoryLabelKey(category)) }}
          <span
            v-if="overriddenCategories.has(category)"
            class="file-types-badge"
          >
            {{ t("settings.fileTypes.overridden") }}
          </span>
        </label>
        <p class="file-types-hint">
          {{ t("settings.fileTypes.categoryHint") }}<template
            v-if="overriddenCategories.has(category)"
          >
            {{ " " }}{{ t("settings.fileTypes.builtinDefault", { list: builtinDefaultText(category) }) }}</template
          >
        </p>
      </div>
      <div class="file-types-control">
        <input
          :id="`file-types-${category}`"
          class="fluent-control text"
          type="text"
          spellcheck="false"
          :disabled="saving || !hydrated"
          :value="drafts[category]"
          @change="onCategoryChange(category, $event)"
        />
        <button
          v-if="overriddenCategories.has(category)"
          type="button"
          class="fluent-control file-types-reset"
          :disabled="saving"
          @click="resetCategory(category)"
        >
          {{ t("settings.fileTypes.resetCategory") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.file-types-settings {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-md) var(--fluent-space-lg);
}

.file-types-title {
  margin: 0;
  font-size: var(--fluent-font-size-body);
  font-weight: var(--fluent-font-weight-semibold);
}

.file-types-meta,
.file-types-hint {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  line-height: 1.45;
}

.file-types-toolbar {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}

.file-types-saving {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.file-types-row {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
}

.file-types-icon {
  flex: none;
  margin-top: 0.1rem;
}

.file-types-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.file-types-name {
  font-weight: var(--fluent-font-weight-semibold);
}

.file-types-badge {
  margin-left: var(--fluent-space-xs);
  padding: 0 0.35rem;
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-selected);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-normal);
}

.file-types-control {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  flex: 2;
  min-width: 0;
}

.file-types-control input {
  flex: 1;
  min-width: 0;
}
</style>
