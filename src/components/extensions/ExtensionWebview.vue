<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR 0037 — 扩展自带页面的 Webview 容器。
 * 把 pack 目录内的 HTML 经 Tauri asset 协议加载到隔离 iframe；
 * scope 由 tauri.conf.json 的 assetProtocol 限定在 feature-packs 目录。
 */
import { computed } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useI18n } from "vue-i18n";

const { t } = useI18n();

const props = defineProps<{
  packId: string;
  /** 相对 pack 根的 HTML 入口。 */
  entry: string;
  /** pack 落盘目录的绝对路径（由扩展页从 list_packs 取得）。 */
  installPath: string;
  title?: string;
}>();

const src = computed(() => {
  const base = props.installPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = props.entry.replace(/^\/+/, "");
  if (!base) return "";
  return convertFileSrc(`${base}/${rel}`);
});
</script>

<template>
  <div class="ext-webview-wrap">
    <div v-if="!src" class="ext-webview-empty">
      {{ t("extensions.webviewUnavailable", { id: packId }) }}
    </div>
    <iframe
      v-else
      class="ext-webview"
      :src="src"
      :title="title ?? packId"
      sandbox="allow-scripts allow-forms"
      referrerpolicy="no-referrer"
    />
  </div>
</template>

<style scoped>
.ext-webview-wrap {
  width: 100%;
}

.ext-webview {
  width: 100%;
  min-height: 520px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  /* 页面底色交给扩展自己的 HTML 决定，宿主不自作主张（深浅色主题都可能）。 */
  background: transparent;
}

.ext-webview-empty {
  padding: var(--fluent-space-lg);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}
</style>
