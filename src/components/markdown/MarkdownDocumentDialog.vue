<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<!--
  通用 Markdown 文档弹窗（ADR 0041）：与知识文档弹窗同阅读体验，
  读取扩展安装包内本机 md；纯渲染，无 vault chip / 解锁交互。
-->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import FluentIcon from "../icons/FluentIcon.vue";
import { renderMarkdownWithLineAnchors } from "../knowledge/docAnchors";
import {
  closeMarkdownDocument,
  markdownDocumentOpen,
  markdownDocumentPackId,
} from "../../state/markdownDocument.ts";
import { sanitizeMarkdownHtml } from "./markdownSanitize.ts";

type PackUsageHandbookDoc = {
  pack_id: string;
  relative_path: string;
  content: string;
};

const { t } = useI18n();

const loading = ref(false);
const loadErrorKey = ref("");
const docTitle = ref("");
const docRelPath = ref("");
const renderedHtml = ref("");

const packIdQuery = computed(() => markdownDocumentPackId.value);

let loadEpoch = 0;

async function loadDoc(): Promise<void> {
  const packId = packIdQuery.value;
  if (!packId) return;
  const epoch = ++loadEpoch;
  loading.value = true;
  loadErrorKey.value = "";
  renderedHtml.value = "";
  docTitle.value = "";
  docRelPath.value = "";
  try {
    const doc = await invoke<PackUsageHandbookDoc>(
      "extension_host_read_pack_usage_handbook",
      { packId },
    );
    if (epoch !== loadEpoch) return;
    docRelPath.value = doc.relative_path;
    const firstHeading = /^#\s+(.+)$/m.exec(doc.content)?.[1]?.trim();
    docTitle.value = firstHeading || t("packUsageHandbook.dialogTitle");
    const rawHtml = renderMarkdownWithLineAnchors(doc.content);
    renderedHtml.value = sanitizeMarkdownHtml(rawHtml);
  } catch {
    if (epoch !== loadEpoch) return;
    loadErrorKey.value = "packUsageHandbook.loadError";
  } finally {
    if (epoch === loadEpoch) loading.value = false;
  }
}

watch(
  () => [markdownDocumentOpen.value, packIdQuery.value] as const,
  ([open]) => {
    if (open) void loadDoc();
    else {
      loadEpoch += 1;
      loading.value = false;
      loadErrorKey.value = "";
      renderedHtml.value = "";
    }
  },
);

function onDocClick(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest?.("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href") ?? "";
  if (/^https?:\/\//i.test(href)) {
    event.preventDefault();
    void openUrl(href);
  }
}
</script>

<template>
  <div
    v-if="markdownDocumentOpen"
    class="knowledge-dialog-backdrop markdown-document-backdrop"
    role="presentation"
  >
    <div
      class="knowledge-dialog fluent-surface markdown-document-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="docTitle || t('packUsageHandbook.dialogTitle')"
    >
      <header class="knowledge-header">
        <FluentIcon name="library" size="sm" class="knowledge-header-icon" />
        <div class="knowledge-header-main">
          <h1 class="knowledge-title">
            {{ docTitle || t("packUsageHandbook.dialogTitle") }}
          </h1>
          <p v-if="docRelPath" class="knowledge-path">{{ docRelPath }}</p>
        </div>
        <button
          type="button"
          class="knowledge-action fluent-control"
          @click="closeMarkdownDocument"
        >
          {{ t("chrome.close") }}
        </button>
      </header>
      <main class="knowledge-body">
        <p v-if="loading" class="knowledge-status">
          {{ t("knowledgeView.loading") }}
        </p>
        <p
          v-else-if="loadErrorKey"
          class="knowledge-status knowledge-status--error"
        >
          {{ t(loadErrorKey) }}
        </p>
        <article
          v-else
          class="knowledge-doc markdown-document-body"
          v-html="renderedHtml"
          @click="onDocClick"
        />
      </main>
    </div>
  </div>
</template>

<style scoped>
/* 复用 KnowledgeDocDialog 的阅读版式（那套规则是 scoped 的，本组件必须自带一份，
   否则弹窗会落到无样式裸排版）。容器尺寸按手册阅读需求单独收窄。 */
.knowledge-dialog-backdrop {
  position: fixed;
  inset: 0;
  /* 面板 1000 之上、解锁确认框 1100 之下。 */
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.knowledge-dialog {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.markdown-document-dialog {
  width: min(52rem, 92vw);
  max-height: min(40rem, 88vh);
}

.knowledge-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid
    var(--fluent-color-stroke-divider);
}

.knowledge-header-icon {
  color: var(--fluent-color-fill-accent);
}

.knowledge-header-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.knowledge-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.knowledge-path {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.knowledge-action {
  flex-shrink: 0;
}

.knowledge-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--fluent-space-lg);
}

.knowledge-status {
  margin: var(--fluent-space-xl) auto;
  max-width: 44rem;
  text-align: center;
  color: var(--fluent-color-text-secondary);
}

.knowledge-status--error {
  color: var(--fluent-color-text-primary);
}

/* markdown 正文（渲染产物为消毒 HTML，深度选择器穿透 v-html）。 */
.knowledge-doc {
  max-width: 52rem;
  margin: 0 auto;
  font-size: var(--fluent-font-size-body);
  line-height: 1.7;
  word-wrap: break-word;
  -webkit-user-select: text;
  user-select: text;
}

.knowledge-doc :deep(h1),
.knowledge-doc :deep(h2),
.knowledge-doc :deep(h3),
.knowledge-doc :deep(h4) {
  margin: 1.4em 0 0.6em;
  line-height: 1.3;
}

.knowledge-doc :deep(h1) {
  font-size: 1.6em;
}

.knowledge-doc :deep(h2) {
  font-size: 1.35em;
}

.knowledge-doc :deep(h3) {
  font-size: 1.15em;
}

.knowledge-doc :deep(p),
.knowledge-doc :deep(ul),
.knowledge-doc :deep(ol),
.knowledge-doc :deep(blockquote),
.knowledge-doc :deep(pre),
.knowledge-doc :deep(table) {
  margin: 0.6em 0;
}

.knowledge-doc :deep(ul),
.knowledge-doc :deep(ol) {
  padding-left: 1.5em;
}

.knowledge-doc :deep(li) {
  margin: 0.2em 0;
}

.knowledge-doc :deep(a) {
  color: var(--fluent-color-fill-accent);
}

.knowledge-doc :deep(blockquote) {
  padding: 0.2em 1em;
  border-left: 3px solid var(--fluent-color-stroke-divider);
  color: var(--fluent-color-text-secondary);
}

.knowledge-doc :deep(code) {
  padding: 0.1em 0.35em;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fluent-color-text-primary) 8%, transparent);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.9em;
}

.knowledge-doc :deep(pre) {
  padding: var(--fluent-space-sm);
  border-radius: var(--fluent-radius-md);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 8%, transparent);
  overflow-x: auto;
}

.knowledge-doc :deep(pre code) {
  padding: 0;
  background: transparent;
}

.knowledge-doc :deep(table) {
  border-collapse: collapse;
}

.knowledge-doc :deep(th),
.knowledge-doc :deep(td) {
  padding: 0.3em 0.7em;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.knowledge-doc :deep(img) {
  max-width: 100%;
}

.knowledge-doc :deep(hr) {
  margin: 1.5em 0;
  border: 0;
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}
</style>