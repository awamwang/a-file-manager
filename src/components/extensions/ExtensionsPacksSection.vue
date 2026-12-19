<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * 扩展 → Packs 分区：把原来的「已安装 (Installed)」与「商店 (Store)」合并为单一列表，
 * 消除两者在版本 / 安装状态 / 更新入口上的重复展示。
 *
 * 数据源 = `extension_host_list_packs`（本机已装）∪ `extension_host_list_installable`
 * （feed 可安装）∪ `managed_dependency_list`（托管依赖的更新与健康态）。三源在
 * `packId` 上合成一条行；同一件事只有一个入口：装 / 更新 / 管理都在这一页就地完成。
 *
 * 状态用一套词汇：enabled / disabled / installed / crashed / available / update。
 * 每行右侧只有一个「当前状态下的主操作」，其余次要操作（卸载、从文件更新）收在行内。
 */
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "vue-router";
import { open } from "@tauri-apps/plugin-dialog";
import { openConfirmDialog } from "../../state/confirmDialog";
import { openPromptDialog } from "../../state/promptDialog";
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { packUsageHandbookEntryVisible } from "../../state/packUsageHandbookPath.ts";
import { toastError, toastInfo, toastSuccess } from "../../state/toast";
import { devModeEnabled, devModePacks, setPackDevMode } from "../../state/packDevLinks.ts";
import { reloadContributions } from "../../state/uiReload";
import {
  ensurePackInstallJobsStarted,
  enqueuePackInstall,
  packInstallJobs,
  runningInstallJobFor,
  runningPackInstallJobs,
  type PackInstallJobSnapshot,
} from "../../state/packInstallJobs";
import {
  getHookExtras,
  hydrateFeaturePackContributions,
  type FeaturePackHookContribution,
} from "../../state/featurePack/contributions.ts";
import FluentIcon from "../icons/FluentIcon.vue";
import { capabilityIconForPack } from "./capabilityIcons.ts";
import { officialName } from "./officialPacks.ts";
import { packSupportedHere } from "../../config/packPlatforms.ts";
import {
  feedSourceKindOf,
  LOCAL_FEED_PRESET,
  ONLINE_FEED_PRESET,
  type FeedSourceKind,
} from "./feedSource.ts";
import {
  batchEligibleIds,
  classifyJobCompletion,
  updatableIds,
  type PackBatchMode,
} from "./packBatch.ts";
import ExtensionActionsPanel from "./ExtensionActionsPanel.vue";

const props = defineProps<{
  /** 从仪表盘/侧栏跳来时定位的 pack（高亮并滚到它）。 */
  focusPackId?: string;
  /** 置真时到达后直接开始安装这一条，不再让用户点第二次。 */
  autoInstall?: boolean;
}>();

const { t, locale } = useI18n();
const router = useRouter();

type InstalledPack = {
  id: string;
  name: string;
  version: string;
  state: string;
  permissions: string[];
  installPath: string;
  lastError: string | null;
  /** 按需加载（activationEvents 惰性激活）：默认 false = 随应用启动预热。 */
  lazyActivation?: boolean;
};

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

type ManagedDep = {
  id: string;
  packId: string;
  mode: string;
  health: string;
  spawnedPid: number | null;
  declaredVersion: string;
  installedVersion: string;
  availableVersion: string;
};

type PackInstallResult = {
  success: boolean;
  pack: { id: string; version: string; state: string } | null;
  error: string | null;
  updated: boolean;
  previousVersion: string | null;
};

/** 合成后每行统一的运行/安装状态，只此一套措辞。 */
type PackStatus = "enabled" | "disabled" | "installed" | "crashed" | "available" | "update";

type PackRow = {
  id: string;
  name: string;
  /** 展示版本：已装用本机版本，未装用 feed 版本。 */
  version: string;
  installed: boolean;
  status: PackStatus;
  /** 有更新的版本号（feed 或托管任一来源）。 */
  updateTo: string | null;
  /** 更新走哪条后端：feed 覆盖安装，还是托管升级。 */
  updateKind: "feed" | "managed" | null;
  source: "feed" | "local" | "both";
  installPath: string;
  lastError: string | null;
  /** 按需加载开关（未安装行恒 false）。 */
  lazyActivation: boolean;
};

const localPacks = ref<InstalledPack[]>([]);
const feedPacks = ref<InstallablePack[]>([]);
const managed = ref<Record<string, ManagedDep>>({});
const feedError = ref<string | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const loadedOnce = ref(false);
const checking = ref(false);
const busyId = ref<string | null>(null);
const autoStarted = ref(false);
/** 正在展开「安装来源」选择器的行 id（每行至多一个选择器；null = 无）。 */
const installSourceFor = ref<string | null>(null);
/** dev 构建（tauri dev / debug flavor）才显示 feed 切换器；release 永不显示。 */
const devBuild = ref(false);
/** 当前 feed 源归属（online / local / custom / none）。 */
const feedKind = ref<FeedSourceKind>("none");
const switchingFeed = ref(false);
/** 批量操作：勾选中的行 id 集合（只有与当前 rows 的交集才有效）。 */
const selectedIds = ref<Set<string>>(new Set());
const batchRunning = ref(false);
/** 批量进度（done 从 0 起算，展示时 +1）；null = 不在批量执行中。 */
const batchProgress = ref<{ done: number; total: number; name: string } | null>(null);
/** 已安装包中带操作手册的 packId 集合：商店列表只对已安装且有本地手册文件的行展示入口。 */
const handbookAvailableIds = ref<Record<string, boolean>>({});

/** 探测各已安装包根是否存在 docs/usage.md（未安装包没有本地手册文件，不探测）。 */
async function loadHandbookAvailability(): Promise<void> {
  const next: Record<string, boolean> = {};
  await Promise.all(
    localPacks.value.map(async (pack) => {
      if (!packSupportedHere(pack.id)) return;
      try {
        next[pack.id] = await invoke<boolean>(
          "extension_host_pack_usage_handbook_available",
          { packId: pack.id },
        );
      } catch {
        next[pack.id] = false;
      }
    }),
  );
  handbookAvailableIds.value = next;
}

