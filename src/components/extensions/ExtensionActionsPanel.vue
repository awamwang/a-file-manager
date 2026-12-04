<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR 0037 — 扩展动作面板：把扩展在清单 `contributions.hooks[]` 里声明的钩子渲染成按钮。
 *
 * 点击链路：按钮 → `extension_host_invoke_hook` → 扩展宿主为扩展**单独**拉起进程
 * （不在 AFM 主进程里跑插件代码）→ 插件处理函数 → 返回值原样回传。
 * 返回值直接展示成 JSON，让「按钮确实调到了扩展自己的代码」可以被肉眼验证，
 * 而不是只看到一个成功 toast。
 */
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  invokeExtensionHook,
  type FeaturePackHookContribution,
} from "../../state/featurePack/contributions.ts";

const props = defineProps<{
  packId: string;
  /** 该扩展声明的钩子（由调用方按 packId 过滤好）。 */
  hooks: FeaturePackHookContribution[];
  /** 扩展未启用等情况下禁止触发。 */
  disabled?: boolean;
}>();

const { t } = useI18n();

/** 正在运行的钩子事件名（同一时刻只跑一个，避免并发拉起多个进程）。 */
const running = ref<string | null>(null);
const output = ref<string | null>(null);
const outputFor = ref<string | null>(null);
const failed = ref(false);

async function run(hook: FeaturePackHookContribution) {
  if (running.value || props.disabled) return;
  running.value = hook.event;
  outputFor.value = hook.event;
  output.value = null;
  failed.value = false;
  try {
    const result = await invokeExtensionHook(props.packId, hook.event, null);
    output.value = formatResult(result);
  } catch (err) {
    failed.value = true;
    output.value = err instanceof Error ? err.message : String(err);
  } finally {
    running.value = null;
  }
}

function formatResult(value: unknown): string {
  if (value === null || value === undefined) return t("extensions.actionResultEmpty");
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
</script>

<template>
  <section v-if="hooks.length" class="pack-actions">
    <h4 class="pack-actions__title">{{ t("extensions.actionsTitle") }}</h4>
    <p class="fluent-page-meta">{{ t("extensions.actionsMeta") }}</p>

    <div class="pack-actions__list">
      <div v-for="hook in hooks" :key="`${hook.packId}:${hook.event}`" class="pack-actions__row">
        <button
          class="fluent-control"
          type="button"
          :disabled="disabled || running !== null"
          @click="run(hook)"
        >
          {{ running === hook.event ? t("extensions.actionRunning") : hook.event }}
        </button>
        <span class="pack-actions__handler">
          {{ t("extensions.actionHandler", { handler: hook.handler }) }}
        </span>
      </div>
    </div>

    <template v-if="output !== null">
      <p class="pack-actions__result-label">
        {{ t("extensions.actionResultTitle") }} · {{ outputFor }}
      </p>
      <pre
        class="pack-actions__output"
        :class="{ 'pack-actions__output--error': failed }"
      >{{ output }}</pre>
    </template>
  </section>
</template>

<style scoped>
.pack-actions {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-width: 0;
}

.pack-actions__title {
  margin: 0;
  font-size: var(--fluent-font-size-body);
  font-weight: var(--fluent-font-weight-semibold);
}

.pack-actions__list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
}

.pack-actions__row {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}

.pack-actions__handler {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.pack-actions__result-label {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.pack-actions__output {
  margin: 0;
  max-height: 12rem;
  overflow: auto;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  font-size: var(--fluent-font-size-caption);
  white-space: pre-wrap;
  word-break: break-word;
}

.pack-actions__output--error {
  color: var(--fluent-color-status-danger);
}
</style>
