// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 推荐升级弹框（发布级标记）· 纯判定与同版本去重。
 *
 * 与 ADR 0035 §6 的静默徽标互补：发布流程给某个版本设 recommended=true 时，
 * 检测到新版立即在右下角主动弹框；用户选择「暂不升级」后，同一版本不再弹出。
 */

export type RecommendCandidate = {
  state: string;
  version: string;
  recommended: boolean;
};

export const DISMISSED_STORAGE_KEY = "afm.updateRecommendDismissedVersion";

export type DismissStorage = Pick<Storage, "getItem" | "setItem"> | null | undefined;

function defaultStorage(): DismissStorage {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** 仅当「确有新版 + 发布标记开启 + 当前版本尚未被用户跳过」时弹框。 */
export function shouldShowRecommend(
  candidate: RecommendCandidate | null,
  dismissedVersion: string,
): boolean {
  if (!candidate) return false;
  return (
    candidate.state === "available" &&
    candidate.recommended &&
    Boolean(candidate.version) &&
    candidate.version !== dismissedVersion
  );
}

/** 自定义说明优先；留空时回落到 `推荐升级 xx 版本`（由调用方注入 i18n 文案）。 */
export function resolveRecommendNotes(
  notes: string,
  version: string,
  defaultText: (version: string) => string,
): string {
  return notes.trim() || defaultText(version);
}

export function readDismissedVersion(storage: DismissStorage = defaultStorage()): string {
  try {
    return storage?.getItem(DISMISSED_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
}

export function writeDismissedVersion(
  version: string,
  storage: DismissStorage = defaultStorage(),
): void {
  try {
    if (version) storage?.setItem(DISMISSED_STORAGE_KEY, version);
  } catch {
    // 存储不可用时只影响跨会话去重，当次会话仍由内存里的 dismissedVersion 兜住
  }
}
