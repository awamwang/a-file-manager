<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/** AIA-219 / A6 — Explicit Harness / SDD init (ADR 0008). Not part of Core create. */
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { toastSuccess } from "../state/toast";
import { aiHarnessInit } from "./client";

const { t } = useI18n();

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
</script>

<template>
  <div class="harness-panel" data-ai-panel="harness">
    <h3 class="harness-title">{{ t("ai.harness.title") }}</h3>
    <p class="harness-hint">{{ t("ai.harness.hint") }}</p>

    <label class="field">
      <span>{{ t("ai.harness.fieldWorkspace") }}</span>
      <input
        v-model="workspacePath"
        type="text"
        class="fluent-control"
        :placeholder="t('ai.harness.fieldWorkspaceHint')"
      />
    </label>

    <div class="switch-row">
      <span class="switch-row__label">{{ t("ai.harness.includeSdd") }}</span>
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
    <p class="harness-hint subtle">{{ t("ai.harness.includeSddHint") }}</p>

    <div class="switch-row">
      <span class="switch-row__label">{{ t("ai.harness.reinforceContext") }}</span>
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

    <div class="actions">
      <button
        type="button"
        class="fluent-control fluent-control--accent"
        :disabled="busy || !workspacePath.trim()"
        @click="runInit"
      >
        {{ t("ai.harness.init") }}
      </button>
    </div>

    <p v-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>
  </div>
</template>

<style scoped>
.harness-panel {
  margin-top: var(--fluent-space-md);
  padding-top: var(--fluent-space-md);
  border-top: 1px solid var(--fluent-color-stroke-divider);
}
.harness-title {
  margin: 0 0 var(--fluent-space-xs);
  font-size: 1rem;
}
.harness-hint {
  margin: 0 0 var(--fluent-space-sm);
  opacity: 0.85;
  font-size: 0.9rem;
  -webkit-user-select: text;
  user-select: text;
}
.harness-hint.subtle {
  margin-top: calc(var(--fluent-space-xs) * -1);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-bottom: var(--fluent-space-sm);
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  max-width: 24rem;
  margin-bottom: var(--fluent-space-xs);
}
.switch-row__label {
  font-weight: var(--fluent-font-weight-semibold);
}
.actions {
  margin: var(--fluent-space-sm) 0;
}
</style>
