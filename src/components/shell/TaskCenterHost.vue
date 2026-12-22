<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<!--
  ADR 0036：右下角任务中心拆成「进行中 / 记录」两个列表。
  - 进行中：只装正在执行、且有真实进度的操作；跑完即移出。
  - 记录：已完成操作的只读台账（七日一清），默认不自动出现。
  - 只有带真实进度、且总字节 ≥ 体量门槛的操作才自动展开（delete/restore 不打断）。
  - 进行中任务支持取消（后端 cancel token）；删除行不可跳转。
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import FluentIcon from "../icons/FluentIcon.vue";
import { formatBytes } from "../../state/formatBytes";
import {
  openDirInNavigator,
  revealItemsInNavigator,
} from "../../state/revealInNavigator";
import {
  activeTasks,
  cancelLongTask,
  clampAutoExpandMinBytes,
  clampMaxRecords,
  clampRetentionDays,
  clearFinishedTasks,
  kindCancellable,
  MAX_AUTO_EXPAND_MIN_BYTES,
  MAX_MAX_RECORDS,
  MAX_RETENTION_DAYS,
  MIN_AUTO_EXPAND_MIN_BYTES,
  MIN_MAX_RECORDS,
  MIN_RETENTION_DAYS,
  progressUnit,
  recordTasks,
  removeTask,
  shouldAutoExpand,
  taskCenterConfig,
  taskPercent,
  taskRevealable,
  updateTaskCenterConfig,
  type LongTask,
  type LongTaskStatus,
} from "../../state/taskCenter";

const { t } = useI18n();

/** 弹窗自动折叠延时（毫秒）。 */
const AUTO_COLLAPSE_MS = 3000;
/** 体量门槛以 MB 为单位编辑，落库换算成字节。 */
const MB = 1024 * 1024;

const expanded = ref(false);
const configOpen = ref(false);
const hovered = ref(false);
/** 用户手动展开时不自动折叠。 */
const manualExpanded = ref(false);
type TaskTab = "active" | "records";
const activeTab = ref<TaskTab>("active");

const retentionDraft = ref(taskCenterConfig.value.retentionDays);
const maxRecordsDraft = ref(taskCenterConfig.value.maxRecords);
const autoExpandMbDraft = ref(
  Math.round(taskCenterConfig.value.autoExpandMinBytes / MB),
);

const runningCount = computed(() => activeTasks.value.length);
const recordCount = computed(() => recordTasks.value.length);
const hasContent = computed(() => runningCount.value > 0 || recordCount.value > 0);
const showPill = computed(() => hasContent.value && !expanded.value);
/** 胶囊形态：有进行中 → 圆环进度；仅记录 → 极简图标。 */
const pillMode = computed<"active" | "records">(() =>
  runningCount.value > 0 ? "active" : "records",
);

const listTasks = computed<LongTask[]>(() =>
  activeTab.value === "active" ? activeTasks.value : recordTasks.value,
);

/** 圆环胶囊：取进行中最靠前任务的进度。 */
const pillPercent = computed<number | null>(() => {
  if (runningCount.value === 0) return null;
  return taskPercent(activeTasks.value[0] as LongTask);
});

const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const ringDashOffset = computed(() => {
  const pct = pillPercent.value ?? 0;
  return RING_CIRCUMFERENCE * (1 - pct / 100);
});

type CollapseTimer = {
  remainingMs: number;
  deadline: number;
  handle: ReturnType<typeof setTimeout> | null;
};

let collapseTimer: CollapseTimer | null = null;

function clearCollapseTimer(): void {
  if (collapseTimer?.handle) clearTimeout(collapseTimer.handle);
  collapseTimer = null;
}

function collapseNow(): void {
  clearCollapseTimer();
  expanded.value = false;
  manualExpanded.value = false;
}

function armAutoCollapse(): void {
  clearCollapseTimer();
  collapseTimer = {
    remainingMs: AUTO_COLLAPSE_MS,
    deadline: Date.now() + AUTO_COLLAPSE_MS,
    handle: setTimeout(() => {
      if (hovered.value || manualExpanded.value) return;
      collapseNow();
    }, AUTO_COLLAPSE_MS),
  };
}

function pauseAutoCollapse(): void {
  if (!collapseTimer?.handle) return;
  clearTimeout(collapseTimer.handle);
  collapseTimer.handle = null;
  collapseTimer.remainingMs = Math.max(
    0,
    collapseTimer.deadline - Date.now(),
  );
}

