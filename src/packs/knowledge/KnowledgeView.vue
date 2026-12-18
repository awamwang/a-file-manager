<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR-0023 — 知识库 Pack 的扩展分区页面。
 * 按知识管理的功能逻辑自上而下分四段：服务与连接 → 内容与索引（含建库作业）→
 * 保险库 → 检索接入。每段用 PackConfigForm 的 onlyIds 只渲染对应的配置声明，
 * 同一个值只出现一次（状态区不再回显地址/索引根/密钥，建库区只给一行派生摘要）。
 * 检索能力仍由搜索面板的知识源使用；托管时服务地址由 feed 固定（只读）。
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { UnlistenFn } from "@tauri-apps/api/event";
import FluentIcon from "../../components/icons/FluentIcon.vue";
import PackConfigForm from "../../components/extensions/PackConfigForm.vue";
import { configRowsFor, loadConfigValues } from "../../state/extensionConfig";
import {
  KNOWLEDGE_SOURCE_ID_SETTING,
  defaultWorkCopyPath,
  syncBuildJobFromIndexConfig,
  validateBuildJobForm,
} from "./knowledgeBuildJob.ts";
import {
  ensureManagedPack,
  ensureManagedPackOnOpen,
  managedPackJustSpawned,
  restartManagedPack,
  subscribeManagedPackHealth,
} from "../../state/packManagedLifecycle";
import { toastError, toastSuccess } from "../../state/toast";
import {
  rememberSettingsDocument,
  type SettingsDocument,
} from "../../state/settingsHydrate";
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { packUsageHandbookEntryVisible } from "../../state/packUsageHandbookPath.ts";

/** 本页对应的托管记录 id（= pack id）。 */
const KNOWLEDGE_PACK_ID = "awam.knowledge";

/** 建库作业区「真源 / 工作副本」两个路径的持久化 settingKey（pack overlay 登记）。 */
const KNOWLEDGE_BUILD_SOURCE_SETTING = "power.awamKnowledgeBuildSourcePath";
const KNOWLEDGE_BUILD_WORK_COPY_SETTING = "power.awamKnowledgeBuildWorkCopyPath";

defineProps<{ embedded?: boolean }>();

const { t } = useI18n();

type KnowledgeStatus = {
  online: boolean;
  baseUrl: string;
  detail?: string | null;
  vaultConfigured: boolean;
  indexConfigured: boolean;
  indexRoot?: string | null;
  indexDocs?: number | null;
};

const status = ref<KnowledgeStatus | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
/** 连接/索引参数已改但服务未重启 → 提示重启（env 变更不自动重启，见 ADR 0043 后果）。 */
const envDirty = ref(false);
const usageHandbookAvailable = ref(false);
const showUsageHandbookEntry = computed(() =>
  packUsageHandbookEntryVisible(usageHandbookAvailable.value),
);

const buildSourcePath = ref("");
const buildWorkCopyPath = ref("");
const buildSourceId = ref("");
const buildDataRoot = ref("");
/** 设置里实际存的源 id（服务重启后会用它算索引根），与派生 chip 区分。 */
const configuredSourceId = ref("");
const buildJobBusy = ref(false);
const buildJobError = ref<string | null>(null);
const buildJobLog = ref<string | null>(null);
const buildJobResult = ref<BuildJobInvokeResult | null>(null);

/** ADR-0043：源 id / 工作副本由真源派生（只读）；探测判定新建/更新与错配。 */
type SourceProbe = {
  sourceId: string;
  workCopyPath: string;
  status: "new" | "update" | "unknown";
  mismatch: boolean;
  existingId?: string | null;
  existingWorkDir?: string | null;
};
const probeStatus = ref<SourceProbe["status"]>("unknown");
const probeMismatch = ref(false);
const existingId = ref<string | null>(null);
const probing = ref(false);

