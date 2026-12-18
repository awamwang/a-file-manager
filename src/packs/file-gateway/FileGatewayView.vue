<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR 0037 — 文件网关扩展的自带页面（在沙箱 iframe 内运行）。
 *
 * 与 tool-runtime / knowledge 页面结构一致，但网关没有专属状态命令：托管状态来自
 * `managed_dependency_list` 的 health，地址来自配置声明（托管时只读）。
 * 页面里所有宿主能力都经 `afm` 桥（`@tauri-apps/api/core` 在构建期被替换）。
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import FluentIcon from "../../components/icons/FluentIcon.vue";
import PackConfigForm from "../../components/extensions/PackConfigForm.vue";
import { configRowsFor } from "../../state/extensionConfig";
import {
  ensureManagedPack,
  ensureManagedPackOnOpen,
  listManagedPackRecord,
  restartManagedPack,
  subscribeManagedPackHealth,
  type ManagedPackRecord,
} from "../../state/packManagedLifecycle";
import { toastSuccess } from "../../state/toast";
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { packUsageHandbookEntryVisible } from "../../state/packUsageHandbookPath.ts";

const PACK_ID = "awam.file-gateway";

defineProps<{ embedded?: boolean }>();

const { t } = useI18n();

const record = ref<ManagedPackRecord | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const hasConfig = computed(() => configRowsFor(PACK_ID).length > 0);
const usageHandbookAvailable = ref(false);
const showUsageHandbookEntry = computed(() =>
  packUsageHandbookEntryVisible(usageHandbookAvailable.value),
);

const online = computed(() => record.value?.health === "healthy");
const managed = computed(() => record.value?.mode === "managed");
const serviceUrl = computed(() => record.value?.baseUrl || "—");

async function loadManaged(): Promise<void> {
  try {
    record.value = await listManagedPackRecord(PACK_ID);
    error.value = null;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function startOrAttach(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    record.value = await ensureManagedPack(PACK_ID);
    toastSuccess(t("fileGatewayPage.started"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

// 服务已在运行：按钮改为「重启」——停掉 AFM 自启的进程再拉起，使改过的配置 / env 生效。
async function restart(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    record.value = await restartManagedPack(PACK_ID);
    toastSuccess(t("common.restarted"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

let unlisten: UnlistenFn | null = null;

onMounted(() => {
  void (async () => {
    unlisten = await subscribeManagedPackHealth(PACK_ID, () => {
      void loadManaged();
    }, "any");
    await loadManaged();
    // 打开页面即主动连接启动（离线/未启动时）；失败交给后端守护退避重试。
    try {
      await ensureManagedPackOnOpen(PACK_ID);
    } catch {
      /* 守护会继续重试，下方重读呈现当前记录 */
    }
    await loadManaged();
    await refreshUsageHandbookProbe();
  })();
});

async function refreshUsageHandbookProbe() {
  try {
    usageHandbookAvailable.value = await invoke<boolean>(
      "extension_host_pack_usage_handbook_available",
      { packId: PACK_ID },
    );
  } catch {
    usageHandbookAvailable.value = false;
  }
}

function openUsageHandbook() {
  openPackUsageHandbook(PACK_ID);
}

onUnmounted(() => {
  unlisten?.();
  unlisten = null;
});
</script>

<template>
  <section class="fluent-page gateway" :class="{ 'fluent-page--embedded': embedded }">
    <header v-if="!embedded" class="fluent-page-header">
      <div class="page-head-row">
        <div>
          <h1 class="fluent-page-title">{{ t("fileGatewayPage.title") }}</h1>
          <p class="fluent-page-meta">{{ t("fileGatewayPage.meta") }}</p>
        </div>
        <button
          v-if="showUsageHandbookEntry"
          type="button"
          class="fluent-control"
          @click="openUsageHandbook"
        >
          {{ t("fileGatewayPage.openUsageHandbook") }}
        </button>
      </div>
    </header>

    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">
          <span class="fluent-icon-wash"><FluentIcon name="cloud" size="md" /></span>
          <span class="section-title-text">{{ t("fileGatewayPage.service") }}</span>
        </h2>
        <div class="actions">
          <button
            v-if="online"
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
            {{ busy ? t("fileGatewayPage.startingNow") : t("fileGatewayPage.start") }}
          </button>
          <button
            class="fluent-control action-icon"
            type="button"
            :disabled="busy"
            :title="t('common.refresh')"
            :aria-label="t('common.refresh')"
            @click="loadManaged"
          >
            <FluentIcon name="refresh" size="sm" />
            <span class="action-icon-label">{{ t("common.refresh") }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="record"
        class="fluent-banner status-banner"
        :class="online ? 'fluent-banner--success' : 'fluent-banner--warning'"
      >
        <span
          class="fluent-chip fluent-chip--status status-chip"
          :class="online ? 'fluent-chip--ok' : 'fluent-chip--down'"
        >
          {{ online ? t("common.yes") : t("common.no") }}
        </span>
        <p class="banner-text">
          {{ online ? t("fileGatewayPage.statusOnline") : t("fileGatewayPage.statusOffline") }}
        </p>
      </div>
      <p v-else class="fluent-banner">{{ t("common.loading") }}</p>

      <div class="kv">
        <span class="kv-key">{{ t("fileGatewayPage.serviceUrl") }}</span>
        <span class="kv-value">{{ serviceUrl }}</span>
      </div>
      <p v-if="managed" class="fluent-page-meta">{{ t("fileGatewayPage.managedHint") }}</p>

      <p v-if="error" class="error-text">{{ error }}</p>
    </div>

    <div v-if="hasConfig" class="fluent-surface card">
      <h2 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="settings" size="md" /></span>
        <span class="section-title-text">{{ t("fileGatewayPage.configHeading") }}</span>
      </h2>
      <PackConfigForm :pack-id="PACK_ID" @saved="loadManaged" />
    </div>
  </section>
</template>

<style scoped>
.fluent-page--embedded {
  padding: 0;
}

.gateway {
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
</style>