function resumeAutoCollapse(): void {
  if (!collapseTimer || collapseTimer.handle) return;
  if (collapseTimer.remainingMs <= 0) {
    if (!manualExpanded.value) collapseNow();
    else collapseTimer = null;
    return;
  }
  const remaining = collapseTimer.remainingMs;
  collapseTimer.deadline = Date.now() + remaining;
  collapseTimer.handle = setTimeout(() => {
    if (hovered.value || manualExpanded.value) return;
    collapseNow();
  }, remaining);
}

function expandManually(): void {
  activeTab.value = runningCount.value > 0 ? "active" : "records";
  expanded.value = true;
  manualExpanded.value = true;
  clearCollapseTimer();
}

/** 有真实进度且达门槛的新任务 → 自动展开 3 秒；其余只更新胶囊。 */
const expandedTaskIds = new Set<string>();
watch(
  activeTasks,
  (list) => {
    const alive = new Set(list.map((task) => task.id));
    for (const id of expandedTaskIds) if (!alive.has(id)) expandedTaskIds.delete(id);
    for (const task of list) {
      if (expandedTaskIds.has(task.id)) continue;
      expandedTaskIds.add(task.id);
      if (!shouldAutoExpand(task, taskCenterConfig.value)) continue;
      activeTab.value = "active";
      if (manualExpanded.value) continue;
      expanded.value = true;
      armAutoCollapse();
    }
  },
);

function toggleConfig(): void {
  retentionDraft.value = taskCenterConfig.value.retentionDays;
  maxRecordsDraft.value = taskCenterConfig.value.maxRecords;
  autoExpandMbDraft.value = Math.round(taskCenterConfig.value.autoExpandMinBytes / MB);
  configOpen.value = !configOpen.value;
}

function applyConfig(): void {
  updateTaskCenterConfig({
    retentionDays: clampRetentionDays(retentionDraft.value),
    maxRecords: clampMaxRecords(maxRecordsDraft.value),
    autoExpandMinBytes: clampAutoExpandMinBytes(autoExpandMbDraft.value * MB),
  });
  retentionDraft.value = taskCenterConfig.value.retentionDays;
  maxRecordsDraft.value = taskCenterConfig.value.maxRecords;
  autoExpandMbDraft.value = Math.round(taskCenterConfig.value.autoExpandMinBytes / MB);
}

function onRetentionSlider(event: Event): void {
  retentionDraft.value = clampRetentionDays(Number((event.target as HTMLInputElement).value));
}

function onMaxRecordsSlider(event: Event): void {
  maxRecordsDraft.value = clampMaxRecords(Number((event.target as HTMLInputElement).value));
}

function kindLabel(task: LongTask): string {
  switch (task.kind) {
    case "move":
      return t("taskCenter.kindMove");
    case "restore":
      return t("taskCenter.kindRestore");
    case "delete":
      return t("taskCenter.kindDelete");
    case "compress":
      return t("taskCenter.kindCompress");
    case "extract":
      return t("taskCenter.kindExtract");
    case "rename":
      return t("taskCenter.kindRename");
    default:
      return t("taskCenter.kindCopy");
  }
}

function kindIcon(task: LongTask): "copy" | "arrowSwap" | "download" | "recycle" | "save" | "folderOpen" | "rename" {
  switch (task.kind) {
    case "move":
      return "arrowSwap";
    case "restore":
      return "download";
    case "delete":
      return "recycle";
    case "compress":
      return "save";
    case "extract":
      return "folderOpen";
    case "rename":
      return "rename";
    default:
      return "copy";
  }
}

function statusLabel(status: LongTaskStatus): string {
  switch (status) {
    case "running":
      return t("taskCenter.statusRunning");
    case "completed":
      return t("taskCenter.statusCompleted");
    case "failed":
      return t("taskCenter.statusFailed");
    default:
      return t("taskCenter.statusInterrupted");
  }
}

function statusIcon(status: LongTaskStatus): "refresh" | "check" | "close" {
  switch (status) {
    case "completed":
      return "check";
    case "failed":
      return "close";
    default:
      return "refresh";
  }
}

function taskTitleText(task: LongTask): string {
  const suffix =
    task.sourceCount > 1
      ? ` ${t("taskCenter.more", { count: task.sourceCount - 1 })}`
      : "";
  return `${kindLabel(task)} ${task.firstSourceName}${suffix}`;
}

