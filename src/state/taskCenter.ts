// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 任务中心（右下角）：ADR 0036 把它拆成「进行中 / 记录」两个列表。
 * - 「进行中」只装正在执行、且有真实进度（字节或条目总量 > 0）的操作，跑完即移出；
 * - 「记录」是已完成操作的只读台账，默认七日一清、最多若干条；
 * - 只有带真实进度、且总字节 ≥ 体量门槛的操作才自动展开面板（delete/restore 不打断）；
 * - 撤销清理 / 失败回滚等系统内部动作 `ledger=false`，不进台账；
 * - copy/move/compress/extract/rename 支持取消（后端 cancel token 已就绪）。
 */

import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { legacyResultPath } from "./taskCenterPaths.ts";

export type LongTaskKind =
  | "copy"
  | "move"
  | "restore"
  | "delete"
  | "compress"
  | "extract"
  | "rename";

export type LongTaskStatus = "running" | "completed" | "failed" | "interrupted";

/** 进度展示单位：传输类按字节，压缩/解压/重命名按条目。 */
export type ProgressUnit = "bytes" | "items";

export type LongTask = {
  id: string;
  kind: LongTaskKind;
  status: LongTaskStatus;
  /** 首个来源名（列表行主标题用）。 */
  firstSourceName: string;
  sourceCount: number;
  destDir: string;
  bytesDone: number;
  bytesTotal: number;
  itemsDone: number;
  itemsTotal: number;
  startedAt: number;
  endedAt: number | null;
  error: string | null;
  resultCount: number;
  /** 完成后的目标条目全路径（点击任务行可跳转选中；FIL-70 扩展）。 */
  resultPaths: string[];
  /** 是否计入「记录」台账。撤销清理 / 失败回滚为 false（ADR 0036 D4）。 */
  ledger: boolean;
};

export type TaskCenterConfig = {
  /** 完成记录保留天数（七日一清，可调）。 */
  retentionDays: number;
  /** 历史最多保留条数（可调）。 */
  maxRecords: number;
  /** 自动展开的体量门槛（字节）：总字节小于此值不打断，只更新胶囊。0 = 不额外拦截。 */
  autoExpandMinBytes: number;
};

export type FileOpsProgressPayload = {
  taskId: string;
  phase: "start" | "progress" | "done";
  bytesDone: number;
  bytesTotal: number;
  itemsDone?: number;
  itemsTotal?: number;
  ok: boolean;
  error: string | null;
};

const TASKS_STORAGE_KEY = "afm.taskCenter.tasks.v1";
const CONFIG_STORAGE_KEY = "afm.taskCenter.config.v1";

export const DEFAULT_CONFIG: TaskCenterConfig = {
  retentionDays: 7,
  maxRecords: 200,
  autoExpandMinBytes: 0,
};

export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;
export const MIN_MAX_RECORDS = 10;
export const MAX_MAX_RECORDS = 1000;
export const MIN_AUTO_EXPAND_MIN_BYTES = 0;
export const MAX_AUTO_EXPAND_MIN_BYTES = 1024 * 1024 * 1024 * 1024; // 1 TiB

const DAY_MS = 86_400_000;

export const tasks = ref<LongTask[]>([]);
export const taskCenterConfig = ref<TaskCenterConfig>({ ...DEFAULT_CONFIG });

/** 同一任务多次 invoke（逐个来源处理）之间的累加基线；仅会话内有效。 */
type SegmentBase = { bytes: number; items: number };
const segmentBases = new Map<string, SegmentBase>();

const taskStartListeners = new Set<(id: string) => void>();
let initialized = false;
let taskIdSeq = 0;

const KINDS: LongTaskKind[] = [
  "copy",
  "move",
  "restore",
  "delete",
  "compress",
  "extract",
  "rename",
];

const CANCELLABLE_KINDS: LongTaskKind[] = [
  "copy",
  "move",
  "compress",
  "extract",
  "rename",
];

