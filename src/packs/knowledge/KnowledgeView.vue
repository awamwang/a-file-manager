<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR-0023 — 知识库 Pack 的扩展分区页面。
 * 只做「服务状态 + 托管启动 + 关键运行参数呈现」，检索能力仍由搜索面板的知识源使用。
 * 托管时服务地址由 feed 固定（只读），凭据类配置统一在「服务配置」页维护。
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { UnlistenFn } from "@tauri-apps/api/event";
import FluentIcon from "../../components/icons/FluentIcon.vue";
import PackConfigForm from "../../components/extensions/PackConfigForm.vue";
import { configRowsFor, loadConfigValues } from "../../state/extensionConfig";
import { validateBuildJobForm } from "./knowledgeBuildJob.ts";
import {
  ensureManagedPack,
  listManagedPackRecord,
  managedPackJustSpawned,
  subscribeManagedPackHealth,
} from "../../state/packManagedLifecycle";
import { toastSuccess } from "../../state/toast";
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { packUsageHandbookEntryVisible } from "../../state/packUsageHandbookPath.ts";

/** 本页对应的托管记录 id（= pack id）。 */
const KNOWLEDGE_PACK_ID = "awam.knowledge";

defineProps<{ embedded?: boolean }>();

const { t } = useI18n();

type KnowledgeStatus = {
  online: boolean;
  baseUrl: string;
  detail?: string | null;
  vaultConfigured: boolean;
  indexConfigured: boolean;
  indexRoot?: string | null;
};

const status = ref<KnowledgeStatus | null>(null);
const managed = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const usageHandbookAvailable = ref(false);
const showUsageHandbookEntry = computed(() =>
  packUsageHandbookEntryVisible(usageHandbookAvailable.value),
);

const buildSourcePath = ref("");
const buildWorkCopyPath = ref("");
const buildSourceId = ref("");
const buildDataRoot = ref("");
const buildJobBusy = ref(false);
const buildJobError = ref<string | null>(null);
const buildJobLog = ref<string | null>(null);

const buildJobFormValid = computed(
  () => validateBuildJobForm({
    sourcePath: buildSourcePath.value,
    workCopyPath: buildWorkCopyPath.value,
    sourceId: buildSourceId.value,
    dataRoot: buildDataRoot.value,
  }) === null,
);
/** 本 pack 是否声明了配置项（没有则不渲染配置区块）。 */
const hasConfig = computed(() => configRowsFor(KNOWLEDGE_PACK_ID).length > 0);

const statusText = computed(() => {
  if (!status.value) return "";
  return status.value.online
    ? t("knowledgePage.statusOnline")
    : t("knowledgePage.statusOffline", { detail: status.value.detail ?? "" });
});

const indexText = computed(() => {
  if (!status.value?.indexConfigured) return t("knowledgePage.indexNotConfigured");
  return status.value.indexRoot ?? t("knowledgePage.indexConfigured");
});

const vaultText = computed(() =>
  status.value?.vaultConfigured
    ? t("knowledgePage.vaultConfigured")
    : t("knowledgePage.vaultNotConfigured"),
);

async function loadManaged() {
  try {
    const rec = await listManagedPackRecord(KNOWLEDGE_PACK_ID);
    managed.value = rec?.mode === "managed";
  } catch {
    managed.value = false;
  }
}