function taskTimeText(task: LongTask): string {
  const stamp = task.endedAt ?? task.startedAt;
  try {
    return new Date(stamp).toLocaleTimeString();
  } catch {
    return "";
  }
}

function progressText(task: LongTask): string {
  const percent = taskPercent(task);
  if (progressUnit(task.kind) === "items") {
    const count = `${task.itemsDone} / ${task.itemsTotal}`;
    return percent === null ? count : `${percent}% · ${count}`;
  }
  if (percent === null) {
    return task.bytesTotal > 0
      ? `${formatBytes(task.bytesDone)} / ${formatBytes(task.bytesTotal)}`
      : formatBytes(task.bytesDone);
  }
  return `${percent}% · ${formatBytes(task.bytesDone)} / ${formatBytes(task.bytesTotal)}`;
}

function showCancel(task: LongTask): boolean {
  return task.status === "running" && kindCancellable(task.kind);
}

function canReveal(task: LongTask): boolean {
  return taskRevealable(task);
}

/** 点击任务行：跳到目标位置并选中结果条目（删除行不可跳转，D9）。 */
async function revealTaskLocation(task: LongTask): Promise<void> {
  if (!canReveal(task)) return;
  if (task.resultPaths.length) {
    await revealItemsInNavigator(task.resultPaths);
  } else if (task.destDir.trim()) {
    await openDirInNavigator(task.destDir);
  } else {
    return;
  }
  collapseNow();
}

async function cancelTask(task: LongTask): Promise<void> {
  await cancelLongTask(task.id);
}

/** Toast 在任务条可见时整体上移，避免右下角互相遮挡。 */
function syncToastInset(): void {
  const inset = showPill.value
    ? "calc(2.4rem + var(--fluent-space-sm))"
    : "0px";
  document.documentElement.style.setProperty("--fluent-taskbar-inset", inset);
}

onMounted(() => {
  syncToastInset();
});

onBeforeUnmount(() => {
  clearCollapseTimer();
  document.documentElement.style.setProperty("--fluent-taskbar-inset", "0px");
});

watch(showPill, syncToastInset);

watch(hovered, (value) => {
  if (value) pauseAutoCollapse();
  else resumeAutoCollapse();
});

function onTab(tab: TaskTab): void {
  activeTab.value = tab;
  // 用户主动切 Tab 视作手动展开，保持面板不自动折叠。
  manualExpanded.value = true;
  clearCollapseTimer();
}
</script>

