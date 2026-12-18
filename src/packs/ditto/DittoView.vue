<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Ditto 扩展的自带页面（ADR 0037/0038/0039）。
 * 页面只通过宿主 Webview 桥读取 AI 目录，写库交给扩展自己的回环服务。
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { openConfirmDialog } from "../../state/confirmDialog";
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
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { toastSuccess } from "../../state/toast";
import { packUsageHandbookEntryVisible } from "../../state/packUsageHandbookPath.ts";
import type { SkillsLibraryStatus } from "../../ai/types";

const PACK_ID = "awam.ditto";
const TOKEN_KEY = "power.awamDittoServiceToken";

defineProps<{ embedded?: boolean }>();

const { t } = useI18n();

type SkillItem = { name: string; path: string };
type Backup = { name: string; path: string; size: number; modifiedAt: string };
type Status = {
  dbPath: string;
  dbExists: boolean;
  dbSize: number;
  dittoRunning: boolean;
  managedCount: number;
  backups: Backup[];
};
type SyncResult = { added: number; updated: number; backup: string | null; total: number };

const record = ref<ManagedPackRecord | null>(null);
const skills = ref<SkillItem[]>([]);
const status = ref<Status | null>(null);
const token = ref("");
const busy = ref(false);
const busyBackup = ref(false);
const error = ref("");
const notice = ref("");
const backupsOpen = ref(false);

const online = computed(() => record.value?.health === "healthy");
const serviceUrl = computed(() => record.value?.baseUrl || "—");
const actionLabel = computed(() =>
  status.value?.managedCount ? t("dittoPage.actionUpdate") : t("dittoPage.actionAdd"),
);
const backupCount = computed(() => status.value?.backups.length ?? 0);
/** 本 pack 是否声明了配置项（没有则不渲染配置区块）。 */
const hasConfig = computed(() => configRowsFor(PACK_ID).length > 0);
const usageHandbookAvailable = ref(false);
const showUsageHandbookEntry = computed(() =>
  packUsageHandbookEntryVisible(usageHandbookAvailable.value),
);

async function refreshUsageHandbookProbe(): Promise<void> {
  try {
    usageHandbookAvailable.value = await invoke<boolean>(
      "extension_host_pack_usage_handbook_available",
      { packId: PACK_ID },
    );
  } catch {
    usageHandbookAvailable.value = false;
  }
}

function openUsageHandbook(): void {
  openPackUsageHandbook(PACK_ID);
}

async function loadToken(): Promise<void> {
  const doc = await invoke<{ values: Record<string, unknown> }>("settings_get");
  token.value = String(doc.values[TOKEN_KEY] ?? "");
}

async function loadManaged(): Promise<void> {
  record.value = await listManagedPackRecord(PACK_ID);
}

async function loadSkills(): Promise<void> {
  const library = await invoke<SkillsLibraryStatus>("ai_skills_library_get");
  skills.value = (library.skills ?? [])
    .map((item) => ({ name: item.name, path: item.path }))
    .filter((item) => Boolean(item.name && item.path));
}

async function serviceFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const base = serviceUrl.value.replace(/\/$/, "");
  if (base === "—") throw new Error(t("dittoPage.errServiceDown"));
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (token.value) headers.set("X-AFM-Token", token.value);
  const response = await fetch(base + path, { ...init, headers });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || t("dittoPage.errHttpStatus", { status: response.status }));
  return data;
}

async function refreshStatus(): Promise<void> {
  status.value = await serviceFetch<Status>("/status");
}