export function isLongTaskKind(value: unknown): value is LongTaskKind {
  return typeof value === "string" && (KINDS as string[]).includes(value);
}

/** 是否有真实进度（后端回传了字节或条目总量）。delete/restore 永远为 false。 */
export function hasRealProgress(task: LongTask): boolean {
  return task.bytesTotal > 0 || task.itemsTotal > 0;
}

/** 进行中的列表项：正在跑且有真实进度。delete/restore 不进这里（无进度）。 */
export const activeTasks = computed(() =>
  tasks.value
    .filter((task) => task.status === "running" && hasRealProgress(task))
    .sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id)),
);

/** 记录台账：已完成且计入台账，按结束/开始时间倒序。 */
export const recordTasks = computed(() =>
  tasks.value
    .filter((task) => task.status !== "running" && task.ledger)
    .sort((a, b) => {
      const aTime = a.endedAt ?? a.startedAt;
      const bTime = b.endedAt ?? b.startedAt;
      if (bTime !== aTime) return bTime - aTime;
      return a.id.localeCompare(b.id);
    }),
);

/** 兼容旧宿主：全部 running（含无进度的 delete/restore），仅供测试/汇总使用。 */
export const runningTasks = computed(() =>
  tasks.value.filter((task) => task.status === "running"),
);

/** 是否应在任务开始时自动展开右下角面板（真实进度 + 体量门槛）。 */
export function shouldAutoExpand(task: LongTask, config: TaskCenterConfig): boolean {
  if (!hasRealProgress(task)) return false;
  return task.bytesTotal >= config.autoExpandMinBytes;
}

/** 该 kind 在跑时是否支持取消（后端是否注册了 cancel token）。 */
export function kindCancellable(kind: LongTaskKind): boolean {
  return CANCELLABLE_KINDS.includes(kind);
}

/** 展示单位：传输类按字节；压缩/解压/重命名按条目；其余回退字节。 */
export function progressUnit(kind: LongTaskKind): ProgressUnit {
  if (kind === "compress" || kind === "extract" || kind === "rename") return "items";
  return "bytes";
}

/**
 * 进度百分比：按单位取分母。分母为 0 返回 null（不确定态）。
 * 有真实进度的操作一定有一条非零分母，因此不会再渲染 indeterminate 动画。
 */
export function taskPercent(task: LongTask): number | null {
  if (progressUnit(task.kind) === "items") {
    if (task.itemsTotal <= 0) return null;
    return Math.min(100, Math.floor((task.itemsDone / task.itemsTotal) * 100));
  }
  if (task.bytesTotal <= 0) return null;
  return Math.min(100, Math.floor((task.bytesDone / task.bytesTotal) * 100));
}

/** 删除行不可跳转（文件已不在原位，跳过去落空）—— ADR 0036 D9。 */
export function taskRevealable(task: LongTask): boolean {
  if (task.kind === "delete") return false;
  return task.resultPaths.length > 0 || task.destDir.trim().length > 0;
}

export function onTaskStarted(listener: (id: string) => void): () => void {
  taskStartListeners.add(listener);
  return () => {
    taskStartListeners.delete(listener);
  };
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampRetentionDays(value: number): number {
  return clampInt(value, MIN_RETENTION_DAYS, MAX_RETENTION_DAYS, DEFAULT_CONFIG.retentionDays);
}

export function clampMaxRecords(value: number): number {
  return clampInt(value, MIN_MAX_RECORDS, MAX_MAX_RECORDS, DEFAULT_CONFIG.maxRecords);
}

export function clampAutoExpandMinBytes(value: number): number {
  return clampInt(
    value,
    MIN_AUTO_EXPAND_MIN_BYTES,
    MAX_AUTO_EXPAND_MIN_BYTES,
    DEFAULT_CONFIG.autoExpandMinBytes,
  );
}

function readStoredJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function persistTasks(): void {
  try {
    window.localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks.value));
  } catch {
    /* 存储被禁用/超限时保留内存态 */
  }
}