const buildJobFormValid = computed(
  () => validateBuildJobForm({
    sourcePath: buildSourcePath.value,
    workCopyPath: buildWorkCopyPath.value,
    sourceId: buildSourceId.value,
    dataRoot: buildDataRoot.value,
  }) === null,
);
/** 本 pack 是否声明了给定 id 的配置项（决定对应区块是否渲染）。 */
function declaresConfig(...ids: string[]): boolean {
  const rows = configRowsFor(KNOWLEDGE_PACK_ID);
  return ids.some((id) => rows.some((row) => row.id === id));
}

/** 各功能段是否含可编辑配置：服务连接 / 保险库 / 检索接入。内容与索引（建库作业）始终展示。 */
const hasServiceConfig = computed(() => declaresConfig("service-url", "service-token"));
const hasVaultConfig = computed(() =>
  declaresConfig("secret-script", "secret-agent-token", "secret-id"),
);
const hasSearchConfig = computed(() => declaresConfig("provider-preload"));

const statusText = computed(() => {
  if (!status.value) return "";
  return status.value.online
    ? t("knowledgePage.statusOnline")
    : t("knowledgePage.statusOffline", { detail: status.value.detail ?? "" });
});

/** 在线但索引不可用：未配置索引根 / 服务根与当前设置不一致（env 未生效）/ 根存在却 0 篇。 */
const indexWarning = computed(() => {
  const s = status.value;
  if (!s || !s.online) return null;
  if (!s.indexConfigured || !s.indexRoot) return t("knowledgePage.indexNotConfigured");
  const norm = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const sid = configuredSourceId.value.trim() || buildSourceId.value.trim();
  const expectedRaw = sid ? defaultWorkCopyPath(buildDataRoot.value, sid) : "";
  const actual = norm(s.indexRoot);
  const expected = norm(expectedRaw);
  if (expected && actual && expected !== actual) {
    return t("knowledgePage.indexRootMismatch", { actual: s.indexRoot, expected: expectedRaw });
  }
  if (s.indexDocs === 0) return t("knowledgePage.indexEmpty", { root: s.indexRoot });
  return null;
});

/** 建库区一行派生摘要：源 id 由真源推导，不再要求用户手填。 */
const buildTargetText = computed(() => {
  const id = buildSourceId.value.trim();
  const root = buildDataRoot.value.trim();
  const src = buildSourcePath.value.trim();
  if (!src || !root) return t("knowledgePage.buildJob.targetUnset");
  if (!id) return t("knowledgePage.buildJob.targetPending");
  return t("knowledgePage.buildJob.targetSummary", { dataRoot: root, sourceId: id });
});

/** 新建 / 更新 / 未知徽标文案与配色。 */
const statusLabel = computed(() =>
  t(`knowledgePage.buildJob.status.${probeStatus.value}`),
);
const statusChipClass = computed(() =>
  probeStatus.value === "update"
    ? "fluent-chip--ok"
    : probeStatus.value === "new"
      ? "fluent-chip--status"
      : "",
);

/** 取路径末级名 / 上一级（兼容 \\ 与 /，忽略尾部分隔符）。 */
function pathBase(p: string): string {
  const t = p.trim().replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
  return i >= 0 ? t.slice(i + 1) : t;
}
function pathParent(p: string): string {
  const t = p.trim().replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
  return i > 0 ? t.slice(0, i) : t;
}

/** 数据根末级 == 派生源 id → 工作副本会双重嵌套，几乎必为误填。 */
const dataRootLeafConflict = computed(() => {
  const id = buildSourceId.value.trim();
  const root = buildDataRoot.value.trim();
  if (!id || !root) return false;
  return pathBase(root).toLowerCase() === id.toLowerCase();
});
const suggestedDataRoot = computed(() => pathParent(buildDataRoot.value));

/** 真源目录可手输：输入变化时防抖重派生（仅靠「选择文件夹」触发会漏掉直接键入）。 */
let probeTimer: ReturnType<typeof setTimeout> | null = null;
watch(buildSourcePath, () => {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(() => {
    probeTimer = null;
    void refreshProbe();
  }, 350);
});

