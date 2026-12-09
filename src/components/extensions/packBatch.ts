// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Packs 分区批量操作的纯逻辑（无 invoke / 无响应式）。
 *
 * 「批量更新/重装」的资格判定在这里单点收口，供 ExtensionsPacksSection 的
 * 批量工具条与顺序执行器消费；行为单元见 scripts/pack-batch-checks.ts。
 *
 * 语义对齐行内单操作（不另起一套真相）：
 * - primary（更新/安装）：与行内主按钮一致——status=update（feed 覆盖或托管升级，
 *   由调用方按 updateKind 分派）或 status=available（feed 安装）；
 * - reinstall（重装）：与行内「重装」按钮一致——已装且非托管升级行，但批量没有
 *   文件夹选择器可用，故再收窄到 source=both（feed 里有的包才走 feed 重装）。
 */

/** 批量动作类别。 */
export type PackBatchMode = "primary" | "reinstall";

/** 资格判定所需的行的最小形状（ExtensionsPacksSection.PackRow 的结构子集）。 */
export interface PackBatchRowInfo {
  id: string;
  /** 合成状态：enabled / disabled / installed / crashed / available / update。 */
  status: string;
  installed: boolean;
  updateKind: "feed" | "managed" | null;
  source: "feed" | "local" | "both";
}

function isEligible(row: PackBatchRowInfo, mode: PackBatchMode): boolean {
  if (mode === "reinstall") {
    // 与行内「重装」按钮同条件，再排除 local-only（批量无文件夹选择器）。
    return row.installed && row.updateKind !== "managed" && row.source === "both";
  }
  return row.status === "update" || row.status === "available";
}

/** 勾选中且该动作可执行的行 id，按 rows 原顺序返回（执行顺序稳定可预期）。 */
export function batchEligibleIds(
  rows: readonly PackBatchRowInfo[],
  selectedIds: ReadonlySet<string>,
  mode: PackBatchMode,
): string[] {
  return rows.filter((row) => selectedIds.has(row.id) && isEligible(row, mode)).map((row) => row.id);
}

/** 「全选有更新」：status=update 的全部行 id（含托管升级行）。 */
export function updatableIds(rows: readonly PackBatchRowInfo[]): string[] {
  return rows.filter((row) => row.status === "update").map((row) => row.id);
}

/** 异步安装 job 终态判定的最小形状（InstallJobSnapshot 的结构子集，便于单测）。 */
export interface PackInstallJobLike {
  status: string;
  error: string | null;
  /** ensure（拉起托管服务）失败信息：安装已完成，只是服务没起来——不算安装失败。 */
  ensureError: string | null;
}

/** job 终态分类：failed = 安装失败要报错；done = 安装完成（ensure 可能被推迟）。 */
export type JobCompletion =
  | { kind: "failed"; error: string }
  | { kind: "done"; ensureDeferred: boolean };

/** 判定一条异步安装 job 的终态归类（纯函数；单装与批量共用同一套语义）。 */
export function classifyJobCompletion(job: PackInstallJobLike): JobCompletion {
  if (job.status === "failed") {
    return { kind: "failed", error: job.error ?? "pack install failed" };
  }
  return { kind: "done", ensureDeferred: Boolean(job.ensureError) };
}