function persistConfig(): void {
  try {
    window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(taskCenterConfig.value));
  } catch {
    /* ignore */
  }
}

/** 保留天数/条数上限裁剪；进行中的任务始终保留。 */
function pruneTasks(nowMs: number): void {
  const cutoff = nowMs - taskCenterConfig.value.retentionDays * DAY_MS;
  const kept: LongTask[] = [];
  for (const task of tasks.value) {
    if (task.status === "running") {
      kept.push(task);
      continue;
    }
    if (!task.ledger) continue; // 内部动作的记录从不保留
    const stamp = task.endedAt ?? task.startedAt;
    if (stamp >= cutoff) kept.push(task);
  }
  kept.sort((a, b) => {
    const aTime = a.endedAt ?? a.startedAt;
    const bTime = b.endedAt ?? b.startedAt;
    return bTime - aTime;
  });
  const runningKept = kept.filter((task) => task.status === "running");
  const finishedKept = kept
    .filter((task) => task.status !== "running")
    .slice(0, taskCenterConfig.value.maxRecords);
  tasks.value = [...runningKept, ...finishedKept];
}

function normalizeStatus(value: string): LongTaskStatus {
  if (value === "completed" || value === "failed" || value === "interrupted") return value;
  // 未知状态按已中断处理，避免遗留假的进行中任务。
  return "interrupted";
}

/** 载入持久化任务：清理过期记录，上一会话遗留的 running 标记为已中断。 */
export function loadTaskCenter(): void {
  const config = readStoredJson<Partial<TaskCenterConfig>>(CONFIG_STORAGE_KEY);
  taskCenterConfig.value = {
    retentionDays: clampRetentionDays(Number(config?.retentionDays ?? DEFAULT_CONFIG.retentionDays)),
    maxRecords: clampMaxRecords(Number(config?.maxRecords ?? DEFAULT_CONFIG.maxRecords)),
    autoExpandMinBytes: clampAutoExpandMinBytes(
      Number(config?.autoExpandMinBytes ?? DEFAULT_CONFIG.autoExpandMinBytes),
    ),
  };
  const stored = readStoredJson<LongTask[]>(TASKS_STORAGE_KEY);
  const now = Date.now();
  if (Array.isArray(stored)) {
    tasks.value = stored
      .filter((task) => task && typeof task.id === "string")
      .map((task) => ({
        ...task,
        kind: isLongTaskKind(task.kind) ? task.kind : "copy",
        status:
          task.status === "running"
            ? "interrupted"
            : normalizeStatus(task.status),
        bytesDone: Math.max(0, Number(task.bytesDone) || 0),
        bytesTotal: Math.max(0, Number(task.bytesTotal) || 0),
        itemsDone: Math.max(0, Number(task.itemsDone) || 0),
        itemsTotal: Math.max(0, Number(task.itemsTotal) || 0),
        sourceCount: Math.max(0, Number(task.sourceCount) || 0),
        firstSourceName: String(task.firstSourceName ?? ""),
        destDir: String(task.destDir ?? ""),
        startedAt: Number(task.startedAt) || now,
        endedAt: typeof task.endedAt === "number" ? task.endedAt : null,
        error: task.error ?? null,
        resultCount: Math.max(0, Number(task.resultCount) || 0),
        ledger: task.ledger !== false,
        resultPaths: Array.isArray(task.resultPaths)
          ? task.resultPaths.filter(
              (p): p is string => typeof p === "string" && p.trim().length > 0,
            )
          : [],
      }));
    // 历史数据迁移：旧记录无 resultPaths（FIL-70 扩展前），
    // 按「目标目录 + 首个来源名」一次性回填，随下方 persistTasks 落盘。
    for (const task of tasks.value) {
      if (task.resultPaths.length || task.status !== "completed") continue;
      const destDir = task.destDir.trim();
      const firstName = task.firstSourceName.trim();
      if (!destDir || !firstName) continue;
      task.resultPaths = [legacyResultPath(destDir, firstName)];
    }
  }
  pruneTasks(now);
  persistTasks();
}

