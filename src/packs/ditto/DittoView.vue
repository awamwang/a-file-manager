<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Ditto 扩展的自带页面（ADR 0037/0038/0039）。
 * 页面只通过宿主 Webview 桥读取 AI 目录，写库交给扩展自己的回环服务。
 */
import { computed, onMounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { openConfirmDialog } from "../../state/confirmDialog";
import type { SkillsLibraryStatus } from "../../ai/types";

const PACK_ID = "awam.ditto";
const TOKEN_KEY = "power.awamDittoServiceToken";

defineProps<{ embedded?: boolean }>();

type ManagedRecord = {
  id: string;
  packId: string;
  mode: string;
  baseUrl: string;
  health: string;
};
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

const record = ref<ManagedRecord | null>(null);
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
const actionLabel = computed(() => (status.value?.managedCount ? "更新" : "添加"));
const backupCount = computed(() => status.value?.backups.length ?? 0);

async function loadToken(): Promise<void> {
  const doc = await invoke<{ values: Record<string, unknown> }>("settings_get");
  token.value = String(doc.values[TOKEN_KEY] ?? "");
}

async function loadManaged(): Promise<void> {
  const records = await invoke<ManagedRecord[]>("managed_dependency_list");
  record.value = records.find((item) => item.packId === PACK_ID) ?? null;
}

async function loadSkills(): Promise<void> {
  const library = await invoke<SkillsLibraryStatus>("ai_skills_library_get");
  skills.value = (library.skills ?? [])
    .map((item) => ({ name: item.name, path: item.path }))
    .filter((item) => Boolean(item.name && item.path));
}

async function serviceFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const base = serviceUrl.value.replace(/\/$/, "");
  if (base === "—") throw new Error("Ditto 服务尚未启动");
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (token.value) headers.set("X-AFM-Token", token.value);
  const response = await fetch(base + path, { ...init, headers });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || `服务返回 ${response.status}`);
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
    record.value = await invoke<ManagedRecord>("managed_dependency_ensure", { id: PACK_ID });
    await refreshAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function addOrUpdate(): Promise<void> {
  if (busy.value) return;
  if (status.value?.dittoRunning) {
    error.value = "Ditto 仍在运行，请先完全退出 Ditto（托盘图标 → 退出）再执行。";
    return;
  }
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await serviceFetch<SyncResult>("/sync", {
      method: "POST",
      body: JSON.stringify({ skills: skills.value }),
    });
    notice.value = `完成：新增 ${result.added} 条，更新 ${result.updated} 条（Skill 共 ${result.total} 条）`;
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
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
    title: targets.length === 1 ? "清除备份" : "清除全部备份",
    message: `以下备份将移入回收站（可恢复）：\n${summary}`,
    confirmLabel: "移入回收站",
    cancelLabel: "取消",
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
    notice.value = `已移入回收站 ${targets.length} 个备份`;
    await refreshStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busyBackup.value = false;
  }
}

onMounted(() => {
  void (async () => {
    try {
      await loadToken();
    } catch {
      token.value = "";
    }
    await refreshAll();
  })();
});
</script>

<template>
  <section class="fluent-page ditto" :class="{ 'fluent-page--embedded': embedded }">
    <header v-if="!embedded" class="fluent-page-header">
      <h1 class="fluent-page-title">Ditto 剪贴板桥</h1>
      <p class="fluent-page-meta">把中央仓库的 Skill 路径写入 Ditto，并标记为禁止自动删除。</p>
    </header>

    <div class="fluent-surface card">
      <div class="row-head">
        <h2 class="section-title">服务状态</h2>
        <div class="actions">
          <button class="fluent-control" type="button" :disabled="busy" @click="ensureService">
            启动服务
          </button>
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="busy || !online"
            @click="addOrUpdate"
          >
            {{ busy ? "处理中…" : actionLabel }}
          </button>
          <button class="fluent-control" type="button" :disabled="busy" @click="refreshAll">
            刷新
          </button>
        </div>
      </div>

      <div class="fluent-banner" :class="online ? 'fluent-banner--success' : 'fluent-banner--warning'">
        <span class="fluent-chip" :class="online ? 'fluent-chip--ok' : 'fluent-chip--down'">
          {{ online ? "在线" : "离线" }}
        </span>
        <p>
          {{ status?.dittoRunning ? "Ditto 正在运行：请先退出 Ditto 再添加/更新。" : "Ditto 未运行，可以写库。" }}
        </p>
      </div>

      <div class="kv"><span class="kv-key">服务地址</span><span class="kv-value">{{ serviceUrl }}</span></div>
      <div class="kv"><span class="kv-key">数据库</span><span class="kv-value">{{ status?.dbPath ?? "—" }}</span></div>
      <div class="kv"><span class="kv-key">本扩展条目</span><span class="kv-value">{{ status?.managedCount ?? 0 }}</span></div>
      <p v-if="notice" class="notice">{{ notice }}</p>
      <p v-if="error" class="error-text">{{ error }}</p>
    </div>

    <div class="fluent-surface card">
      <h2 class="section-title">Skill 路径（{{ skills.length }}）</h2>
      <ul v-if="skills.length" class="skill-list">
        <li v-for="skill in skills" :key="skill.path">
          <strong>{{ skill.name }}</strong><span>{{ skill.path }}</span>
        </li>
      </ul>
      <p v-else class="fluent-page-meta">中央仓库里还没有 Library Skill。</p>
    </div>

    <div class="fluent-surface card">
      <details class="backup-panel" :open="backupsOpen" @toggle="onBackupToggle">
        <summary>备份列表（{{ backupCount }}）</summary>
        <div v-if="backupCount" class="backup-actions">
          <button
            class="fluent-control"
            type="button"
            :disabled="busyBackup"
            @click="clearBackups()"
          >
            全部清除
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
              清除
            </button>
          </li>
        </ul>
        <p v-else class="fluent-page-meta">还没有备份。添加/更新前会自动生成。</p>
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
.banner-text {
  margin: 0;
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