async function refreshStatus() {
  try {
    status.value = await invoke<KnowledgeStatus>("knowledge_service_status");
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function refreshUsageHandbookProbe() {
  try {
    usageHandbookAvailable.value = await invoke<boolean>(
      "extension_host_pack_usage_handbook_available",
      { packId: KNOWLEDGE_PACK_ID },
    );
  } catch {
    usageHandbookAvailable.value = false;
  }
}

function openUsageHandbook() {
  openPackUsageHandbook(KNOWLEDGE_PACK_ID);
}

async function loadBuildJobDefaults() {
  try {
    const rows = configRowsFor(KNOWLEDGE_PACK_ID);
    const loaded = await loadConfigValues(rows);
    buildSourceId.value = String(loaded["power.awamKnowledgeSourceId"] ?? "").trim();
    buildDataRoot.value = String(loaded["power.awamKnowledgeDataRoot"] ?? "").trim();
    if (buildDataRoot.value && buildSourceId.value && !buildWorkCopyPath.value.trim()) {
      const root = buildDataRoot.value.replace(/[/\\]+$/, "");
      buildWorkCopyPath.value = `${root}/${buildSourceId.value}`;
    }
  } catch {
    /* 索引配置未填时建库区仍可手填 */
  }
}

async function browseFolder(
  target: "source" | "workCopy" | "dataRoot",
  titleKey: string,
): Promise<void> {
  const picked = await open({
    directory: true,
    multiple: false,
    title: t(titleKey),
  });
  const path = typeof picked === "string" ? picked.trim() : "";
  if (!path) return;
  if (target === "source") buildSourcePath.value = path;
  else if (target === "workCopy") buildWorkCopyPath.value = path;
  else buildDataRoot.value = path;
}

type BuildJobInvokeResult = {
  success: boolean;
  apply: boolean;
  exitCode: number;
  log: string;
};

async function runBuildJob(apply: boolean) {
  const code = validateBuildJobForm({
    sourcePath: buildSourcePath.value,
    workCopyPath: buildWorkCopyPath.value,
    sourceId: buildSourceId.value,
    dataRoot: buildDataRoot.value,
  });
  if (code) {
    buildJobError.value = t(`knowledgePage.buildJob.${code}`);
    return;
  }
  buildJobBusy.value = true;
  buildJobError.value = null;
  try {
    const result = await invoke<BuildJobInvokeResult>("knowledge_build_job_run", {
      sourcePath: buildSourcePath.value.trim(),
      workCopyPath: buildWorkCopyPath.value.trim(),
      sourceId: buildSourceId.value.trim(),
      dataRoot: buildDataRoot.value.trim(),
      apply,
    });
    buildJobLog.value = result.log?.trim() || null;
    if (!result.success) {
      buildJobError.value = t("knowledgePage.buildJob.failed", { code: result.exitCode });
    } else if (apply) {
      toastSuccess(t("knowledgePage.buildJob.applyOk"));
      await refreshStatus();
    } else {
      toastSuccess(t("knowledgePage.buildJob.dryRunOk"));
    }
  } catch (err) {
    buildJobError.value = err instanceof Error ? err.message : String(err);
    buildJobLog.value = null;
  } finally {
    buildJobBusy.value = false;
  }
}

async function startOrAttach() {
  busy.value = true;
  error.value = null;
  try {
    const record = await ensureManagedPack(KNOWLEDGE_PACK_ID);
    if (managedPackJustSpawned(record)) {
      toastSuccess(t("knowledgePage.starting"));
    } else {
      toastSuccess(t("knowledgePage.started"));
    }
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

let unlisten: UnlistenFn | null = null;

onMounted(() => {
  void subscribeManagedPackHealth(KNOWLEDGE_PACK_ID, () => {
    void refreshStatus();
  }).then((fn) => {
    unlisten = fn;
  });
  void (async () => {
    await loadManaged();
    await refreshStatus();
    await refreshUsageHandbookProbe();
    await loadBuildJobDefaults();
  })();
});

onUnmounted(() => {
  unlisten?.();
  unlisten = null;
});
</script>

<template>
  <section class="fluent-page knowledge" :class="{ 'fluent-page--embedded': embedded }">
    <header v-if="!embedded" class="fluent-page-header">
      <div class="page-head-row">
        <div>
          <h1 class="fluent-page-title">{{ t("knowledgePage.title") }}</h1>
          <p class="fluent-page-meta">{{ t("knowledgePage.meta") }}</p>
        </div>
        <button
          v-if="showUsageHandbookEntry"
          type="button"
          class="fluent-control"
          @click="openUsageHandbook"
        >
          {{ t("knowledgePage.openUsageHandbook") }}
        </button>
      </div>
    </header>

    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">
          <span class="fluent-icon-wash"><FluentIcon name="library" size="md" /></span>
          <span class="section-title-text">{{ t("knowledgePage.service") }}</span>
        </h2>
        <div class="actions">
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="busy"
            @click="startOrAttach"
          >
            {{ busy ? t("knowledgePage.startingNow") : t("knowledgePage.start") }}
          </button>
          <button
            class="fluent-control action-icon"
            type="button"
            :disabled="busy"
            :title="t('common.refresh')"
            :aria-label="t('common.refresh')"
            @click="refreshStatus"
          >
            <FluentIcon name="refresh" size="sm" />
            <span class="action-icon-label">{{ t("common.refresh") }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="status"
        class="fluent-banner"
        :class="status.online ? 'fluent-banner--success' : 'fluent-banner--warning'"
      >
        <span
          class="fluent-chip"
          :class="status.online ? 'fluent-chip--ok' : 'fluent-chip--down'"
          >{{ status.online ? t("common.yes") : t("common.no") }}</span
        >
        <p class="banner-text">{{ statusText }}</p>
      </div>
      <p v-else class="fluent-banner">{{ t("common.loading") }}</p>

      <div class="kv">
        <span class="kv-key">{{ t("knowledgePage.serviceUrl") }}</span>
        <span class="kv-value">{{ status?.baseUrl ?? "—" }}</span>
      </div>
      <p v-if="managed" class="fluent-page-meta">{{ t("knowledgePage.managedHint") }}</p>

      <div class="kv">
        <span class="kv-key">{{ t("knowledgePage.index") }}</span>
        <span class="kv-value">{{ indexText }}</span>
      </div>
      <div class="kv">
        <span class="kv-key">{{ t("knowledgePage.vault") }}</span>
        <span class="kv-value">{{ vaultText }}</span>
      </div>

      <p v-if="error" class="error-text">{{ error }}</p>
    </div>

    <div class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="folderOpen" size="md" /></span>
        <span class="section-title-text">{{ t("knowledgePage.buildJob.heading") }}</span>
      </h2>
      <p class="fluent-page-meta">{{ t("knowledgePage.buildJob.meta") }}</p>

      <label class="field-label" for="build-source-id">{{ t("knowledgePage.buildJob.sourceId") }}</label>
      <input
        id="build-source-id"
        v-model="buildSourceId"
        class="fluent-control field-input"
        type="text"
        spellcheck="false"
        autocomplete="off"
      />

      <label class="field-label" for="build-data-root">{{ t("knowledgePage.buildJob.dataRoot") }}</label>
      <div class="field-row">
        <input
          id="build-data-root"
          v-model="buildDataRoot"
          class="fluent-control field-input field-input--folder"
          type="text"
          spellcheck="false"
          autocomplete="off"
        />
        <button
          class="fluent-control"
          type="button"
          :disabled="buildJobBusy"
          @click="browseFolder('dataRoot', 'knowledgePage.buildJob.dataRoot')"
        >
          {{ t("settings.extensions.browseFolder") }}
        </button>
      </div>

      <label class="field-label" for="build-source-path">{{ t("knowledgePage.buildJob.sourcePath") }}</label>
      <div class="field-row">
        <input
          id="build-source-path"
          v-model="buildSourcePath"
          class="fluent-control field-input field-input--folder"
          type="text"
          spellcheck="false"
          autocomplete="off"
        />
        <button
          class="fluent-control"
          type="button"
          :disabled="buildJobBusy"
          @click="browseFolder('source', 'knowledgePage.buildJob.sourcePath')"
        >
          {{ t("settings.extensions.browseFolder") }}
        </button>
      </div>

      <label class="field-label" for="build-work-copy">{{ t("knowledgePage.buildJob.workCopyPath") }}</label>
      <div class="field-row">
        <input
          id="build-work-copy"
          v-model="buildWorkCopyPath"
          class="fluent-control field-input field-input--folder"
          type="text"
          spellcheck="false"
          autocomplete="off"
        />
        <button
          class="fluent-control"
          type="button"
          :disabled="buildJobBusy"
          @click="browseFolder('workCopy', 'knowledgePage.buildJob.workCopyPath')"
        >
          {{ t("settings.extensions.browseFolder") }}
        </button>
      </div>

      <div class="actions">
        <button
          class="fluent-control"
          type="button"
          :disabled="buildJobBusy || !buildJobFormValid"
          @click="runBuildJob(false)"
        >
          {{ buildJobBusy ? t("knowledgePage.buildJob.running") : t("knowledgePage.buildJob.dryRun") }}
        </button>
        <button
          class="fluent-control fluent-control--accent"
          type="button"
          :disabled="buildJobBusy || !buildJobFormValid"
          @click="runBuildJob(true)"
        >
          {{ buildJobBusy ? t("knowledgePage.buildJob.running") : t("knowledgePage.buildJob.apply") }}
        </button>
      </div>

      <pre v-if="buildJobLog" class="job-log">{{ buildJobLog }}</pre>
      <p v-if="buildJobError" class="error-text">{{ buildJobError }}</p>
    </div>

    <div v-if="hasConfig" class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="settings" size="md" /></span>
        <span class="section-title-text">{{ t("knowledgePage.configHeading") }}</span>
      </h2>
      <PackConfigForm pack-id="awam.knowledge" @saved="refreshStatus" />
    </div>
  </section>
</template>

<style scoped>
.fluent-page--embedded {
  padding: 0;
}

.knowledge {
  gap: var(--fluent-space-lg);
  min-width: 0;
}

.page-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--fluent-space-md);
}

.card {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
  min-width: 0;
}

.row-head {
  display: flex;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  flex-wrap: wrap;
  align-items: center;
}

.section-title {
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  font-size: var(--fluent-font-size-subtitle);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
  align-items: center;
}

.action-icon {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
}

.banner-text {
  margin: 0;
  min-width: 0;
  word-break: break-word;
}

.kv {
  display: flex;
  gap: var(--fluent-space-md);
  align-items: baseline;
  min-width: 0;
}

.kv-key {
  flex: 0 0 auto;
  color: var(--fluent-color-text-secondary);
}

.kv-value {
  min-width: 0;
  word-break: break-all;
}

.error-text {
  margin: 0;
  color: var(--fluent-color-text-critical);
  word-break: break-word;
}

.field-label {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.field-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.field-input--folder {
  flex: 1 1 auto;
}

.field-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
  align-items: center;
}

.job-log {
  margin: 0;
  padding: var(--fluent-space-md);
  max-height: 16rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--fluent-font-family-mono, ui-monospace, monospace);
  font-size: var(--fluent-font-size-caption);
  background: var(--fluent-color-fill-subtle);
  border-radius: var(--fluent-radius-md);
}
</style>