export function updateTaskCenterConfig(partial: Partial<TaskCenterConfig>): void {
  const next: TaskCenterConfig = {
    retentionDays: clampRetentionDays(
      partial.retentionDays ?? taskCenterConfig.value.retentionDays,
    ),
    maxRecords: clampMaxRecords(partial.maxRecords ?? taskCenterConfig.value.maxRecords),
    autoExpandMinBytes: clampAutoExpandMinBytes(
      partial.autoExpandMinBytes ?? taskCenterConfig.value.autoExpandMinBytes,
    ),
  };
  taskCenterConfig.value = next;
  persistConfig();
  pruneTasks(Date.now());
  persistTasks();
}

function baseName(path: string): string {
  const norm = path.replace(/\//g, "\\").replace(/\\+$/, "");
  const idx = norm.lastIndexOf("\\");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function createTaskId(): string {
  taskIdSeq += 1;
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `task-${random}-${taskIdSeq}`;
}

export type BeginLongTaskOptions = {
  /** false = 撤销清理 / 失败回滚等内部动作，不进台账（ADR 0036 D4）。 */
  ledger?: boolean;
};

/** 任务开始：进入列表并通知宿主。是否展开由宿主按 shouldAutoExpand 决定。 */
export function beginLongTask(
  kind: LongTaskKind,
  sources: string[],
  destDir: string,
  options: BeginLongTaskOptions = {},
): string {
  const id = createTaskId();
  const now = Date.now();
  const task: LongTask = {
    id,
    kind,
    status: "running",
    firstSourceName: baseName(sources[0] ?? ""),
    sourceCount: sources.length,
    destDir,
    bytesDone: 0,
    bytesTotal: 0,
    itemsDone: 0,
    itemsTotal: 0,
    startedAt: now,
    endedAt: null,
    error: null,
    resultCount: 0,
    resultPaths: [],
    ledger: options.ledger !== false,
  };
  segmentBases.set(id, { bytes: 0, items: 0 });
  tasks.value = [task, ...tasks.value];
  persistTasks();
  for (const listener of taskStartListeners) listener(id);
  return id;
}

export function finishLongTask(
  id: string,
  ok: boolean,
  error: string | null,
  resultCount: number,
  resultPaths?: string[],
  cancelled = false,
): void {
  const task = tasks.value.find((item) => item.id === id);
  if (!task) return;
  if (task.status !== "running") return;
  // 内部动作不进台账：完成即从列表移除，不留记录。
  if (!task.ledger) {
    segmentBases.delete(id);
    tasks.value = tasks.value.filter((item) => item.id !== id);
    persistTasks();
    return;
  }
  // 用户主动取消与失败区分开（ADR 0036 D8）：标记为「已中断」，不记错误文案。
  if (cancelled) {
    task.status = "interrupted";
    task.endedAt = Date.now();
    task.error = null;
    task.resultCount = resultCount;
    if (resultPaths?.length) {
      task.resultPaths = resultPaths.filter((path) => path.trim().length > 0);
    }
    segmentBases.delete(id);
    persistTasks();
    return;
  }
  task.status = ok ? "completed" : "failed";
  task.endedAt = Date.now();
  task.error = error;
  task.resultCount = resultCount;
  if (resultPaths?.length) {
    task.resultPaths = resultPaths.filter((path) => path.trim().length > 0);
  }
  if (ok) {
    // 跳过冲突等场景下事件不会走满；完成时以总量收口。
    if (task.bytesTotal > 0) task.bytesDone = task.bytesTotal;
    if (task.itemsTotal > 0) task.itemsDone = task.itemsTotal;
  }
  segmentBases.delete(id);
  persistTasks();
}

/**
 * 请求后端取消一个进行中的任务。后端在其 cancel token 处停止并回滚（copy/move）
 * 或安全停止（rename/compress/extract），随后 resolve 调用方的 await 并落 done 事件。
 * 返回后端是否接受了取消（false = 任务已完成 / id 未知）。
 */
export function cancelLongTask(id: string): Promise<boolean> {
  return invoke<boolean>("file_ops_cancel", { taskId: id }).catch(() => false);
}

export function removeTask(id: string): void {
  segmentBases.delete(id);
  tasks.value = tasks.value.filter((task) => task.id !== id);
  persistTasks();
}

export function clearFinishedTasks(): void {
  tasks.value = tasks.value.filter((task) => task.status === "running");
  persistTasks();
}

/**
 * 套用 Rust `file-ops-progress` 事件。
 * 同一任务跨多次 invoke 时以 bytesDone/itemsDone 为基线累加（start 冻结基线）。
 */
export function applyProgressEvent(payload: FileOpsProgressPayload): void {
  const task = tasks.value.find((item) => item.id === payload.taskId);
  if (!task || task.status !== "running") return;
  const bytesDone = Math.max(0, Number(payload.bytesDone) || 0);
  const bytesTotal = Math.max(0, Number(payload.bytesTotal) || 0);
  const itemsDone = Math.max(0, Number(payload.itemsDone) || 0);
  const itemsTotal = Math.max(0, Number(payload.itemsTotal) || 0);
  switch (payload.phase) {
    case "start": {
      const base = segmentBases.get(task.id) ?? { bytes: task.bytesDone, items: task.itemsDone };
      base.bytes = task.bytesDone;
      base.items = task.itemsDone;
      segmentBases.set(task.id, base);
      task.bytesTotal = task.bytesTotal > 0 ? task.bytesTotal + bytesTotal : bytesTotal;
      task.bytesDone = base.bytes;
      task.itemsTotal = task.itemsTotal > 0 ? task.itemsTotal + itemsTotal : itemsTotal;
      task.itemsDone = base.items;
      break;
    }
    case "progress": {
      const base = segmentBases.get(task.id) ?? { bytes: 0, items: 0 };
      segmentBases.set(task.id, base);
      task.bytesDone = base.bytes + bytesDone;
      if (bytesTotal > 0 && task.bytesTotal < base.bytes + bytesTotal) {
        task.bytesTotal = base.bytes + bytesTotal;
      }
      task.itemsDone = base.items + itemsDone;
      if (itemsTotal > 0 && task.itemsTotal < base.items + itemsTotal) {
        task.itemsTotal = base.items + itemsTotal;
      }
      break;
    }
    case "done": {
      const base = segmentBases.get(task.id) ?? { bytes: 0, items: 0 };
      segmentBases.set(task.id, base);
      task.bytesDone = Math.max(task.bytesDone, base.bytes + bytesDone);
      task.itemsDone = Math.max(task.itemsDone, base.items + itemsDone);
      if (!payload.ok && payload.error && !task.error) task.error = payload.error;
      break;
    }
  }
}

/**
 * 初始化任务中心：载入持久化记录 + 订阅 Rust 进度事件。幂等，AppShell 启动时调用。
 */
export function initTaskCenter(): void {
  if (initialized) return;
  initialized = true;
  loadTaskCenter();
  void listen<FileOpsProgressPayload>("file-ops-progress", (event) => {
    applyProgressEvent(event.payload);
  }).catch(() => undefined);
}

/** 测试辅助：重置内存态。 */
export function resetTaskCenterForTests(): void {
  tasks.value = [];
  taskCenterConfig.value = { ...DEFAULT_CONFIG };
  segmentBases.clear();
  taskStartListeners.clear();
  initialized = false;
}