<template>
  <div
    v-if="hasContent"
    id="afm-task-center-host"
    class="task-center-host"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <!-- 折叠胶囊 -->
    <button
      v-if="showPill"
      type="button"
      class="task-pill"
      :class="`task-pill--${pillMode}`"
      :aria-label="t('taskCenter.expandTitle')"
      :title="t('taskCenter.expandTitle')"
      @click="expandManually"
    >
      <!-- 进行中：圆环进度 -->
      <svg
        v-if="pillMode === 'active'"
        class="task-pill-ring"
        viewBox="0 0 20 20"
        aria-hidden="true"
      >
        <circle class="task-pill-ring-track" cx="10" cy="10" :r="RING_RADIUS" />
        <circle
          class="task-pill-ring-fill"
          cx="10"
          cy="10"
          :r="RING_RADIUS"
          :stroke-dasharray="RING_CIRCUMFERENCE"
          :stroke-dashoffset="ringDashOffset"
        />
      </svg>
      <!-- 仅记录：极简图标，无动画、无数字 -->
      <FluentIcon v-else name="list" size="sm" />
      <span v-if="pillMode === 'active'" class="task-pill-summary">
        {{ t("taskCenter.runningSummary", { count: runningCount }) }}
      </span>
      <span v-if="pillPercent !== null" class="task-pill-percent">{{ pillPercent }}%</span>
    </button>

    <!-- 展开面板：进行中 / 记录 -->
    <div v-else class="task-panel" role="dialog" :aria-label="t('taskCenter.title')">
      <header class="task-panel-header">
        <span class="task-panel-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="task-tab"
            :class="{ 'task-tab--active': activeTab === 'active' }"
            :aria-selected="activeTab === 'active'"
            @click="onTab('active')"
          >
            {{ t("taskCenter.tabActive") }}
            <span v-if="runningCount" class="task-tab-badge">{{ runningCount }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="task-tab"
            :class="{ 'task-tab--active': activeTab === 'records' }"
            :aria-selected="activeTab === 'records'"
            @click="onTab('records')"
          >
            {{ t("taskCenter.tabRecords") }}
            <span v-if="recordCount" class="task-tab-badge">{{ recordCount }}</span>
          </button>
        </span>
        <span class="task-panel-header-actions">
          <button
            v-if="activeTab === 'records'"
            type="button"
            class="task-icon-button"
            :title="t('taskCenter.clearFinished')"
            :aria-label="t('taskCenter.clearFinished')"
            @click="clearFinishedTasks"
          >
            <FluentIcon name="recycle" size="sm" />
          </button>
          <button
            type="button"
            class="task-icon-button"
            :class="{ 'task-icon-button--active': configOpen }"
            :title="t('taskCenter.settings')"
            :aria-label="t('taskCenter.settings')"
            @click="toggleConfig"
          >
            <FluentIcon name="settings" size="sm" />
          </button>
          <button
            type="button"
            class="task-icon-button"
            :title="t('taskCenter.collapse')"
            :aria-label="t('taskCenter.collapse')"
            @click="collapseNow"
          >
            <FluentIcon name="chevronDown" size="sm" />
          </button>
        </span>
      </header>

      <section v-if="configOpen" class="task-config">
        <div class="task-config-field">
          <label class="task-config-row">
            <span class="task-config-label">{{ t("taskCenter.retentionDays") }}</span>
            <input
              v-model.number="retentionDraft"
              class="fluent-control task-config-input"
              type="number"
              :min="MIN_RETENTION_DAYS"
              :max="MAX_RETENTION_DAYS"
              @change="applyConfig"
            />
          </label>
          <input
            class="task-config-slider"
            type="range"
            :min="MIN_RETENTION_DAYS"
            :max="MAX_RETENTION_DAYS"
            step="1"
            :value="retentionDraft"
            :aria-label="t('taskCenter.retentionDays')"
            @input="onRetentionSlider"
            @change="applyConfig"
          />
        </div>
        <p class="task-config-hint">{{ t("taskCenter.retentionDaysHint") }}</p>
        <div class="task-config-field">
          <label class="task-config-row">
            <span class="task-config-label">{{ t("taskCenter.maxRecords") }}</span>
            <input
              v-model.number="maxRecordsDraft"
              class="fluent-control task-config-input"
              type="number"
              :min="MIN_MAX_RECORDS"
              :max="MAX_MAX_RECORDS"
              @change="applyConfig"
            />
          </label>
          <input
            class="task-config-slider"
            type="range"
            :min="MIN_MAX_RECORDS"
            :max="MAX_MAX_RECORDS"
            step="1"
            :value="maxRecordsDraft"
            :aria-label="t('taskCenter.maxRecords')"
            @input="onMaxRecordsSlider"
            @change="applyConfig"
          />
        </div>
        <p class="task-config-hint">{{ t("taskCenter.maxRecordsHint") }}</p>
        <label class="task-config-row">
          <span class="task-config-label">{{ t("taskCenter.autoExpandMin") }}</span>
          <input
            v-model.number="autoExpandMbDraft"
            class="fluent-control task-config-input"
            type="number"
            :min="MIN_AUTO_EXPAND_MIN_BYTES / MB"
            :max="MAX_AUTO_EXPAND_MIN_BYTES / MB"
            @change="applyConfig"
          />
        </label>
        <p class="task-config-hint">{{ t("taskCenter.autoExpandMinHint") }}</p>
      </section>

      <ul v-if="listTasks.length" class="task-list">
        <li v-for="task in listTasks" :key="task.id" class="task-row">
          <span class="task-row-icon" :class="`task-row-icon--${task.status}`">
            <span
              v-if="task.status === 'running'"
              class="task-row-spinner"
              aria-hidden="true"
            ></span>
            <FluentIcon v-else :name="statusIcon(task.status)" size="sm" />
          </span>
          <div class="task-row-main">
            <component
              :is="canReveal(task) ? 'button' : 'div'"
              class="task-row-reveal"
              :class="{ 'task-row-reveal--static': !canReveal(task) }"
              :title="canReveal(task) ? t('taskCenter.revealHint') : undefined"
              :type="canReveal(task) ? 'button' : undefined"
              @click="canReveal(task) && revealTaskLocation(task)"
            >
              <span class="task-row-line">
                <span class="task-row-kind" :title="taskTitleText(task)">
                  <FluentIcon :name="kindIcon(task)" size="sm" />
                  <span class="task-row-title">{{ taskTitleText(task) }}</span>
                </span>
                <span class="task-row-time">{{ taskTimeText(task) }}</span>
              </span>
              <span class="task-row-detail" :title="task.error ?? task.destDir">
                {{ task.error ? task.error : task.destDir ? `→ ${task.destDir}` : "" }}
              </span>
            </component>
            <div v-if="task.status === 'running'" class="task-row-progress">
              <span class="task-progress-track" aria-hidden="true">
                <span
                  class="task-progress-fill"
                  :style="{ width: `${taskPercent(task) ?? 0}%` }"
                ></span>
              </span>
              <span class="task-progress-text">{{ progressText(task) }}</span>
            </div>
            <div v-else class="task-row-status">
              <span
                class="task-status-chip"
                :class="`task-status-chip--${task.status}`"
              >
                {{ statusLabel(task.status) }}
              </span>
            </div>
          </div>
          <button
            v-if="showCancel(task)"
            type="button"
            class="task-icon-button task-row-cancel"
            :title="t('taskCenter.cancelTask')"
            :aria-label="t('taskCenter.cancelTask')"
            @click="cancelTask(task)"
          >
            <FluentIcon name="close" size="sm" />
          </button>
          <button
            v-else
            type="button"
            class="task-icon-button task-row-remove"
            :title="t('common.remove')"
            :aria-label="t('common.remove')"
            @click="removeTask(task.id)"
          >
            <FluentIcon name="close" size="sm" />
          </button>
        </li>
      </ul>
      <p v-else class="task-empty">
        {{ activeTab === "active" ? t("taskCenter.activeEmpty") : t("taskCenter.empty") }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.task-center-host {
  position: fixed;
  right: var(--fluent-space-lg);
  bottom: calc(var(--fluent-statusbar-height, 2rem) + var(--fluent-space-md));
  z-index: 91;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  max-width: min(24rem, calc(100vw - 2rem));
  pointer-events: none;
}

.task-pill,
.task-panel {
  pointer-events: auto;
}

.task-pill {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  padding: 0.35rem var(--fluent-space-md);
  border-radius: 999px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  box-shadow: var(--fluent-shadow-flyout);
  font-size: var(--fluent-font-size-body);
  line-height: 1.4;
  cursor: pointer;
  max-width: 100%;
}

.task-pill:hover {
  background: var(--fluent-color-fill-control-secondary, var(--fluent-color-fill-control));
}

/* 仅记录：极简图标胶囊，无动画、无数字 */
.task-pill--records {
  padding: 0.35rem;
  color: var(--fluent-color-text-secondary);
}

.task-pill-summary {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-pill-percent {
  flex-shrink: 0;
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.task-pill-ring {
  flex-shrink: 0;
  width: 1.1rem;
  height: 1.1rem;
  transform: rotate(-90deg);
}

.task-pill-ring-track {
  fill: none;
  stroke: var(--fluent-color-stroke-divider);
  stroke-width: 2.5;
}

.task-pill-ring-fill {
  fill: none;
  stroke: var(--fluent-color-fill-accent);
  stroke-width: 2.5;
  stroke-linecap: round;
  transition: stroke-dashoffset 120ms ease-out;
}

.task-row-spinner {
  flex-shrink: 0;
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  border: 2px solid var(--fluent-color-stroke-divider);
  border-top-color: var(--fluent-color-fill-accent);
  animation: task-spin 0.9s linear infinite;
}

@keyframes task-spin {
  to {
    transform: rotate(360deg);
  }
}

.task-panel {
  display: flex;
  flex-direction: column;
  width: min(23rem, calc(100vw - 2rem));
  max-height: min(24rem, calc(100vh - 8rem));
  border-radius: var(--fluent-radius-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  box-shadow: var(--fluent-shadow-flyout);
  overflow: hidden;
}

.task-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.task-panel-tabs {
  display: flex;
  align-items: center;
  gap: 0.15rem;
}

.task-tab {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.2rem 0.55rem;
  border: 0;
  border-radius: var(--fluent-radius-sm, 4px);
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-body);
  cursor: pointer;
}

.task-tab:hover {
  background: var(--fluent-color-fill-subtle);
}

.task-tab--active {
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  font-weight: 600;
}

.task-tab-badge {
  min-width: 1rem;
  padding: 0 0.3rem;
  border-radius: 999px;
  background: var(--fluent-color-fill-accent);
  color: var(--fluent-color-text-on-accent, #fff);
  font-size: var(--fluent-font-size-caption, 0.72rem);
  text-align: center;
}

.task-panel-header-actions {
  display: flex;
  align-items: center;
  gap: 0.15rem;
}

.task-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.6rem;
  height: 1.6rem;
  border: 0;
  border-radius: var(--fluent-radius-sm, 4px);
  background: transparent;
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
}

.task-icon-button:hover {
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
}

.task-icon-button--active {
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
}

.task-config {
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-subtle);
}

.task-config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.task-config-label {
  font-size: var(--fluent-font-size-body);
}

.task-config-field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.task-config-input {
  width: 6rem;
}

.task-config-slider {
  width: 100%;
  margin: 0;
  accent-color: var(--fluent-color-fill-accent);
  cursor: pointer;
}

.task-config-slider:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 2px;
}

.task-config-hint {
  margin: 0.15rem 0 0.35rem;
  font-size: var(--fluent-font-size-caption, 0.75rem);
  color: var(--fluent-color-text-secondary);
}

.task-list {
  flex: 1;
  margin: 0;
  padding: 0.2rem 0;
  list-style: none;
  overflow-y: auto;
}

.task-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
}

.task-row + .task-row {
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.task-row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.2rem;
  height: 1.2rem;
  margin-top: 0.1rem;
  flex-shrink: 0;
}

.task-row-icon--completed {
  color: var(--fluent-color-status-success);
}

.task-row-icon--failed {
  color: var(--fluent-color-status-danger);
}

.task-row-icon--interrupted {
  color: var(--fluent-color-text-secondary);
}

.task-row-main {
  flex: 1;
  min-width: 0;
}

.task-row-reveal {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--fluent-radius-sm, 4px);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.task-row-reveal--static {
  cursor: default;
}

.task-row-reveal:not(.task-row-reveal--static):hover .task-row-title,
.task-row-reveal:not(.task-row-reveal--static):focus-visible .task-row-title {
  text-decoration: underline;
}

.task-row-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.task-row-kind {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
  color: var(--fluent-color-text-secondary);
}

.task-row-title {
  min-width: 0;
  font-size: var(--fluent-font-size-body);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-row-time {
  flex-shrink: 0;
  font-size: var(--fluent-font-size-caption, 0.75rem);
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.task-row-detail {
  margin-top: 0.1rem;
  font-size: var(--fluent-font-size-caption, 0.75rem);
  color: var(--fluent-color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-row-progress {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  margin-top: 0.3rem;
}

.task-progress-track {
  flex: 1;
  height: 0.3rem;
  border-radius: 999px;
  background: var(--fluent-color-stroke-divider);
  overflow: hidden;
}

.task-progress-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--fluent-color-fill-accent);
  transition: width 120ms ease-out;
}

.task-progress-text {
  flex-shrink: 0;
  font-size: var(--fluent-font-size-caption, 0.75rem);
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.task-row-status {
  margin-top: 0.2rem;
}

.task-status-chip {
  display: inline-block;
  padding: 0 0.4rem;
  border-radius: 999px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  font-size: var(--fluent-font-size-caption, 0.75rem);
  color: var(--fluent-color-text-secondary);
}

.task-status-chip--completed {
  border-color: var(--fluent-color-status-success);
  color: var(--fluent-color-status-success);
}

.task-status-chip--failed {
  border-color: var(--fluent-color-status-danger);
  color: var(--fluent-color-status-danger);
}

.task-status-chip--interrupted {
  border-color: var(--fluent-color-text-secondary);
  color: var(--fluent-color-text-secondary);
}

.task-row-cancel {
  flex-shrink: 0;
  color: var(--fluent-color-status-danger);
}

.task-row-remove {
  flex-shrink: 0;
  visibility: hidden;
}

.task-row:hover .task-row-remove,
.task-row-remove:focus-visible {
  visibility: visible;
}

.task-empty {
  margin: 0;
  padding: var(--fluent-space-md);
  text-align: center;
  font-size: var(--fluent-font-size-body);
  color: var(--fluent-color-text-secondary);
}
</style>
