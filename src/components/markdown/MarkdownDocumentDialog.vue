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
.markdown-document-backdrop {
  z-index: 1050;
}

.markdown-document-dialog {
  width: min(52rem, 92vw);
  max-height: min(40rem, 88vh);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.markdown-document-body :deep(pre) {
  overflow-x: auto;
}
</style>