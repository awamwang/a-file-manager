<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * 扩展 → Dashboard 分区：只读的能力健康面板。
 * 每张卡片回答「这个能力现在好不好」，不承担安装 / 启用 / 卸载——写操作全部收在 Packs
 * 分区，同一条路径不再在两个 tab 里出现两遍。
 * 卡片上唯一的按钮是「查看」，把用户带到 Packs 中对应的行（那里根据状态给出唯一主操作）。
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "vue-router";
import FluentIcon from "../icons/FluentIcon.vue";
import { capabilityIconForPack } from "./capabilityIcons.ts";
import { packSupportedHere } from "../../config/packPlatforms.ts";

const { t } = useI18n();
const router = useRouter();

type ManagedRecord = {
  id: string;
  packId: string;
  mode: string;
  health: string;
  spawnedPid: number | null;
  declaredVersion: string;
  installedVersion: string;
  availableVersion: string;
};

type InstalledPack = {
  id: string;
  name: string;
  version: string;
  state: string;
};

type CapabilityDef = {
  packId: string;
  nameKey: string;
  descKey: string;
};

const CAPABILITIES: CapabilityDef[] = [
  {
    packId: "awam.file-gateway",
    nameKey: "extensions.cap.fileGateway.name",
    descKey: "extensions.cap.fileGateway.desc",
  },
  {
    packId: "awam.knowledge",
    nameKey: "extensions.cap.knowledge.name",
    descKey: "extensions.cap.knowledge.desc",
  },
  {
    packId: "awam.tool-runtime",
    nameKey: "extensions.cap.toolRuntime.name",
    descKey: "extensions.cap.toolRuntime.desc",
  },
  {
    packId: "awam.ditto",
    nameKey: "extensions.cap.ditto.name",
    descKey: "extensions.cap.ditto.desc",
  },
];

const managed = ref<Record<string, ManagedRecord>>({});
const packs = ref<InstalledPack[]>([]);
const loading = ref(false);

type CapStatus = {
  mode: "managed" | "config" | "builtin" | "absent";
  health: "online" | "offline" | "unknown";
};

function resolveCapStatus(cap: CapabilityDef): CapStatus {
  const rec = managed.value[cap.packId];
  const pack = packs.value.find((p) => p.id === cap.packId);
  if (rec && rec.mode === "managed") {
    const healthy = rec.health === "healthy" || rec.health === "online";
    return { mode: "managed", health: healthy ? "online" : "offline" };
  }
  if (pack && pack.state === "enabled") {
    return { mode: "config", health: "unknown" };
  }
  if (rec && rec.mode === "config") {
    return { mode: "config", health: rec.health === "healthy" ? "online" : "offline" };
  }
  return { mode: "absent", health: "unknown" };
}

const capStatuses = computed(() =>
  CAPABILITIES.filter((cap) => packSupportedHere(cap.packId)).map((cap) => ({
    ...cap,
    icon: capabilityIconForPack(cap.packId),
    status: resolveCapStatus(cap),
  })),
);

function modeLabel(mode: string): string {
  return t(`extensions.capMode.${mode}`);
}

function modeChipClass(mode: string): string {
  switch (mode) {
    case "managed": return "fluent-chip--ok";
    case "config": return "fluent-chip--stub";
    case "builtin": return "fluent-chip--ok";
    default: return "fluent-chip--down";
  }
}

function healthChipClass(health: string): string {
  switch (health) {
    case "online": return "fluent-chip--ok";
    case "offline": return "fluent-chip--down";
    default: return "";
  }
}

/**
 * 卡片上唯一的行为入口：跳到 Packs 中该 pack 对应的行。
 * 不在这里触发任何写操作——装 / 更新 / 启停在 Packs 那一行就地完成。
 */
function openPack(packId: string) {
  void router.push({ path: "/extensions/packs", query: { pack: packId } });
}

async function load() {
  loading.value = true;
  try {
    const [records, installed] = await Promise.all([
      invoke<ManagedRecord[]>("managed_dependency_list").catch(() => []),
      invoke<InstalledPack[]>("extension_host_list_packs").catch(() => []),
    ]);
    const map: Record<string, ManagedRecord> = {};
    for (const r of records) map[r.packId] = r;
    managed.value = map;
    packs.value = installed;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="cap-overview">
    <p class="fluent-page-meta">{{ t("extensions.dashboardMeta") }}</p>
    <p v-if="loading" class="fluent-page-meta">{{ t("common.loading") }}</p>
    <div v-else class="cap-grid">
      <div
        v-for="cap in capStatuses"
        :key="cap.packId"
        class="cap-card fluent-surface"
        :class="{
          'fluent-accent-edge--ok': cap.status.health === 'online',
          'fluent-accent-edge--down': cap.status.mode !== 'absent' && cap.status.health === 'offline',
          'fluent-accent-edge--stub': cap.status.mode === 'absent',
        }"
      >
        <div class="cap-head">
          <span class="fluent-icon-wash"><FluentIcon :name="cap.icon" size="md" /></span>
          <strong class="cap-name">{{ t(cap.nameKey) }}</strong>
        </div>
        <p class="cap-desc">{{ t(cap.descKey) }}</p>
        <div class="cap-chips">
          <span class="fluent-chip fluent-chip--status" :class="modeChipClass(cap.status.mode)">
            {{ modeLabel(cap.status.mode) }}
          </span>
          <span
            v-if="cap.status.mode !== 'absent'"
            class="fluent-chip fluent-chip--status"
            :class="healthChipClass(cap.status.health)"
          >
            {{ cap.status.health === "online" ? t("extensions.capHealth.online") : t("extensions.capHealth.unknown") }}
          </span>
        </div>
        <button
          class="fluent-control cap-action"
          type="button"
          @click="openPack(cap.packId)"
        >
          {{ t("extensions.dashboard.viewPack") }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cap-overview {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
}
.cap-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: var(--fluent-space-md);
}
.cap-card {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-md);
}
.cap-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}
.cap-name {
  font-weight: var(--fluent-font-weight-semibold);
}
.cap-desc {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  line-height: 1.4;
}
.cap-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
}
.cap-action {
  align-self: flex-start;
  margin-top: auto;
}
</style>