function handbookVisible(row: PackRow): boolean {
  return packUsageHandbookEntryVisible(
    Boolean(row.installed && handbookAvailableIds.value[row.id]),
  );
}

function openHandbook(row: PackRow): void {
  openPackUsageHandbook(row.id);
}

/** ===== 异步安装 job（enqueue 立即返回 + 事件驱动，见 state/packInstallJobs.ts）===== */
/** 全部 running job：横幅逐条展示，批量并行时可能不止一条。 */
const runningJobs = computed(() => runningPackInstallJobs());
/** 全局忙：同步单步操作 / 批量 / 任一安装 job 在跑。页头与批量条按它禁用。 */
const anyBusy = computed(
  () => busyId.value !== null || batchRunning.value || runningJobs.value.length > 0,
);
/** 行级忙：同步操作粗粒度互斥（沿用旧语义），安装 job 只锁自己那行（异步独立性）。 */
function rowBusy(id: string): boolean {
  return busyId.value !== null || runningInstallJobFor(id) !== null;
}
/** job 相位文案（单行按钮与横幅共用）。 */
function jobPhaseLabel(job: PackInstallJobSnapshot): string {
  switch (job.phase) {
    case "downloading":
      return t("extensions.installPhaseDownloading");
    case "installing":
      return t("extensions.installPhaseInstalling");
    case "ensuring":
      return t("extensions.installPhaseEnsuring");
  }
}
function packNameOf(packId: string): string {
  return rows.value.find((r) => r.id === packId)?.name ?? packId;
}

/** packId → 本次发起安装的语境；job 终态时决定 toast 措辞（单装逐条）还是进批量汇总。 */
type JobContext = { batch: boolean; reinstall: boolean; name: string };
const jobContext = new Map<string, JobContext>();
/** 已处理过终态的 jobId：防重复 toast；快照恢复出的旧终态只静默标记。 */
const handledJobIds = new Set<string>();

/** 批量执行的记账（非响应式；展示用 batchProgress / batchRunning）。 */
type BatchRun = {
  total: number;
  settled: number;
  ok: number;
  failedNames: string[];
  ensureFailed: number;
  /** 仍待终态的 feed job 对应 packId（managed 行直接 promise，不进这里）。 */
  feedPending: Set<string>;
};
let batchRun: BatchRun | null = null;

function syncBatchProgress(run: BatchRun): void {
  batchProgress.value = { done: run.settled, total: run.total, name: "" };
}

function maybeFinishBatch(run: BatchRun): void {
  if (run.settled < run.total || batchRun !== run) return;
  batchRun = null;
  batchProgress.value = null;
  batchRunning.value = false;
  if (run.failedNames.length) {
    toastError(t("extensions.batchFailed", { names: run.failedNames.join("、") }));
  }
  if (run.ensureFailed) {
    toastInfo(t("extensions.batchEnsureDeferred", { count: run.ensureFailed }));
  }
  toastSuccess(t("extensions.batchDone", { ok: run.ok, fail: run.failedNames.length }));
  clearBatchSelection();
  void refresh();
  void reloadContributions();
}

/** job 终态的统一处理：单装逐条 toast + 刷新；批量进汇总计数，收尾交给 maybeFinishBatch。
 * 没有语境的终态（恢复快照后完成 / 非本会话发起）不 toast，只保证列表刷新。 */
function handleTerminalJob(job: PackInstallJobSnapshot): void {
  const ctx = jobContext.get(job.packId);
  jobContext.delete(job.packId);
  const completion = classifyJobCompletion(job);
  if (ctx?.batch) {
    const run = batchRun;
    if (!run || !run.feedPending.has(job.packId)) return;
    run.feedPending.delete(job.packId);
    run.settled++;
    if (completion.kind === "failed") run.failedNames.push(ctx.name);
    else {
      run.ok++;
      if (completion.ensureDeferred) run.ensureFailed++;
    }
    syncBatchProgress(run);
    maybeFinishBatch(run);
    return;
  }
  if (!ctx) return;
  if (completion.kind === "failed") {
    toastError(job.error ?? t("extensions.errorInstallFailed"));
    return;
  }
  const result = job.result;
  const id = result?.pack?.id ?? job.packId;
  toastSuccess(
    result?.updated
      ? t("extensions.noticePackUpdated", { id, version: result?.pack?.version ?? "" })
      : ctx.reinstall
        ? t("extensions.noticePackReinstalled", { id })
        : t("extensions.noticePackInstalled", { id }),
  );
  if (completion.ensureDeferred) {
    toastInfo(t("extensions.noticePackEnsureDeferred", { error: job.ensureError ?? "" }));
  }
}

/** 响应式 job 表变化 → 处理新终态 + 刷新列表（任何 job 落地都让三源列表对齐新事实）。 */
watch(packInstallJobs, () => {
  let finishedCount = 0;
  for (const job of packInstallJobs().values()) {
    if (job.status === "running" || handledJobIds.has(job.jobId)) continue;
    handledJobIds.add(job.jobId);
    finishedCount++;
    handleTerminalJob(job);
  }
  if (finishedCount) {
    void refresh();
    void reloadContributions();
  }
});

const FILTERS = ["all", "installed", "available", "updates"] as const;
type FilterId = (typeof FILTERS)[number];
const activeFilter = ref<FilterId>("all");

function invokeErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** packId → 该扩展声明的钩子（v2：动作按钮的数据源）。 */
const hooksByPack = computed<Record<string, FeaturePackHookContribution[]>>(() => {
  const map: Record<string, FeaturePackHookContribution[]> = {};
  for (const hook of getHookExtras()) {
    (map[hook.packId] ??= []).push(hook);
  }
  return map;
});

function hooksFor(packId: string): FeaturePackHookContribution[] {
  return hooksByPack.value[packId] ?? [];
}