/** 更新库时「正式建库」语义不准，按钮文案随新建/更新动态切换。 */
const applyLabel = computed(() =>
  probeStatus.value === "update"
    ? t("knowledgePage.buildJob.applyUpdate")
    : t("knowledgePage.buildJob.apply"),
);

/** 从 km_sync 的「增量计划：新增 N　改动 M　未变 K　源中已删除 L」提取计数。 */
function parseSyncPlan(log: string) {
  const m = log.match(
    /新增\s*(\d+)[\s\u3000]*改动\s*(\d+)[\s\u3000]*未变\s*(\d+)[\s\u3000]*源中已删除\s*(\d+)/,
  );
  if (!m) return null;
  return { added: m[1], changed: m[2], unchanged: m[3], deleted: m[4] };
}

/** 失败时取最像错误的一行（否则末行）作为简短原因。 */
function failureReason(log: string): string {
  const lines = (log || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = [...lines]
    .reverse()
    .find((l) => /error|失败|异常|traceback|exception|not found|拒绝|缺/i.test(l));
  const pick = err ?? lines[lines.length - 1] ?? "";
  return pick.length > 160 ? `${pick.slice(0, 160)}…` : pick;
}

/** 建库结果一行概况：动作词随试运行/新建/更新动态，成功含计数，失败含退出码与简短原因。 */
const buildSummary = computed(() => {
  const r = buildJobResult.value;
  if (!r) return null;
  const action = !r.apply
    ? t("knowledgePage.buildJob.actionDryRun")
    : probeStatus.value === "update"
      ? t("knowledgePage.buildJob.actionUpdate")
      : t("knowledgePage.buildJob.actionBuild");
  if (!r.success) {
    return {
      ok: false,
      text: t("knowledgePage.buildJob.summaryFail", {
        action,
        code: r.exitCode,
        reason: failureReason(r.log),
      }),
    };
  }
  const counts = parseSyncPlan(r.log);
  const detail = counts ? t("knowledgePage.buildJob.summaryCounts", counts) : "";
  return { ok: true, text: `${t("knowledgePage.buildJob.summaryOk", { action })}${detail}` };
});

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

/** 由真源派生源 id / 工作副本，并探测新建·更新·错配（宿主单一来源，前端不自行算 slug）。 */
async function refreshProbe(): Promise<void> {
  const source = buildSourcePath.value.trim();
  if (!source) {
    buildSourceId.value = "";
    buildWorkCopyPath.value = "";
    probeStatus.value = "unknown";
    probeMismatch.value = false;
    existingId.value = null;
    return;
  }
  probing.value = true;
  try {
    const res = await invoke<SourceProbe>("knowledge_source_probe", {
      sourcePath: source,
      dataRoot: buildDataRoot.value.trim(),
    });
    buildSourceId.value = res.sourceId || "";
    buildWorkCopyPath.value = res.workCopyPath || "";
    probeStatus.value = res.status;
    probeMismatch.value = !!res.mismatch;
    existingId.value = res.existingId ?? null;
  } catch {
    // 探测失败不阻断：保留派生为空，建库按钮按校验禁用。
    probeStatus.value = "unknown";
    probeMismatch.value = false;
  } finally {
    probing.value = false;
  }
}

async function loadBuildJobDefaults() {
  try {
    const rows = configRowsFor(KNOWLEDGE_PACK_ID);
    const loaded = await loadConfigValues(rows);
    const synced = syncBuildJobFromIndexConfig(loaded, {
      workCopyPath: buildWorkCopyPath.value,
    });
    // 数据根仍取自索引配置（唯一可编辑处）；源 id / 工作副本改为按真源派生。
    buildDataRoot.value = synced.dataRoot;
    configuredSourceId.value = synced.sourceId;
    const savedSource = String(loaded[KNOWLEDGE_BUILD_SOURCE_SETTING] ?? "").trim();
    if (savedSource) buildSourcePath.value = savedSource;
  } catch {
    /* 索引配置未填时建库区仍可手填真源 */
  }
  await refreshProbe();
}

async function onIndexConfigSaved() {
  await loadBuildJobDefaults();
  await refreshStatus();
  // 数据根/源 id/口令等会注入 sidecar env；服务在跑时改了需重启才生效。
  if (status.value?.online) envDirty.value = true;
}

async function browseFolder(
  target: "source",
  titleKey: string,
): Promise<void> {
  const picked = await open({
    directory: true,
    multiple: false,
    title: t(titleKey),
  });
  const path = typeof picked === "string" ? picked.trim() : "";
  if (!path) return;
  if (target === "source") {
    buildSourcePath.value = path;
    await refreshProbe();
  }
}

/** 保存真源目录，并把派生源 id / 工作副本写回设置（使托管搜索索引根与建库落点对齐）。 */
async function persistBuildPaths() {
  buildJobBusy.value = true;
  try {
    const patch: Record<string, unknown> = {
      [KNOWLEDGE_BUILD_SOURCE_SETTING]: buildSourcePath.value.trim(),
      [KNOWLEDGE_BUILD_WORK_COPY_SETTING]: buildWorkCopyPath.value.trim(),
      [KNOWLEDGE_SOURCE_ID_SETTING]: buildSourceId.value.trim(),
    };
    const doc = await invoke<SettingsDocument>("settings_set", { patch });
    rememberSettingsDocument(doc);
    toastSuccess(t("knowledgePage.buildJob.pathsSaved"));
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    buildJobBusy.value = false;
  }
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
  buildJobResult.value = null;
  try {
    const result = await invoke<BuildJobInvokeResult>("knowledge_build_job_run", {
      sourcePath: buildSourcePath.value.trim(),
      workCopyPath: buildWorkCopyPath.value.trim(),
      sourceId: buildSourceId.value.trim(),
      dataRoot: buildDataRoot.value.trim(),
      apply,
    });
    buildJobLog.value = result.log?.trim() || null;
    buildJobResult.value = result;
    if (!result.success) {
      // 失败概况由 buildSummary 行呈现（含退出码与原因），不再重复弹错误文案。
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
    envDirty.value = false;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** 重启托管知识库服务：stop + ensure，让最新 env（数据根/源 id/口令）生效。 */
async function restartService() {
  busy.value = true;
  error.value = null;
  try {
    await restartManagedPack(KNOWLEDGE_PACK_ID);
    envDirty.value = false;
    toastSuccess(t("knowledgePage.restarted"));
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

// 服务已运行：停掉 AFM 自启实例再拉起，使改过的配置 / env（KM_* ）生效。
async function restart() {
  busy.value = true;
  error.value = null;
  try {
    await restartManagedPack(KNOWLEDGE_PACK_ID);
    toastSuccess(t("common.restarted"));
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
    // 打开页面即主动连接启动（离线/未启动时）；失败交给后端守护退避重试。
    try {
      await ensureManagedPackOnOpen(KNOWLEDGE_PACK_ID);
    } catch {
      /* 守护会继续重试，状态区仍按实时探活展示 */
    }
    await refreshStatus();
    await refreshUsageHandbookProbe();
    await loadBuildJobDefaults();
  })();
});

onUnmounted(() => {
  unlisten?.();
  unlisten = null;
  if (probeTimer) {
    clearTimeout(probeTimer);
    probeTimer = null;
  }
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

    <!-- 1. 服务与连接：运行态 + 启停 + 连接参数（地址/口令）。配置值只在此出现一次。 -->
    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">
          <span class="fluent-icon-wash"><FluentIcon name="library" size="md" /></span>
          <span class="section-title-text">{{ t("knowledgePage.sectionService") }}</span>
        </h2>
        <div class="actions">
          <button
            v-if="status?.online"
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="busy"
            @click="restart"
          >
            {{ busy ? t("common.restarting") : t("common.restart") }}
          </button>
          <button
            v-else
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
        class="fluent-banner status-banner"
        :class="status.online ? 'fluent-banner--success' : 'fluent-banner--warning'"
      >
        <span
          class="fluent-chip fluent-chip--status status-chip"
          :class="status.online ? 'fluent-chip--ok' : 'fluent-chip--down'"
          >{{ status.online ? t("common.yes") : t("common.no") }}</span
        >
        <p class="banner-text">{{ statusText }}</p>
      </div>
      <p v-else class="fluent-banner">{{ t("common.loading") }}</p>

      <p v-if="indexWarning" class="fluent-banner fluent-banner--warning">{{ indexWarning }}</p>
      <p v-if="envDirty" class="fluent-banner fluent-banner--warning">
        {{ t("knowledgePage.configChangedRestart") }}
      </p>

      <p v-if="error" class="error-text">{{ error }}</p>

      <PackConfigForm
        v-if="hasServiceConfig"
        pack-id="awam.knowledge"
        :only-ids="['service-url', 'service-token']"
        @saved="onIndexConfigSaved"
      />
    </div>

    <!-- 2. 内容与索引：数据根 / 源 id（可编辑配置）+ 建库作业（真源→工作副本→索引）。 -->
    <div class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="folderOpen" size="md" /></span>
        <span class="section-title-text">{{ t("knowledgePage.sectionContent") }}</span>
      </h2>
      <p class="fluent-page-meta">{{ t("knowledgePage.sectionContentMeta") }}</p>

      <PackConfigForm
        pack-id="awam.knowledge"
        :only-ids="['data-root']"
        @saved="onIndexConfigSaved"
      />

      <h3 class="sub-section-title">{{ t("knowledgePage.buildJob.heading") }}</h3>
      <p class="fluent-page-meta">{{ t("knowledgePage.buildJob.meta") }}</p>
      <p class="build-target">{{ buildTargetText }}</p>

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

      <label class="field-label">{{ t("knowledgePage.buildJob.derivedHeading") }}</label>
      <div class="derived-row">
        <span class="fluent-chip fluent-chip--status" :class="statusChipClass">{{ statusLabel }}</span>
        <span class="derived-item">
          <span class="derived-key">{{ t("knowledgePage.buildJob.sourceIdLabel") }}</span>
          <code class="derived-value">{{ buildSourceId || "—" }}</code>
        </span>
        <span class="derived-item">
          <span class="derived-key">{{ t("knowledgePage.buildJob.workCopyLabel") }}</span>
          <code class="derived-value">{{ buildWorkCopyPath || "—" }}</code>
        </span>
      </div>
      <p class="derived-hint">{{ t("knowledgePage.buildJob.workCopyHint") }}</p>
      <p v-if="buildSourceId && buildDataRoot" class="derived-example">
        {{ t("knowledgePage.buildJob.workCopyExample", {
          dataRoot: buildDataRoot, sourceId: buildSourceId, workCopy: buildWorkCopyPath,
        }) }}
      </p>
      <p v-if="dataRootLeafConflict" class="fluent-banner fluent-banner--warning build-note">
        {{ t("knowledgePage.buildJob.dataRootConflict", {
          id: buildSourceId, parent: suggestedDataRoot,
        }) }}
      </p>
      <p v-if="probing" class="fluent-page-meta">{{ t("knowledgePage.buildJob.probing") }}</p>
      <p v-if="probeMismatch" class="fluent-banner fluent-banner--warning build-note">
        {{ t("knowledgePage.buildJob.mismatchWarning", { id: existingId || "" }) }}
      </p>

        <div class="actions">
          <button
            v-if="status?.online"
            class="fluent-control"
            type="button"
            :disabled="busy"
            @click="restartService"
          >
            {{ busy ? t("knowledgePage.restarting") : t("knowledgePage.restart") }}
          </button>
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="busy"
            @click="startOrAttach"
          >
            {{ busy ? t("knowledgePage.startingNow") : t("knowledgePage.start") }}
          </button>
        <button
          class="fluent-control fluent-control--accent"
          type="button"
          :disabled="buildJobBusy || !buildJobFormValid"
          @click="runBuildJob(true)"
        >
          {{ buildJobBusy ? t("knowledgePage.buildJob.running") : applyLabel }}
        </button>
        <button
          class="fluent-control action-icon"
          type="button"
          :disabled="buildJobBusy"
          :title="t('knowledgePage.buildJob.savePathsHint')"
          @click="persistBuildPaths"
        >
          <FluentIcon name="save" size="sm" />
          <span class="action-icon-label">{{ t("knowledgePage.buildJob.savePaths") }}</span>
        </button>
      </div>

      <p
        v-if="buildSummary"
        class="build-summary"
        :class="buildSummary.ok ? 'fluent-status-text--ok' : 'fluent-status-text--down'"
      >
        {{ buildSummary.text }}
      </p>
      <pre v-if="buildJobLog" class="job-log">{{ buildJobLog }}</pre>
      <p v-if="buildJobError" class="error-text">{{ buildJobError }}</p>
    </div>

    <!-- 3. 保险库：加密内容的访问通道。 -->
    <div v-if="hasVaultConfig" class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="lock" size="md" /></span>
        <span class="section-title-text">{{ t("knowledgePage.sectionVault") }}</span>
      </h2>
      <p class="fluent-page-meta">{{ t("knowledgePage.sectionVaultMeta") }}</p>
      <PackConfigForm
        pack-id="awam.knowledge"
        :only-ids="['secret-script', 'secret-agent-token', 'secret-id']"
        @saved="onIndexConfigSaved"
      />
    </div>

    <!-- 4. 检索接入：AFM 搜索面板如何消费本服务。 -->
    <div v-if="hasSearchConfig" class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="search" size="md" /></span>
        <span class="section-title-text">{{ t("knowledgePage.sectionSearch") }}</span>
      </h2>
      <p class="fluent-page-meta">{{ t("knowledgePage.sectionSearchMeta") }}</p>
      <PackConfigForm
        pack-id="awam.knowledge"
        :only-ids="['provider-preload']"
        @saved="onIndexConfigSaved"
      />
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

.sub-section-title {
  margin: var(--fluent-space-sm) 0 0;
  font-size: var(--fluent-font-size-body);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-primary);
}

.build-target {
  margin: 0;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  background: var(--fluent-color-fill-subtle);
  border-radius: var(--fluent-radius-sm);
  overflow-wrap: anywhere;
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

.status-banner {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  min-width: 0;
}

.status-chip {
  flex: 0 0 auto;
  white-space: nowrap;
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

.build-summary {
  margin: 0;
  font-size: var(--fluent-font-size-body);
  font-weight: var(--fluent-font-weight-semibold);
  overflow-wrap: anywhere;
}

.derived-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  background: var(--fluent-color-fill-subtle);
  border-radius: var(--fluent-radius-sm);
}

.derived-item {
  display: inline-flex;
  align-items: baseline;
  gap: var(--fluent-space-xs);
  min-width: 0;
}

.derived-key {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  white-space: nowrap;
}

.derived-value {
  font-family: var(--fluent-font-family-mono, ui-monospace, monospace);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-primary);
  overflow-wrap: anywhere;
}

.derived-hint {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.derived-example {
  margin: 0;
  padding: var(--fluent-space-xs) var(--fluent-space-md);
  font-family: var(--fluent-font-family-mono, ui-monospace, monospace);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  background: var(--fluent-color-fill-subtle);
  border-radius: var(--fluent-radius-sm);
  overflow-wrap: anywhere;
}

.build-note {
  margin: 0;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  font-size: var(--fluent-font-size-caption);
  overflow-wrap: anywhere;
}
</style>