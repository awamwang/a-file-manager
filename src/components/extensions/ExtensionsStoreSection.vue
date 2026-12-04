<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * 扩展 → 商店分区：从 feed 列出可安装的 Feature Pack。
 * ADR-0023: 从 ExtensionsView 提取为独立分区组件。
 *
 * 安装与更新是**同一个动作**：同一个 id 再装一次由宿主内部当作 update 处理
 * （停进程 → 替换目录 → 保留启用），所以这里只有「安装 / 更新」两种措辞，
 * 不提供「先卸载再安装」的第二条流程。
 */
import { computed, nextTick, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "vue-router";
import { toastError, toastInfo, toastSuccess } from "../../state/toast";
import { reloadContributions } from "../../state/uiReload";
import FluentIcon from "../icons/FluentIcon.vue";

const props = defineProps<{
  /** 从总览/侧栏跳过来时定位的 pack（高亮并滚到它）。 */
  focusPackId?: string;
  /** 由总览的「安装」跳来时置真：到达后直接开始，不再让用户点第二次。 */
  autoInstall?: boolean;
}>();

const { t } = useI18n();
const router = useRouter();

type InstallablePack = {
  packId: string;
  name: string;
  version: string;
  installUrl: string;
  sha256: string;
  installed: boolean;
  installedVersion: string | null;
  /** 已装且当前启用。安装即启用，所以新装完这里就是 true。 */
  enabled: boolean;
};

type PackInstallResult = {
  success: boolean;
  pack: { id: string; version: string; state: string } | null;
  error: string | null;
  updated: boolean;
  previousVersion: string | null;
};

type Action = "install" | "update" | "none";

const installable = ref<InstallablePack[]>([]);
const feedError = ref<string | null>(null);
const loading = ref(false);
/** 正在安装/更新的 pack id（同一条列表里一次只跑一个）。 */
const busyId = ref<string | null>(null);
const busyAction = ref<Action>("none");
const autoStarted = ref(false);

function invokeErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 已装且版本落后 → 更新；未装 → 安装；已是最新 → 只读。 */
function actionFor(item: InstallablePack): Action {
  if (!item.installed) return "install";
  if (item.installedVersion && item.installedVersion !== item.version) return "update";
  return "none";
}

function isFocused(item: InstallablePack): boolean {
  return Boolean(props.focusPackId) && item.packId === props.focusPackId;
}

const focusedItem = computed(
  () => installable.value.find((item) => isFocused(item)) ?? null,
);

/** 正在跑的这条的展示名（给进度行用，避免只说「安装中」不说是哪个）。 */
const busyName = computed(() => {
  if (!busyId.value) return "";
  return installable.value.find((item) => item.packId === busyId.value)?.name ?? busyId.value;
});

async function load() {
  loading.value = true;
  feedError.value = null;
  try {
    installable.value = await invoke<InstallablePack[]>("extension_host_list_installable");
  } catch (err) {
    installable.value = [];
    feedError.value = invokeErrorMessage(err);
  } finally {
    loading.value = false;
  }
  await scrollToFocus();
  void maybeAutoStart();
}

/** 从总览跳过来时把目标行滚进视野（页面不跳走，只滚这一行）。 */
async function scrollToFocus(): Promise<void> {
  if (!props.focusPackId) return;
  await nextTick();
  const row = document.querySelector<HTMLElement>(
    `[data-store-pack="${props.focusPackId}"]`,
  );
  row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** 「安装」只该发生一次：消费掉 autoInstall 标记，避免返回/重挂载时又跑一遍。 */
async function maybeAutoStart(): Promise<void> {
  if (!props.autoInstall || autoStarted.value) return;
  const item = focusedItem.value;
  if (!item) return;
  autoStarted.value = true;
  await router.replace({ path: "/extensions/store", query: { pack: item.packId } });
  if (actionFor(item) !== "none") {
    await installFromFeed(item);
  }
}

async function installFromFeed(item: InstallablePack) {
  const action = actionFor(item);
  if (action === "none" || busyId.value) return;
  busyId.value = item.packId;
  busyAction.value = action;
  try {
    const result = await invoke<PackInstallResult>("extension_host_install_pack_from_feed", {
      packId: item.packId,
    });
    if (!result.success) {
      toastError(result.error ?? t("extensions.errorInstallFailed"));
      return;
    }
    const id = result.pack?.id ?? item.packId;
    const version = result.pack?.version ?? item.version;
    toastSuccess(
      result.updated
        ? t("extensions.noticePackUpdated", { id, version })
        : t("extensions.noticePackInstalled", { id }),
    );
    await load();
    await reloadContributions();
    // 更新的是已在运行的扩展：重启它的托管进程，否则界面还是旧代码。
    if (result.pack?.state === "enabled") {
      try {
        await invoke("managed_dependency_ensure", { id });
      } catch (err) {
        toastInfo(t("extensions.noticePackEnsureDeferred", { error: invokeErrorMessage(err) }));
      }
    }
  } catch (err) {
    toastError(invokeErrorMessage(err));
  } finally {
    busyId.value = null;
    busyAction.value = "none";
  }
}

function actionLabel(item: InstallablePack): string {
  if (busyId.value === item.packId) {
    return busyAction.value === "update"
      ? t("extensions.storeUpdating")
      : t("extensions.storeInstalling");
  }
  return actionFor(item) === "update"
    ? t("extensions.storeUpdate")
    : t("extensions.storeInstall");
}

function stateLabel(item: InstallablePack): string {
  const action = actionFor(item);
  if (action === "update") return t("extensions.storeOutdated");
  if (!item.installed) return t("extensions.storeAvailable");
  // 「已安装」和「已启用」是两件事：装完就该是后者，前者只说明它还没跑起来。
  return item.enabled ? t("extensions.storeEnabled") : t("extensions.storeInstalled");
}

function stateChipClass(item: InstallablePack): string {
  const action = actionFor(item);
  if (action === "update") return "fluent-chip--warn";
  if (!item.installed) return "fluent-chip--stub";
  return item.enabled ? "fluent-chip--ok" : "fluent-chip--warn";
}

defineExpose({ refresh: load });

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="store-section">
    <div class="row-head">
      <h3 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="cloud" size="md" /></span>
        {{ t("extensions.storeTitle") }}
      </h3>
      <button
        class="fluent-control"
        type="button"
        :disabled="loading || busyId !== null"
        @click="load"
      >
        {{ t("common.refresh") }}
      </button>
    </div>
    <p class="fluent-page-meta">{{ t("extensions.storeMeta") }}</p>

    <!-- 安装/更新的进度就落在这一行：页面不跳走，用户看到的完成状态也在原地。 -->
    <p v-if="busyId" class="fluent-banner fluent-banner--info" role="status" aria-live="polite">
      {{ busyName }} · {{ busyAction === "update" ? t("extensions.storeUpdating") : t("extensions.storeInstalling") }}
    </p>

    <p v-if="loading" class="fluent-page-meta">{{ t("common.loading") }}</p>
    <p v-else-if="feedError" class="fluent-banner fluent-banner--info">
      {{ t("extensions.storeUnavailable", { error: feedError }) }}
    </p>
    <p v-else-if="!installable.length" class="fluent-page-meta">{{ t("extensions.storeEmpty") }}</p>
    <ul v-else class="store-list">
      <li
        v-for="item in installable"
        :key="item.packId"
        :data-store-pack="item.packId"
        :class="{ 'store-row--focus': isFocused(item) }"
      >
        <div>
          <strong>{{ item.name }}</strong>
          <span class="fluent-page-meta"> {{ item.packId }} · v{{ item.version }}</span>
          <span
            class="fluent-chip state-chip"
            :class="stateChipClass(item)"
          >{{ stateLabel(item) }}</span>
        </div>
        <div class="actions">
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="busyId !== null || actionFor(item) === 'none'"
            @click="installFromFeed(item)"
          >
            {{ actionLabel(item) }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.store-section {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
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
  font-size: var(--fluent-font-size-subtitle);
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-sm);
  align-items: center;
}
.store-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
}
.store-list li {
  display: flex;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  flex-wrap: wrap;
  padding-bottom: var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}
/* 从总览跳过来定位的那一行：只做视觉强调，不改变布局，避免列表抖动。 */
.store-row--focus {
  border-radius: var(--fluent-radius-md);
  box-shadow: inset 3px 0 0 var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-selected);
}
.state-chip {
  min-height: 22px;
  pointer-events: none;
  cursor: default;
  font-size: var(--fluent-font-size-caption);
}
</style>