/** 三源按 packId 合成一张表——这是「去重」的核心：同名包只出现一行。 */
const rows = computed<PackRow[]>(() => {
  const byId = new Map<string, PackRow>();
  const feedById = new Map(feedPacks.value.map((f) => [f.packId, f]));

  for (const pack of localPacks.value) {
    if (!packSupportedHere(pack.id)) continue; // OS-only pack from a previous build
    const feed = feedById.get(pack.id);
    const rec = managed.value[pack.id];
    const managedUpgrade = rec && rec.mode === "managed" && rec.availableVersion;
    const feedUpgrade =
      feed && feed.installed && feed.installedVersion && feed.installedVersion !== feed.version;
    let updateKind: PackRow["updateKind"] = null;
    let updateTo: string | null = null;
    if (feedUpgrade && feed) {
      updateKind = "feed";
      updateTo = feed.version;
    } else if (managedUpgrade && rec) {
      updateKind = "managed";
      updateTo = rec.availableVersion;
    }
    const status: PackStatus =
      pack.state === "crashed"
        ? "crashed"
        : updateKind
          ? "update"
          : pack.state === "enabled"
            ? "enabled"
            : pack.state === "disabled"
              ? "disabled"
              : "installed";
    byId.set(pack.id, {
      id: pack.id,
      name: officialName(pack.id, locale.value) ?? pack.name,
      version: pack.version,
      installed: true,
      status,
      updateTo,
      updateKind,
      source: feed ? "both" : "local",
      installPath: pack.installPath,
      lastError: pack.lastError,
      lazyActivation: pack.lazyActivation === true,
    });
  }

  for (const feed of feedPacks.value) {
    if (!packSupportedHere(feed.packId)) continue; // 宿主不支持的 OS 专属 pack
    if (byId.has(feed.packId)) continue; // 本机已有 → 上面的行已合并 feed 信息
    byId.set(feed.packId, {
      id: feed.packId,
      name: officialName(feed.packId, locale.value) ?? feed.name,
      version: feed.version,
      installed: feed.installed,
      status: feed.installed ? (feed.enabled ? "enabled" : "installed") : "available",
      updateTo: feed.installed && feed.installedVersion !== feed.version ? feed.version : null,
      updateKind:
        feed.installed && feed.installedVersion && feed.installedVersion !== feed.version
          ? "feed"
          : null,
      source: "feed",
      installPath: "",
      lastError: null,
      lazyActivation: false,
    });
  }

  // 需要关注（crashed / 有更新）靠前，其次已装，最后是可安装的。
  const rank: Record<PackStatus, number> = {
    crashed: 0,
    update: 1,
    enabled: 2,
    disabled: 3,
    installed: 4,
    available: 5,
  };
  return [...byId.values()].sort(
    (a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name),
  );
});

const updateCount = computed(() => rows.value.filter((r) => r.status === "update").length);

const filteredRows = computed(() => {
  switch (activeFilter.value) {
    case "installed":
      return rows.value.filter((r) => r.installed);
    case "available":
      return rows.value.filter((r) => !r.installed);
    case "updates":
      return rows.value.filter((r) => r.status === "update");
    default:
      return rows.value;
  }
});

const counts = computed(() => ({
  all: rows.value.length,
  installed: rows.value.filter((r) => r.installed).length,
  available: rows.value.filter((r) => !r.installed).length,
  updates: updateCount.value,
}));

/** 选中数只数当前列表里还存在的行（筛选/刷新后不留幽灵选中）。 */
const selectedCount = computed(
  () => rows.value.filter((r) => selectedIds.value.has(r.id)).length,
);
const eligiblePrimaryIds = computed(() =>
  batchEligibleIds(rows.value, selectedIds.value, "primary"),
);
const eligibleReinstallIds = computed(() =>
  batchEligibleIds(rows.value, selectedIds.value, "reinstall"),
);

function isFocused(row: PackRow): boolean {
  return Boolean(props.focusPackId) && row.id === props.focusPackId;
}

const busyRow = computed(() => rows.value.find((r) => r.id === busyId.value) ?? null);

function statusLabel(status: PackStatus): string {
  switch (status) {
    case "enabled":
      return t("extensions.storeEnabled");
    case "disabled":
      return t("extensions.packState.disabled");
    case "installed":
      return t("extensions.storeInstalled");
    case "crashed":
      return t("extensions.packState.crashed");
    case "update":
      return t("extensions.storeOutdated");
    case "available":
      return t("extensions.storeAvailable");
  }
}

function statusChipClass(status: PackStatus): string {
  switch (status) {
    case "enabled":
      return "fluent-chip--ok";
    case "update":
    case "crashed":
      return status === "crashed" ? "fluent-chip--down" : "fluent-chip--warn";
    case "disabled":
    case "installed":
    case "available":
      return "fluent-chip--stub";
  }
}

async function refresh() {
  if (!loadedOnce.value) loading.value = true;
  error.value = null;
  try {
    localPacks.value = await invoke<InstalledPack[]>("extension_host_list_packs");
  } catch (err) {
    error.value = invokeErrorMessage(err);
    localPacks.value = [];
  }
  try {
    feedPacks.value = await invoke<InstallablePack[]>("extension_host_list_installable");
    feedError.value = null;
  } catch (err) {
    feedPacks.value = [];
    feedError.value = invokeErrorMessage(err);
  }
  await loadManaged();
  await loadHandbookAvailability();
  loading.value = false;
  loadedOnce.value = true;
}

async function loadManaged() {
  try {
    const records = await invoke<ManagedDep[]>("managed_dependency_list");
    const map: Record<string, ManagedDep> = {};
    for (const r of records) map[r.packId] = r;
    managed.value = map;
  } catch {
    managed.value = {};
  }
}

/** dev 模式：读 health_get.devBuild 决定是否启用 feed 切换器；启用则顺带读当前 feed 归类。 */
async function initFeedSwitcher(): Promise<void> {
  try {
    const health = await invoke<{ devBuild: boolean }>("health_get");
    devBuild.value = health.devBuild === true;
  } catch {
    devBuild.value = false;
    return;
  }
  if (devBuild.value) {
    await loadFeedSource();
    void loadFeedServerStatus();
  }
}

