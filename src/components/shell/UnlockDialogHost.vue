<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  closeablePids,
  resolveUnlockDialog,
  unlockDialogOpen,
  unlockDialogRequest,
  type LockHolder,
} from "../../state/unlock.ts";

const { t } = useI18n();

const request = computed(() => unlockDialogRequest.value);
const holders = computed<LockHolder[]>(() => request.value?.holders ?? []);
const actionable = computed(() => closeablePids(holders.value).length > 0);
const isForce = computed(() => request.value?.step === "force");

function basename(path: string): string {
  const norm = path.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function holderTitle(holder: LockHolder): string {
  if (holder.name) return holder.name;
  if (holder.exePath) return basename(holder.exePath);
  return `PID ${holder.pid}`;
}

function holderFiles(holder: LockHolder): string[] {
  return holder.lockedFiles.map(basename).filter(Boolean);
}

function confirmLabel(): string {
  return isForce.value ? t("dialog.unlockConfirmForce") : t("dialog.unlockConfirmClose");
}

function confirmChoice(): "graceful" | "force" {
  return isForce.value ? "force" : "graceful";
}

function onKeydown(event: KeyboardEvent) {
  if (!unlockDialogOpen.value) return;
  if (event.key === "Escape") {
    resolveUnlockDialog("cancel");
    event.preventDefault();
    event.stopPropagation();
  }
}

watch(unlockDialogOpen, (open) => {
  if (!open) return;
  requestAnimationFrame(() =>
    document
      .getElementById("afm-unlock-confirm")
      ?.focus({ preventScroll: true }),
  );
});

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onUnmounted(() => window.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <div
    v-if="unlockDialogOpen && request"
    class="unlock-backdrop"
    role="presentation"
    @click.self="resolveUnlockDialog('cancel')"
  >
    <div
      class="unlock-dialog fluent-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="isForce ? t('dialog.unlockForceTitle') : t('dialog.unlockTitle')"
    >
      <h2 class="unlock-title">
        {{ isForce ? t("dialog.unlockForceTitle") : t("dialog.unlockTitle") }}
      </h2>
      <p class="unlock-message">
        {{
          isForce
            ? t("dialog.unlockMessageForce", { name: request.name })
            : t("dialog.unlockMessage", { name: request.name })
        }}
      </p>
      <ul class="unlock-holders">
        <li
          v-for="holder in holders"
          :key="holder.pid"
          class="unlock-holder"
          :class="{ 'unlock-holder--service': holder.appType === 'service' }"
        >
          <div class="unlock-holder-head">
            <span class="unlock-holder-name">{{ holderTitle(holder) }}</span>
            <span class="unlock-holder-pid">PID {{ holder.pid }}</span>
            <span
              v-if="holder.appType === 'service'"
              class="unlock-service-badge"
            >
              {{ t("dialog.unlockServiceBadge") }}
            </span>
          </div>
          <div v-if="holder.exePath" class="unlock-holder-path">
            {{ holder.exePath }}
          </div>
          <div v-if="holder.serviceShortName" class="unlock-holder-path">
            {{ holder.serviceShortName }}
          </div>
          <div v-if="holder.lockedFiles.length" class="unlock-holder-files">
            {{ t("dialog.unlockLockedFiles", { count: holder.lockedFiles.length }) }}:
            {{ holderFiles(holder).slice(0, 3).join("、") }}
            <span v-if="holder.lockedFiles.length > 3"> …</span>
          </div>
        </li>
      </ul>
      <p class="unlock-warning">
        {{
          isForce
            ? t("dialog.unlockForceWarning")
            : t("dialog.unlockCloseWarning")
        }}
      </p>
      <p
        v-if="actionable"
        class="unlock-warning unlock-warning--handles"
      >
        {{ t("dialog.unlockHandlesWarning") }}
      </p>
      <div class="unlock-actions">
        <button
          type="button"
          class="fluent-control"
          @click="resolveUnlockDialog('cancel')"
        >
          {{ t("common.cancel") }}
        </button>
        <button
          id="afm-unlock-handles"
          type="button"
          class="fluent-control unlock-handles-btn"
          :disabled="!actionable"
          @click="resolveUnlockDialog('unlockHandles')"
        >
          {{ t("dialog.unlockConfirmHandles") }}
        </button>
        <button
          id="afm-unlock-confirm"
          type="button"
          class="fluent-control"
          :class="isForce ? 'unlock-force-btn' : 'fluent-control--accent'"
          :disabled="!actionable"
          @click="resolveUnlockDialog(confirmChoice())"
        >
          {{ confirmLabel() }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.unlock-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1150;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.unlock-dialog {
  width: min(34rem, 100%);
  max-height: min(80vh, 40rem);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-lg);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout, 0 12px 32px rgba(0, 0, 0, 0.22));
}

.unlock-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.unlock-message {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  line-height: 1.45;
  -webkit-user-select: text;
  user-select: text;
}

.unlock-holders {
  margin: 0;
  padding: var(--fluent-space-xs) 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  overflow-y: auto;
}

.unlock-holder {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--fluent-space-xs) var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-sm, 4px);
  -webkit-user-select: text;
  user-select: text;
}

.unlock-holder--service {
  opacity: 0.75;
}

.unlock-holder-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-xs);
}

.unlock-holder-name {
  font-weight: var(--fluent-font-weight-semibold);
}

.unlock-holder-pid {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption, 0.85em);
}

.unlock-service-badge {
  padding: 0 6px;
  border-radius: 999px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption, 0.85em);
}

.unlock-holder-path,
.unlock-holder-files {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption, 0.85em);
  word-break: break-all;
  line-height: 1.4;
}

.unlock-warning {
  margin: 0;
  color: var(--fluent-color-text-primary);
  line-height: 1.45;
}

.unlock-warning--handles {
  color: var(--fluent-color-status-danger);
}

.unlock-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--fluent-space-xs);
  margin-top: var(--fluent-space-sm);
}

.unlock-handles-btn:not(:disabled) {
  border-color: var(--fluent-color-status-danger);
  color: var(--fluent-color-status-danger);
}

.unlock-handles-btn:hover:not(:disabled) {
  background: color-mix(
    in srgb,
    var(--fluent-color-status-danger) 10%,
    transparent
  );
}

.unlock-force-btn:not(:disabled) {
  background: var(--fluent-color-status-danger);
  border-color: var(--fluent-color-status-danger);
  color: #fff;
}

.unlock-force-btn:hover:not(:disabled) {
  filter: brightness(0.92);
}
</style>