async function refreshAll(): Promise<void> {
  error.value = "";
  try {
    await Promise.all([loadManaged(), loadSkills(), refreshStatus()]);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function ensureService(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    record.value = await ensureManagedPack(PACK_ID);
    await refreshAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

// 服务已运行：停掉 AFM 自启实例再拉起，使改过的配置 / env 生效。
async function restartService(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    await restartManagedPack(PACK_ID);
    toastSuccess(t("common.restarted"));
    await refreshAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/**
 * 点击「添加 / 更新」前实时复查 Ditto 是否在运行，修掉「关掉了 Ditto 却仍提示正在运行」
 * 的旧快照问题（按用户选择：不做周期轮询，只在动作触发时查一次）。返回 false 表示 Ditto
 * 仍在运行并已置错误。
 */
async function ensureDittoIdle(): Promise<boolean> {
  await refreshStatus();
  if (status.value?.dittoRunning) {
    error.value = t("dittoPage.errDittoRunning");
    return false;
  }
  return true;
}

async function runSync(list: SkillItem[]): Promise<void> {
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    if (!(await ensureDittoIdle())) return;
    const result = await serviceFetch<SyncResult>("/sync", {
      method: "POST",
      body: JSON.stringify({ skills: list }),
    });
    notice.value =
      result.added === 0 && result.updated === 0
        ? t("dittoPage.syncNoChange", { total: result.total })
        : t("dittoPage.syncNotice", {
            added: result.added,
            updated: result.updated,
            total: result.total,
          });
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

/** 全量：把面板列出的所有 Skill 路径写入 Ditto。 */
async function addOrUpdate(): Promise<void> {
  if (busy.value) return;
  await runSync(skills.value);
}

/** 单条：只把一个 Skill 路径写入 Ditto（幂等，已存在则为更新）。 */
async function addOne(skill: SkillItem): Promise<void> {
  if (busy.value) return;
  await runSync([skill]);
}

function onBackupToggle(event: Event): void {
  backupsOpen.value = (event.target as HTMLDetailsElement).open;
}

async function clearBackups(names?: string[]): Promise<void> {
  const all = status.value?.backups ?? [];
  const targets = names ? all.filter((b) => names.includes(b.name)) : all;
  if (!targets.length) return;
  const summary = targets
    .map((b) => `${b.name}（${(b.size / 1024 / 1024).toFixed(2)} MB）`)
    .join("\n");
  const result = await openConfirmDialog({
    title: targets.length === 1 ? t("dittoPage.clearTitleOne") : t("dittoPage.clearTitleAll"),
    message: t("dittoPage.clearMessage", { summary }),
    confirmLabel: t("dittoPage.moveToRecycle"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!result.confirmed) return;
  busyBackup.value = true;
  error.value = "";
  try {
    await serviceFetch<{ removed: string[] }>("/backups/clear", {
      method: "POST",
      body: JSON.stringify(names ? { names } : {}),
    });
    notice.value = t("dittoPage.clearedNotice", { count: targets.length });
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busyBackup.value = false;
  }
}

let unlisten: UnlistenFn | null = null;

onMounted(() => {
  void subscribeManagedPackHealth(PACK_ID, () => {
    void refreshAll();
  }).then((fn) => {
    unlisten = fn;
  });
  void (async () => {
    try {
      await loadToken();
    } catch {
      token.value = "";
    }
    // 打开页面即主动连接启动（离线/未启动时）；失败交给后端守护退避重试。
    try {
      await ensureManagedPackOnOpen(PACK_ID);
    } catch {
      /* 守护会继续重试，refreshAll 呈现当前实际状态 */
    }
    await refreshAll();
    await refreshUsageHandbookProbe();
  })();
});

onUnmounted(() => {
  unlisten?.();
  unlisten = null;
});
</script>

<template>
  <section class="fluent-page ditto" :class="{ 'fluent-page--embedded': embedded }">
    <header v-if="!embedded" class="fluent-page-header">
      <div class="page-head-row">
        <div>
          <h1 class="fluent-page-title">{{ t("dittoPage.title") }}</h1>
          <p class="fluent-page-meta">{{ t("dittoPage.meta") }}</p>
        </div>
        <button
          v-if="showUsageHandbookEntry"
          type="button"
          class="fluent-control"
          @click="openUsageHandbook"
        >
          {{ t("dittoPage.openUsageHandbook") }}
        </button>
      </div>
    </header>

    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">{{ t("dittoPage.service") }}</h2>
        <div class="actions">
          <button
            v-if="online"
            class="fluent-control"
            type="button"
            :disabled="busy"
            @click="restartService"
          >
            {{ busy ? t("common.restarting") : t("common.restart") }}
          </button>
          <button
            v-else
            class="fluent-control"
            type="button"
            :disabled="busy"
            @click="ensureService"
          >
            {{ t("dittoPage.startService") }}
          </button>
          <button class="fluent-control" type="button" :disabled="busy" @click="refreshAll">
            {{ t("common.refresh") }}
          </button>
        </div>
      </div>

      <div class="fluent-banner status-banner" :class="online ? 'fluent-banner--success' : 'fluent-banner--warning'">
        <span class="fluent-chip fluent-chip--status status-chip" :class="online ? 'fluent-chip--ok' : 'fluent-chip--down'">
          {{ online ? t("dittoPage.online") : t("dittoPage.offline") }}
        </span>
        <p class="banner-text">
          {{ status?.dittoRunning ? t("dittoPage.runningHint") : t("dittoPage.notRunningHint") }}
        </p>
      </div>

      <div class="kv"><span class="kv-key">{{ t("dittoPage.serviceUrl") }}</span><span class="kv-value">{{ serviceUrl }}</span></div>
      <div class="kv"><span class="kv-key">{{ t("dittoPage.db") }}</span><span class="kv-value">{{ status?.dbPath ?? "—" }}</span></div>
      <div class="kv"><span class="kv-key">{{ t("dittoPage.managedCountLabel") }}</span><span class="kv-value">{{ status?.managedCount ?? 0 }}</span></div>
    </div>

    <div v-if="hasConfig" class="fluent-surface card">
      <h2 class="section-title">{{ t("settings.extensions.packConfigHeading") }}</h2>
      <PackConfigForm :pack-id="PACK_ID" @saved="refreshAll" />
    </div>

    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">{{ t("dittoPage.skillsTitle", { count: skills.length }) }}</h2>
        <button
          class="fluent-control fluent-control--accent"
          type="button"
          :disabled="busy || !online || !skills.length"
          @click="addOrUpdate"
        >
          {{ busy ? t("dittoPage.busy") : actionLabel }}
        </button>
      </div>
      <p v-if="notice" class="notice">{{ notice }}</p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <div v-if="skills.length" class="table-wrap">
        <table class="skill-table">
          <thead>
            <tr>
              <th class="col-name">{{ t("dittoPage.skillsColName") }}</th>
              <th class="col-path">{{ t("dittoPage.skillsColPath") }}</th>
              <th class="col-action">{{ t("dittoPage.skillsColAction") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="skill in skills" :key="skill.path">
              <td class="col-name">{{ skill.name }}</td>
              <td class="col-path" :title="skill.path">{{ skill.path }}</td>
              <td class="col-action">
                <button
                  class="fluent-control"
                  type="button"
                  :disabled="busy || !online"
                  @click="addOne(skill)"
                >
                  {{ t("dittoPage.actionAdd") }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="fluent-page-meta">{{ t("dittoPage.noSkills") }}</p>
    </div>

    <div class="fluent-surface card">
      <details class="backup-panel" :open="backupsOpen" @toggle="onBackupToggle">
        <summary>{{ t("dittoPage.backupTitle", { count: backupCount }) }}</summary>
        <div v-if="backupCount" class="backup-actions">
          <button
            class="fluent-control"
            type="button"
            :disabled="busyBackup"
            @click="clearBackups()"
          >
            {{ t("dittoPage.clearAll") }}
          </button>
        </div>
        <ul v-if="backupCount" class="backup-list">
          <li v-for="backup in status?.backups ?? []" :key="backup.name">
            <span class="backup-name">{{ backup.name }}</span>
            <span class="backup-meta">
              {{ (backup.size / 1024 / 1024).toFixed(2) }} MB · {{ backup.modifiedAt }}
            </span>
            <button
              class="fluent-control"
              type="button"
              :disabled="busyBackup"
              @click="clearBackups([backup.name])"
            >
              {{ t("dittoPage.clear") }}
            </button>
          </li>
        </ul>
        <p v-else class="fluent-page-meta">{{ t("dittoPage.noBackups") }}</p>
      </details>
    </div>
  </section>
</template>

<style scoped>
.fluent-page--embedded {
  padding: 0;
}
.ditto {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-lg, 16px);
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
  gap: var(--fluent-space-md, 12px);
  padding: var(--fluent-space-lg, 16px);
  min-width: 0;
}
.row-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--fluent-space-md, 12px);
}
.section-title {
  margin: 0;
  font-size: var(--fluent-font-size-body-large, 15px);
  font-weight: 600;
}
.actions {
  display: flex;
  gap: var(--fluent-space-sm, 8px);
  flex-wrap: wrap;
}
.kv {
  display: flex;
  gap: var(--fluent-space-md, 12px);
}
.kv-key {
  min-width: 84px;
  opacity: 0.7;
}
.kv-value {
  word-break: break-all;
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
.notice {
  margin: 0;
  color: var(--fluent-color-text-success, #0b6a0b);
}
.error-text {
  margin: 0;
  color: var(--fluent-color-text-danger, #b10e1c);
}
.skill-list,
.backup-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.skill-list li,
.backup-list li {
  display: flex;
  gap: var(--fluent-space-sm, 8px);
  align-items: baseline;
  flex-wrap: wrap;
}
.skill-list span {
  word-break: break-all;
  opacity: 0.85;
}
.table-wrap {
  overflow-x: auto;
}
.skill-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fluent-font-size-body, 14px);
}
.skill-table th,
.skill-table td {
  text-align: left;
  padding: var(--fluent-space-xs, 6px) var(--fluent-space-sm, 8px);
  border-bottom: 1px solid var(--fluent-color-stroke-subtle, rgba(128, 128, 128, 0.22));
  vertical-align: top;
}
.skill-table th {
  font-weight: 600;
  opacity: 0.75;
  white-space: nowrap;
}
.skill-table .col-path {
  word-break: break-all;
  font-family: ui-monospace, Menlo, Consolas, monospace;
  opacity: 0.85;
}
.skill-table .col-action {
  text-align: right;
  white-space: nowrap;
}
.backup-panel summary {
  cursor: pointer;
  font-weight: 600;
  margin-bottom: var(--fluent-space-md, 12px);
}
.backup-actions {
  margin-bottom: var(--fluent-space-sm, 8px);
}
.backup-name {
  font-family: ui-monospace, Menlo, Consolas, monospace;
}
.backup-meta {
  opacity: 0.7;
  flex: 1;
}
</style>