async function loadFeedSource(): Promise<void> {
  try {
    const feed = await invoke<{ manifestUrl: string }>("managed_dependency_get_feed");
    feedKind.value = feedSourceKindOf(feed);
  } catch {
    feedKind.value = "none";
  }
}

function feedSourceLabel(): string {
  switch (feedKind.value) {
    case "online":
      return t("extensions.feedSourceOnline");
    case "local":
      return t("extensions.feedSourceLocal");
    case "custom":
      return t("extensions.feedSourceCustom");
    default:
      return t("extensions.feedSourceNone");
  }
}

/** 一键切换 feed 源（dev 模式专用）：写预设配置 → 重读归类 → 重拉列表。 */
async function switchFeed(target: "local" | "online") {
  if (switchingFeed.value) return;
  const preset = target === "local" ? LOCAL_FEED_PRESET : ONLINE_FEED_PRESET;
  switchingFeed.value = true;
  try {
    await invoke("managed_dependency_set_feed", {
      manifestUrl: preset.manifestUrl,
      fallbackManifestUrl: preset.fallbackManifestUrl,
      allowHosts: [...preset.allowHosts],
    });
    await loadFeedSource();
    toastSuccess(t("extensions.noticeFeedSwitched", { source: feedSourceLabel() }));
    await refresh();
  } catch (err) {
    toastError(invokeErrorMessage(err));
  } finally {
    switchingFeed.value = false;
  }
}

/** ===== dev 模式：本地 dogfood feed 服务（127.0.0.1:8078 静态服务 .afm-local-feed）===== */
/** 服务状态：null = 未知（未加载 / 非 dev）。owned=false 且 running=true 表示外部进程占用。 */
const feedServer = ref<{ running: boolean; owned: boolean } | null>(null);
const feedServerBusy = ref(false);

async function loadFeedServerStatus(): Promise<void> {
  try {
    feedServer.value = await invoke<{ running: boolean; owned: boolean }>("dev_feed_server_status");
  } catch {
    feedServer.value = null;
  }
}

function feedServerStateLabel(): string {
  const status = feedServer.value;
  if (!status) return "…";
  if (!status.running) return t("extensions.feedServerStopped");
  return status.owned ? t("extensions.feedServerRunning") : t("extensions.feedServerRunningExternal");
}

/** 启动本地 feed 服务：起 8078 → 刷新状态与列表（商店此刻起可连）。 */
async function startFeedServer(): Promise<void> {
  if (feedServerBusy.value) return;
  feedServerBusy.value = true;
  try {
    feedServer.value = await invoke<{ running: boolean; owned: boolean }>("dev_feed_server_start");
    toastSuccess(t("extensions.noticeFeedServerStarted"));
    await refresh();
  } catch (err) {
    toastError(invokeErrorMessage(err));
  } finally {
    feedServerBusy.value = false;
  }
}

/** 停止本地 feed 服务（只停本应用拉起的；外部进程占用时后端报错并 toast）。 */
async function stopFeedServer(): Promise<void> {
  if (feedServerBusy.value) return;
  feedServerBusy.value = true;
  try {
    feedServer.value = await invoke<{ running: boolean; owned: boolean }>("dev_feed_server_stop");
    toastSuccess(t("extensions.noticeFeedServerStopped"));
    await refresh();
  } catch (err) {
    toastError(invokeErrorMessage(err));
  } finally {
    feedServerBusy.value = false;
  }
}

// --- dev mode：仓库 packs 目录热加载全局开关（devBuild 门控的独立卡片） ---

const devModeBusy = ref(false);

/**
 * 一键开/关扩展开发模式：开 = 安装并监视仓库 packs 目录的全部扩展包，
 * 之后保存源文件即自动重装；关 = 停全部监视（已装 pack 保留）。
 */
async function toggleDevMode(event: Event): Promise<void> {
  if (devModeBusy.value) return;
  const box = event.target as HTMLInputElement;
  const enabled = box.checked;
  devModeBusy.value = true;
  try {
    await setPackDevMode(enabled);
    toastSuccess(t(enabled ? "extensions.devModeNoticeOn" : "extensions.devModeNoticeOff"));
    await refresh();
    await reloadContributions();
  } catch (err) {
    box.checked = !enabled; // 开关失败：回滚 checkbox 到真实状态。
    toastError(invokeErrorMessage(err));
  } finally {
    devModeBusy.value = false;
  }
}

async function checkAllUpdates() {
  checking.value = true;
  error.value = null;
  try {
    const records = await invoke<ManagedDep[]>("managed_dependency_check_all_updates");
    const map: Record<string, ManagedDep> = {};
    for (const r of records) map[r.packId] = r;
    managed.value = map;
    // 同时刷新 feed，让「有更新」在托管与商店两个来源都对齐。
    try {
      feedPacks.value = await invoke<InstallablePack[]>("extension_host_list_installable");
      feedError.value = null;
    } catch (err) {
      feedError.value = invokeErrorMessage(err);
    }
    toastSuccess(t("extensions.noticeCheckedUpdates"));
  } catch (err) {
    error.value = invokeErrorMessage(err);
  } finally {
    checking.value = false;
  }
}

function toggleBatchSelect(id: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  const next = new Set(selectedIds.value);
  if (checked) next.add(id);
  else next.delete(id);
  selectedIds.value = next;
}

/** 「全选有更新」：在已有选择上追加（不去掉用户手动勾上的其他行）。 */
function selectAllUpdates() {
  const next = new Set(selectedIds.value);
  for (const id of updatableIds(rows.value)) next.add(id);
  selectedIds.value = next;
}

function clearBatchSelection() {
  selectedIds.value = new Set();
}

/** 批量更新/重装：并行执行与行内按钮同一套后端，全部落地后一次汇总、一次刷新。
 * primary = 更新/安装（托管升级行并行 managed_dependency_upgrade，其余行并行
 * enqueue 异步安装 job——进度走 job 事件）；reinstall = 已装且 feed 里有的行同版本重装
 * （local-only 行批量没有文件夹选择器，不参与，见 packBatch.ts 资格判定）。 */
