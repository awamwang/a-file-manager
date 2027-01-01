<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { dismissToast, pauseToast, resumeToast, runToastAction, toasts } from "../../state/toast";

const { t } = useI18n();
</script>

<template>
  <div id="afm-toast-host" class="toast-host" aria-live="polite" aria-relevant="additions">
    <div
      v-for="item in toasts"
      :key="item.id"
      class="toast"
      :class="`toast--${item.kind}`"
      role="status"
      @mouseenter="pauseToast(item.id)"
      @mouseleave="resumeToast(item.id)"
    >
      <span class="toast-message fluent-text-selectable">{{ item.message }}</span>
      <button
        v-if="item.action"
        type="button"
        class="toast-action"
        @click="runToastAction(item.id)"
      >
        {{ item.action.label }}
      </button>
      <button
        v-if="item.kind === 'error'"
        type="button"
        class="toast-ack"
        :aria-label="t('common.confirm')"
        @click="dismissToast(item.id)"
      >
        {{ t("common.confirm") }}
      </button>
      <button
        v-else
        type="button"
        class="toast-dismiss"
        :aria-label="t('common.dismiss')"
        @click="dismissToast(item.id)"
      >
        ×
      </button>
    </div>
  </div>
</template>

<style scoped>
.toast-host {
  position: fixed;
  right: var(--fluent-space-lg);
  /* FIL-70：右下角长任务状态条可见时整体上移，避免遮挡。 */
  bottom: calc(
    var(--fluent-statusbar-height, 2rem) + var(--fluent-space-md) +
      var(--fluent-taskbar-inset, 0px)
  );
  z-index: 90;
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-end;
  gap: var(--fluent-space-sm);
  max-width: min(24rem, calc(100vw - 2rem));
  pointer-events: none;
}

.toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  min-width: 12rem;
  max-width: 100%;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  box-shadow: var(--fluent-shadow-flyout);
  font-size: var(--fluent-font-size-body);
  line-height: 1.4;
}

.toast--success {
  border-color: var(--fluent-color-status-success);
  background: var(--fluent-color-status-success-bg, var(--fluent-color-fill-control));
}

.toast--error {
  border-color: var(--fluent-color-status-danger);
  background: var(--fluent-color-status-danger-bg, var(--fluent-color-fill-control));
}

.toast--info {
  border-color: var(--fluent-color-stroke-divider);
}

.toast-message {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  -webkit-user-select: text;
  user-select: text;
  cursor: text;
}

.toast-action {
  flex-shrink: 0;
  align-self: center;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-fill-accent);
  cursor: pointer;
  font: inherit;
  font-weight: var(--fluent-font-weight-semibold);
  line-height: 1.2;
  padding: 0.12rem 0.5rem;
  -webkit-user-select: none;
  user-select: none;
}

.toast-action:hover {
  background: var(--fluent-color-fill-selected);
}

.toast-dismiss {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
  font: inherit;
  line-height: 1;
  padding: 0 0.15rem;
  -webkit-user-select: none;
  user-select: none;
}

.toast-ack {
  flex-shrink: 0;
  border: var(--fluent-stroke-width) solid var(--fluent-color-status-danger);
  border-radius: var(--fluent-radius-sm);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  cursor: pointer;
  font: inherit;
  line-height: 1.2;
  padding: 0.1rem 0.5rem;
  -webkit-user-select: none;
  user-select: none;
}
</style>
