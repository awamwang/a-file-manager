<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * AIA-219 / A6 — Explicit Harness / SDD init (ADR 0008). Not part of Core create.
 * UI pattern follows the other AI panels: project picked from the known
 * Workspace list (never typed by hand), Fluent fields, switch rows, one accent
 * action.
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { toastSuccess } from "../state/toast";
import { aiHarnessInit } from "./client";
import { listProjectOptions, type ProjectOption } from "./projectOptions";

const { t } = useI18n();

const projects = ref<ProjectOption[]>([]);
const workspacePath = ref("");
const includeSdd = ref(false);
const reinforceContext = ref(true);
const error = ref<string | null>(null);
const busy = ref(false);

const ERROR_KEYS: Record<string, string> = {
  AI_HARNESS_WORKSPACE_INVALID: "ai.harness.errorWorkspace",
};

function mapError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [code, key] of Object.entries(ERROR_KEYS)) {
    if (raw.includes(code)) return t(key);
  }
  return raw;
}

const selectedProject = computed(
  () => projects.value.find((project) => project.path === workspacePath.value) ?? null,
);

/** Only existing Project Workspaces (project.json present) can host a harness. */
async function loadProjects() {
  error.value = null;
  try {
    const { options, activeSlug } = await listProjectOptions();
    projects.value = options;
    if (!options.some((project) => project.path === workspacePath.value)) {
      const active = options.find((project) => project.slug === activeSlug);
      workspacePath.value = active?.path ?? options[0]?.path ?? "";
    }
  } catch (err) {
    error.value = mapError(err);
  }
}

async function runInit() {
  error.value = null;
  busy.value = true;
  try {
    const report = await aiHarnessInit({
      workspacePath: workspacePath.value.trim(),
      includeSdd: includeSdd.value,
      reinforceContext: reinforceContext.value,
    });
    toastSuccess(
      t("ai.harness.noticeDone", {
        written: report.written.length,
        skipped: report.skipped.length,
      }),
    );
  } catch (err) {
    error.value = mapError(err);
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void loadProjects();
});
</script>

<template>
  <div class="harness-panel" data-ai-panel="harness">
    <p class="harness-meta">{{ t("ai.harness.hint") }}</p>
    <p v-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>

    <div class="harness-form">
      <label class="harness-field">
        <span>{{ t("ai.harness.fieldWorkspace") }}</span>
        <select
          v-model="workspacePath"
          class="fluent-control"
          :disabled="busy || !projects.length"
        >
          <option value="" disabled>{{ t("ai.harness.pickProject") }}</option>
          <option v-for="project in projects" :key="project.path" :value="project.path">
            {{ project.displayName }}
          </option>
        </select>
      </label>
      <p class="harness-hint">
        {{ selectedProject ? selectedProject.path : t("ai.harness.fieldWorkspaceHint") }}
      </p>
      <p v-if="!projects.length && !error" class="fluent-hint">
        {{ t("ai.harness.noProjects") }}
      </p>

      <div class="harness-switch-row">
        <span class="harness-switch-text">
          <span class="harness-switch-label">{{ t("ai.harness.includeSdd") }}</span>
          <span class="harness-hint">{{ t("ai.harness.includeSddHint") }}</span>
        </span>
        <button
          type="button"
          role="switch"
          class="fluent-switch"
          :class="{ 'fluent-switch--on': includeSdd }"
          :aria-checked="includeSdd"
          :aria-label="t('ai.harness.includeSdd')"
          @click="includeSdd = !includeSdd"
        >
          <span class="fluent-switch-thumb" />
        </button>
      </div>

      <div class="harness-switch-row">
        <span class="harness-switch-text">
          <span class="harness-switch-label">{{ t("ai.harness.reinforceContext") }}</span>
        </span>
        <button
          type="button"
          role="switch"
          class="fluent-switch"
          :class="{ 'fluent-switch--on': reinforceContext }"
          :aria-checked="reinforceContext"
          :aria-label="t('ai.harness.reinforceContext')"
          @click="reinforceContext = !reinforceContext"
        >
          <span class="fluent-switch-thumb" />
        </button>
      </div>
    </div>

    <div class="harness-actions">
      <button
        type="button"
        class="fluent-control fluent-control--accent"
        :disabled="busy || !workspacePath"
        @click="runInit"
      >
        {{ busy ? t("ai.harness.running") : t("ai.harness.init") }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.harness-panel {
  margin-top: var(--fluent-space-md);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  min-width: 0;
}

.harness-meta,
.harness-hint {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  -webkit-user-select: text;
  user-select: text;
}

.harness-form {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  max-width: 48rem;
}

.harness-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.harness-hint {
  overflow-wrap: anywhere;
}

.harness-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-xs) 0;
}

.harness-switch-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.harness-switch-label {
  font-weight: var(--fluent-font-weight-semibold);
}

.harness-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
}
</style>