async function runBatch(mode: PackBatchMode) {
  if (batchRunning.value || anyBusy.value) return;
  const ids = batchEligibleIds(rows.value, selectedIds.value, mode);
  if (!ids.length) {
    toastInfo(t("extensions.batchEmpty"));
    return;
  }
  const run: BatchRun = {
    total: 0,
    settled: 0,
    ok: 0,
    failedNames: [],
    ensureFailed: 0,
    feedPending: new Set(),
  };
  const managedIds: string[] = [];
  for (const id of ids) {
    const row = rows.value.find((r) => r.id === id);
    if (!row) continue;
    run.total++;
    if (mode === "primary" && row.updateKind === "managed") {
      managedIds.push(id);
    } else {
      run.feedPending.add(id);
      jobContext.set(id, { batch: true, reinstall: mode === "reinstall", name: row.name });
    }
  }
  if (!run.total) return;
  batchRun = run;
  batchRunning.value = true;
  syncBatchProgress(run);
  // 托管升级行：仍是 await 的命令（后端整段做完才返回），多行并行互不阻塞。
  for (const id of managedIds) {
    void invoke("managed_dependency_upgrade", { id })
      .then(() => {
        run.ok++;
      })
      .catch(() => {
        run.failedNames.push(packNameOf(id));
      })
      .finally(() => {
        run.settled++;
        syncBatchProgress(run);
        maybeFinishBatch(run);
      });
  }
  // feed 行：并行 enqueue，终态由 job 事件 watcher 记账。
  for (const id of [...run.feedPending]) {
    try {
      await enqueuePackInstall(id);
    } catch (err) {
      run.feedPending.delete(id);
      jobContext.delete(id);
      run.failedNames.push(packNameOf(id));
      run.settled++;
      syncBatchProgress(run);
      maybeFinishBatch(run);
    }
  }
}

/** 安装 / 更新是同一个动作：feed 里同 id 再装一次由宿主按 update 处理。
 * 全链路异步：enqueue 后立即返回，进度/终态走 job 事件（横幅 + 终态 toast）。
 * reinstall=true 用于同版本重装（修扩展页损坏等），终态 toast 语境不同。 */
async function installOrUpdateFromFeed(row: PackRow, reinstall = false) {
  if (rowBusy(row.id)) return;
  jobContext.set(row.id, { batch: false, reinstall, name: row.name });
  try {
    await enqueuePackInstall(row.id);
  } catch (err) {
    jobContext.delete(row.id);
    toastError(invokeErrorMessage(err));
  }
}

async function upgradeManaged(row: PackRow) {
  if (busyId.value) return;
  busyId.value = row.id;
  error.value = null;
  try {
    await invoke("managed_dependency_upgrade", { id: row.id });
    toastSuccess(t("extensions.noticePackUpgraded", { id: row.id }));
    await loadManaged();
    await refresh();
  } catch (err) {
    error.value = invokeErrorMessage(err);
  } finally {
    busyId.value = null;
  }
}

/** 主操作按钮：装 / 更新（feed 覆盖）。托管升级也走同一入口，按后端分派。 */
async function primaryAction(row: PackRow) {
  if (row.updateKind === "managed") {
    await upgradeManaged(row);
    return;
  }
  await installOrUpdateFromFeed(row);
}

function primaryLabel(row: PackRow): string {
  const job = runningInstallJobFor(row.id);
  if (job) {
    return jobPhaseLabel(job);
  }
  if (busyId.value === row.id) {
    return row.installed ? t("extensions.storeUpdating") : t("extensions.storeInstalling");
  }
  return row.installed ? t("extensions.storeUpdate") : t("extensions.storeInstall");
}

/** 未安装的行：主按钮先展开来源选择器，而不是直接开装（本地 vs feed 由用户挑）。 */
function beginInstall(row: PackRow) {
  installSourceFor.value = row.id;
}

function cancelInstallSource() {
  installSourceFor.value = null;
}

async function installFromFeedChoice(row: PackRow) {
  installSourceFor.value = null;
  await installOrUpdateFromFeed(row);
}

async function installFromLocalChoice(row: PackRow) {
  installSourceFor.value = null;
  await installPackFromLocalPath(row.id);
}

/** 重装：同 id 覆盖安装（宿主会停 sidecar、就地替换目录、保留启用状态）。
 * feed 里有的包直接重下；纯本地来源的包走文件选择（带 expectedId 校验防装错）。 */
async function reinstallPack(row: PackRow) {
  if (row.source === "both") {
    await installOrUpdateFromFeed(row, true);
  } else {
    await installPackFromLocalPath(row.id);
  }
}

function packEnabledStateOf(id: string): boolean {
  return localPacks.value.find((p) => p.id === id)?.state === "enabled";
}

function packLazyActivationOf(id: string): boolean {
  return localPacks.value.find((p) => p.id === id)?.lazyActivation === true;
}

async function setPackEnabled(id: string, enabled: boolean) {
  if (busyId.value || runningInstallJobFor(id)) return;
  busyId.value = id;
  error.value = null;
  try {
    await invoke("extension_host_set_pack_enabled", { id, enabled });
    toastSuccess(
      enabled ? t("extensions.noticePackEnabled", { id }) : t("extensions.noticePackDisabled", { id }),
    );
    await refresh();
    await reloadContributions();
    // 按需加载的扩展启用后先保持休眠：等打开页面 / 触发动作 / 显式启动再拉起服务。
    if (enabled && packEnabledStateOf(id) && !packLazyActivationOf(id)) {
      try {
        await invoke("managed_dependency_ensure", { id });
      } catch (err) {
        toastInfo(t("extensions.noticePackEnsureDeferred", { error: invokeErrorMessage(err) }));
      }
    }
  } catch (err) {
    error.value = invokeErrorMessage(err);
  } finally {
    busyId.value = null;
  }
}

function onPackEnabledChange(row: PackRow, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  void setPackEnabled(row.id, checked);
}

