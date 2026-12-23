<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  deleteFailureOpen,
  deleteFailureRequest,
  resolveDeleteFailure,
} from "../../state/unlock.ts";

const { t } = useI18n();

function basename(path: string): string {
  const norm = path.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

const holdersSummary = computed(() => {
  const holders = deleteFailureRequest.value?.holders ?? [];
  return holders
    .map((h) => {
      const label = h.name || (h.exePath ? basename(h.exePath) : `PID ${h.pid}`);
      return `${label} (PID ${h.pid})`;
    })
    .join("、");
});

function onKeydown(event: KeyboardEvent) {
  if (!deleteFailureOpen.value) return;
  if (event.key === "Escape") {
    resolveDeleteFailure("cancel");
    event.preventDefault();
    event.stopPropagation();
  }
}

watch(deleteFailureOpen, (open) => {
  if (!open) return;
  requestAnimationFrame(() =>
    document
      .getElementById("afm-delete-failure-retry")
      ?.focus({ preventScroll: true }),
  );
});

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onUnmounted(() => window.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <div
    v-if="deleteFailureOpen"
    class="delete-failure-backdrop"
    role="presentation"
    @click.self="resolveDeleteFailure('cancel')"
  >
    <div
      class="delete-failure-dialog fluent-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="t('dialog.deleteFailedTitle')"
    >
      <h2 class="delete-failure-title">{{ t("dialog.deleteFailedTitle") }}</h2>
      <p class="delete-failure-message">
        {{
          t("dialog.deleteFailedMessage", {
            name: deleteFailureRequest?.name ?? "",
            reason: deleteFailureRequest?.reason ?? "",
          })
        }}
      </p>
      <p
        v-if="deleteFailureRequest?.holders?.length"
        class="delete-failure-holders"
      >
        {{ t("dialog.deleteFailedUnlockHolders", { apps: holdersSummary }) }}
      </p>
      <p
        v-if="deleteFailureRequest?.canUnlock"
        class="delete-failure-hint"
      >
        {{ t("dialog.deleteFailedUnlockHint") }}
      </p>
      <div class="delete-failure-actions">
        <button
          type="button"
          class="fluent-control"
          @click="resolveDeleteFailure('cancel')"
        >
          {{ t("common.cancel") }}
        </button>
        <button
          v-if="deleteFailureRequest?.canUnlock"
          id="afm-delete-failure-unlock"
          type="button"
          class="fluent-control"
          @click="resolveDeleteFailure('unlock')"
        >
          {{ t("dialog.unlockRelease") }}
        </button>
        <button
          id="afm-delete-failure-retry"
          type="button"
          class="fluent-control fluent-control--accent"
          @click="resolveDeleteFailure('retry')"
        >
          {{ t("common.retry") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.delete-failure-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.delete-failure-dialog {
  width: min(32rem, 100%);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-lg);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout, 0 12px 32px rgba(0, 0, 0, 0.22));
}

.delete-failure-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.delete-failure-message {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  line-height: 1.45;
  -webkit-user-select: text;
  user-select: text;
}

.delete-failure-hint {
  margin: 0;
  color: var(--fluent-color-text-primary);
  line-height: 1.45;
}

.delete-failure-holders {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  line-height: 1.45;
  word-break: break-all;
  -webkit-user-select: text;
  user-select: text;
}

.delete-failure-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--fluent-space-xs);
  margin-top: var(--fluent-space-sm);
}
</style>