/** 切换按需加载（默认关 = 随应用启动预热）。开启不杀正在跑的服务；关闭后立即 ensure 恢复预热。 */
async function onPackLazyChange(row: PackRow, event: Event) {
  const box = event.target as HTMLInputElement;
  const lazy = box.checked;
  if (rowBusy(row.id)) {
    box.checked = !lazy;
    return;
  }
  busyId.value = row.id;
  error.value = null;
  try {
    await invoke("extension_host_set_pack_lazy", { id: row.id, lazy });
    toastSuccess(
      t(lazy ? "extensions.noticePackLazyOn" : "extensions.noticePackLazyOff", { id: row.id }),
    );
    await refresh();
    if (!lazy && packEnabledStateOf(row.id)) {
      try {
        await invoke("managed_dependency_ensure", { id: row.id });
      } catch (err) {
        toastInfo(t("extensions.noticePackEnsureDeferred", { error: invokeErrorMessage(err) }));
      }
    }
  } catch (err) {
    box.checked = !lazy; // 保存失败：回滚 checkbox 到真实状态。
    error.value = invokeErrorMessage(err);
  } finally {
    busyId.value = null;
  }
}

async function uninstallPack(row: PackRow) {
  const confirmed = await openConfirmDialog({
    title: t("extensions.uninstallPackTitle"),
    message: t("extensions.uninstallPackMessage", { name: row.name, id: row.id }),
    confirmLabel: t("extensions.uninstall"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed.confirmed) return;
  if (busyId.value || runningInstallJobFor(row.id)) return;
  busyId.value = row.id;
  error.value = null;
  try {
    await invoke("extension_host_uninstall_pack", { id: row.id });
    toastSuccess(t("extensions.noticePackUninstalled", { id: row.id }));
    await refresh();
    await reloadContributions();
  } catch (err) {
    error.value = invokeErrorMessage(err);
  } finally {
    busyId.value = null;
  }
}

/** 本地安装（文件夹 / zip）：feed 之外的补充入口，保持「同 id = update」。 */
async function installPackFromLocalPath(expectedId?: string) {
  if (busyId.value) return;
  const picked = await open({
    directory: true,
    multiple: false,
    title: t("extensions.installPathTitle"),
  });
  let sourcePath = typeof picked === "string" ? picked.trim() : "";
  if (!sourcePath) {
    const prompted = await openPromptDialog({
      title: t("extensions.installPathTitle"),
      message: t("extensions.installPathHint"),
      label: t("extensions.installPathLabel"),
      placeholder: t("extensions.installPathPlaceholder"),
      confirmLabel: t("extensions.installFromFolder"),
      cancelLabel: t("common.cancel"),
    });
    if (!prompted.confirmed) return;
    sourcePath = prompted.value.trim();
  }
  if (!sourcePath) return;
  busyId.value = "__local__";
  error.value = null;
  try {
    const result = await invoke<PackInstallResult>("extension_host_install_pack", { sourcePath });
    if (!result.success) {
      error.value = result.error ?? t("extensions.errorInstallFailed");
      return;
    }
    const id = result.pack?.id ?? "";
    // 从某一行展开的来源选择器进来时，本地文件里其实是另一个 pack → 明确告知，
    // 不假装装的是用户点的那一行（安装结果仍会作为它自己的新行出现在列表里）。
    if (expectedId && result.pack && result.pack.id !== expectedId) {
      toastInfo(
        t("extensions.installSourceMismatch", { actual: result.pack.id, expected: expectedId }),
      );
    } else {
      toastSuccess(
        result.updated
          ? t("extensions.noticePackUpdated", { id, version: result.pack?.version ?? "" })
          : t("extensions.noticePackInstalled", { id }),
      );
    }
    await refresh();
    await reloadContributions();
    if (result.pack?.state === "enabled" && !packLazyActivationOf(id)) {
      try {
        await invoke("managed_dependency_ensure", { id });
      } catch (err) {
        toastInfo(t("extensions.noticePackEnsureDeferred", { error: invokeErrorMessage(err) }));
      }
    }
  } catch (err) {
    error.value = invokeErrorMessage(err);
  } finally {
    busyId.value = null;
  }
}

function filterLabel(id: FilterId): string {
  const base = {
    all: t("extensions.packsFilterAll"),
    installed: t("extensions.packsFilterInstalled"),
    available: t("extensions.packsFilterAvailable"),
    updates: t("extensions.packsFilterUpdates"),
  }[id];
  return id === "updates" && counts.value.updates > 0 ? `${base} (${counts.value.updates})` : base;
}

function scrollToFocus(): void {
  if (!props.focusPackId) return;
  void nextTick(() => {
    document
      .querySelector<HTMLElement>(`[data-pack-row="${props.focusPackId}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

/** 「安装」只该发生一次：消费掉 autoInstall 标记，避免返回/重挂载时又跑一遍。 */
async function maybeAutoStart(): Promise<void> {
  if (!props.autoInstall || autoStarted.value) return;
  const row = rows.value.find((r) => r.id === props.focusPackId);
  if (!row) return;
  autoStarted.value = true;
  await router.replace({ path: "/extensions/packs", query: { pack: row.id } });
  if (!row.installed || row.status === "update") {
    await primaryAction(row);
  }
}

defineExpose({ refresh });

onMounted(() => {
  void hydrateFeaturePackContributions();
  // 异步安装 job：恢复快照 + 订阅事件（响应式表驱动横幅/禁用态，终态由 watcher 收口）。
  void ensurePackInstallJobsStarted();
  void refresh().then(scrollToFocus).then(() => maybeAutoStart());
  void initFeedSwitcher();
});
</script>

<template>
  <div class="packs-section">
    <div class="row-head">
      <h3 class="section-title">
        <span class="fluent-icon-wash"><FluentIcon name="library" size="md" /></span>
        {{ t("extensions.packsTitle") }}
      </h3>
      <div class="actions">
        <div
          v-if="devBuild"
          class="feed-source"
          role="group"
          :aria-label="t('extensions.feedSourceLabel')"
        >
          <span class="fluent-chip fluent-chip--stub feed-source-chip">
            {{ t("extensions.feedSourceLabel") }}: {{ feedSourceLabel() }}
          </span>
          <button
            class="fluent-control"
            type="button"
            :disabled="switchingFeed || feedKind === 'local'"
            @click="switchFeed('local')"
          >{{ t("extensions.feedSwitchToLocal") }}</button>
          <button
            class="fluent-control"
            type="button"
            :disabled="switchingFeed || feedKind === 'online'"
            @click="switchFeed('online')"
          >{{ t("extensions.feedSwitchToOnline") }}</button>
          <span class="fluent-chip fluent-chip--stub feed-source-chip">
            {{ t("extensions.feedServerLabel") }}: {{ feedServerStateLabel() }}
          </span>
          <button
            class="fluent-control"
            type="button"
            :disabled="feedServerBusy || feedServer?.running === true"
            @click="startFeedServer"
          >{{ t("extensions.feedServerStart") }}</button>
          <button
            v-if="feedServer?.owned"
            class="fluent-control"
            type="button"
            :disabled="feedServerBusy"
            @click="stopFeedServer"
          >{{ t("extensions.feedServerStop") }}</button>
        </div>
        <button
          class="fluent-control"
          type="button"
          :disabled="checking || anyBusy"
          @click="checkAllUpdates"
        >{{ checking ? t("extensions.checkingUpdates") : t("extensions.checkUpdates") }}</button>
        <button
          class="fluent-control"
          type="button"
          :disabled="anyBusy"
          @click="installPackFromLocalPath()"
        >{{ t("extensions.installFromFolder") }}</button>
      </div>
    </div>

    <p class="fluent-page-meta">{{ t("extensions.packsSectionMeta") }}</p>

    <!-- dev mode：仓库 packs 目录热加载全局开关（仅 dev 构建）。 -->
    <div v-if="devBuild" class="dev-link-card fluent-surface">
      <label class="dev-link-head dev-mode-toggle">
        <input
          type="checkbox"
          class="fluent-field-check"
          :checked="devModeEnabled === true"
          :disabled="devModeBusy"
          @change="toggleDevMode"
        >
        <span class="fluent-chip fluent-chip--ok">DEV</span>
        <span class="dev-link-title">{{ t("extensions.devModeTitle") }}</span>
      </label>
      <p class="dev-link-hint">{{ t("extensions.devModeHint") }}</p>
      <div v-if="devModeEnabled" class="dev-mode-packs">
        <span
          v-for="pack in devModePacks"
          :key="pack.packId"
          class="fluent-chip fluent-chip--ok"
          :title="pack.sourceDir"
        >{{ pack.packId }}</span>
      </div>
    </div>

    <p
      v-for="job in runningJobs"
      v-show="!batchProgress"
      :key="job.jobId"
      class="fluent-banner fluent-banner--info"
      role="status"
      aria-live="polite"
    >{{ packNameOf(job.packId) }} · {{ jobPhaseLabel(job) }}</p>
    <p
      v-if="busyRow && !batchProgress && !runningJobs.length"
      class="fluent-banner fluent-banner--info"
      role="status"
      aria-live="polite"
    >
      {{ busyRow.name }} · {{ busyRow.installed ? t("extensions.storeUpdating") : t("extensions.storeInstalling") }}
    </p>
    <p
      v-if="batchProgress"
      class="fluent-banner fluent-banner--info"
      role="status"
      aria-live="polite"
    >{{ t("extensions.batchProgressParallel", { done: batchProgress.done, total: batchProgress.total }) }}</p>
    <p v-if="feedError" class="fluent-banner fluent-banner--warning" role="status">
      {{ t("extensions.storeUnavailable", { error: feedError }) }}
    </p>

    <div class="filter-chips" role="group" :aria-label="t('extensions.packsTitle')">
      <button
        v-for="id in FILTERS"
        :key="id"
        type="button"
        class="fluent-chip filter-chip"
        :class="{ 'filter-chip--active': activeFilter === id }"
        :aria-pressed="activeFilter === id"
        @click="activeFilter = id"
      >{{ filterLabel(id) }}</button>
    </div>

    <div
      v-if="rows.length"
      class="batch-bar"
      role="group"
      :aria-label="t('extensions.batchBarLabel')"
    >
      <button
        v-if="updateCount"
        class="fluent-chip filter-chip"
        type="button"
        :disabled="anyBusy"
        @click="selectAllUpdates"
      >{{ t("extensions.batchSelectUpdates") }}</button>
      <template v-if="selectedCount">
        <span class="fluent-page-meta batch-count">
          {{ t("extensions.batchSelected", { count: selectedCount }) }}
        </span>
        <button
          class="fluent-control fluent-control--accent"
          type="button"
          :disabled="anyBusy || !eligiblePrimaryIds.length"
          @click="runBatch('primary')"
        >{{ t("extensions.batchRunPrimary") }}</button>
        <button
          class="fluent-control"
          type="button"
          :disabled="anyBusy || !eligibleReinstallIds.length"
          @click="runBatch('reinstall')"
        >{{ t("extensions.batchRunReinstall") }}</button>
        <button
          class="fluent-control"
          type="button"
          :disabled="busyId !== null || batchRunning"
          @click="clearBatchSelection"
        >{{ t("extensions.batchClear") }}</button>
      </template>
    </div>

    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>
    <p v-else-if="!rows.length" class="fluent-page-meta">{{ t("extensions.noPacks") }}</p>
    <p v-else-if="!filteredRows.length" class="fluent-page-meta">{{ t("extensions.packsFilterEmpty") }}</p>
    <ul v-else class="pack-list">
      <li
        v-for="row in filteredRows"
        :key="row.id"
        :data-pack-row="row.id"
        :class="{ 'pack-row--focus': isFocused(row) }"
      >
        <div class="pack-main">
          <input
            type="checkbox"
            class="fluent-field-check pack-batch-check"
            :checked="selectedIds.has(row.id)"
            :disabled="busyId !== null || batchRunning"
            :aria-label="t('extensions.batchSelectRow', { name: row.name })"
            @change="toggleBatchSelect(row.id, $event)"
          />
          <span class="fluent-icon-wash"><FluentIcon :name="capabilityIconForPack(row.id)" size="md" /></span>
          <div class="pack-info">
            <strong>{{ row.name }}</strong>
            <span class="fluent-page-meta"> {{ row.id }} · v{{ row.version }}</span>
            <span
              class="fluent-chip fluent-chip--status state-chip"
              :class="statusChipClass(row.status)"
            >{{ statusLabel(row.status) }}</span>
            <span v-if="row.source === 'feed'" class="fluent-page-meta pack-source">
              {{ t("extensions.packsFromFeed") }}
            </span>
            <p v-if="row.installPath" class="fluent-page-meta pack-path" :title="row.installPath">
              {{ row.installPath }}
            </p>
            <p v-if="row.lastError" class="fluent-banner fluent-banner--error inline">
              {{ row.lastError }}
            </p>
          </div>
        </div>
        <div class="actions pack-actions">
          <label v-if="row.installed && row.status !== 'crashed'" class="pack-toggle">
            <input
              type="checkbox"
              class="fluent-field-check"
              :checked="row.status === 'enabled'"
              :disabled="rowBusy(row.id)"
              @change="onPackEnabledChange(row, $event)"
            />
            <span>{{ t("extensions.packEnable") }}</span>
          </label>
          <label
            v-if="row.installed && row.status !== 'crashed'"
            class="pack-toggle"
            :title="t('extensions.packLazyActivationHint')"
          >
            <input
              type="checkbox"
              class="fluent-field-check"
              :checked="row.lazyActivation"
              :disabled="rowBusy(row.id)"
              @change="onPackLazyChange(row, $event)"
            />
            <span>{{ t("extensions.packLazyActivation") }}</span>
          </label>
          <button
            v-if="handbookVisible(row)"
            class="fluent-control"
            type="button"
            @click="openHandbook(row)"
          >{{ t("extensions.openUsageHandbook") }}</button>
          <button
            v-if="row.status === 'update'"
            class="fluent-control fluent-control--accent"
            type="button"
            :disabled="rowBusy(row.id)"
            @click="primaryAction(row)"
          >{{ primaryLabel(row) }}</button>
          <div
            v-else-if="row.status === 'available'"
            class="install-primary"
          >
            <div
              v-if="installSourceFor === row.id"
              class="install-source"
              role="group"
              :aria-label="t('extensions.installSourceTitle')"
            >
              <span class="install-source-hint">{{ t("extensions.installSourceTitle") }}</span>
              <button
                class="fluent-control fluent-control--accent"
                type="button"
                :disabled="rowBusy(row.id)"
                @click="installFromFeedChoice(row)"
              >{{ t("extensions.installSourceFeed") }}</button>
              <button
                class="fluent-control"
                type="button"
                :disabled="rowBusy(row.id)"
                @click="installFromLocalChoice(row)"
              >{{ t("extensions.installSourceLocal") }}</button>
              <button
                class="fluent-control"
                type="button"
                @click="cancelInstallSource"
              >{{ t("common.cancel") }}</button>
            </div>
            <button
              v-else
              class="fluent-control fluent-control--accent"
              type="button"
              :disabled="rowBusy(row.id)"
              @click="beginInstall(row)"
            >{{ t("extensions.storeInstall") }}</button>
          </div>
          <button
            v-if="row.installed && row.updateKind !== 'managed'"
            class="fluent-control"
            type="button"
            :disabled="rowBusy(row.id)"
            @click="reinstallPack(row)"
          >{{ t("extensions.reinstall") }}</button>
          <button
            v-if="row.installed"
            class="fluent-control"
            type="button"
            :disabled="rowBusy(row.id)"
            @click="uninstallPack(row)"
          >{{ t("extensions.uninstall") }}</button>
        </div>
        <ExtensionActionsPanel
          v-if="hooksFor(row.id).length"
          class="pack-hooks"
          :pack-id="row.id"
          :hooks="hooksFor(row.id)"
          :disabled="row.status !== 'enabled'"
        />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.packs-section {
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
.feed-source {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-xs);
}
.feed-source-chip {
  min-height: 22px;
  pointer-events: none;
  cursor: default;
  font-size: var(--fluent-font-size-caption);
}
.dev-link-card {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
}
.dev-link-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
}
.dev-link-title {
  font-weight: var(--fluent-font-weight-semibold);
  margin-right: auto;
}
.dev-link-hint {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}
.dev-mode-toggle {
  cursor: pointer;
}
.dev-mode-packs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-xs);
}
.filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
}
.filter-chip {
  cursor: pointer;
  border: var(--fluent-stroke-width) solid transparent;
  background: var(--fluent-color-fill-control);
}
.filter-chip:hover {
  background: var(--fluent-color-fill-control-hover);
}
.filter-chip--active {
  background: var(--fluent-color-fill-selected);
  border-color: var(--fluent-color-stroke-accent-soft);
  font-weight: var(--fluent-font-weight-semibold);
}
.batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-sm);
}
.batch-count {
  margin-right: var(--fluent-space-xs);
}
.pack-batch-check {
  margin-top: var(--fluent-space-xs);
}
.pack-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
}
.pack-list li {
  display: flex;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  flex-wrap: wrap;
  padding-bottom: var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}
.pack-row--focus {
  border-radius: var(--fluent-radius-md);
  box-shadow: inset 3px 0 0 var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-selected);
}
.pack-main {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  min-width: 0;
}
.pack-info {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  min-width: 0;
}
.pack-source {
  font-size: var(--fluent-font-size-caption);
}
.pack-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 40rem;
}
.pack-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-height: var(--fluent-control-height-standard);
}
.pack-actions {
  align-items: center;
}
.install-primary {
  display: flex;
  align-items: center;
}
.install-source {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-xs);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-layer-alt);
}
.install-source-hint {
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  margin-right: var(--fluent-space-xs);
}
.state-chip {
  min-height: 22px;
  pointer-events: none;
  cursor: default;
  font-size: var(--fluent-font-size-caption);
}
/* 动作面板独占一行：pack 行的左右两栏已占满，hooks 换行显示更易读。 */
.pack-hooks {
  flex-basis: 100%;
  margin-top: var(--fluent-space-sm);
}
.inline {
  margin-top: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
}
</style>
