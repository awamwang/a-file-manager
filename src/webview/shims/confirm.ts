// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `state/confirmDialog` 的 shim（仅扩展页面构建使用）。
 *
 * 页面里的确认框交给宿主渲染：iframe 尺寸有限、宿主已有 Fluent 模态与焦点管理，
 * 自己再实现一套只会和宿主交互冲突（Esc、遮罩点击、tab 陷阱）。
 */
import { ref } from "vue";
import { afm } from "../sdk";

export type ConfirmDialogRequest = {
  title: string;
  message: string;
  bullets?: string[];
  note?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  showDontAskAgain?: boolean;
  danger?: boolean;
};

export type ConfirmDialogResult = {
  confirmed: boolean;
  dontAskAgain: boolean;
};

export const confirmDialogOpen = ref(false);
export const confirmDialogRequest = ref<ConfirmDialogRequest | null>(null);
export const confirmDialogDontAskAgain = ref(false);
export const confirmDialogBusy = ref(false);

export async function openConfirmDialog(
  request: ConfirmDialogRequest,
): Promise<ConfirmDialogResult> {
  const confirmed = await afm.confirm({
    title: request.title,
    message: request.message,
    danger: request.danger,
    confirmLabel: request.confirmLabel,
    cancelLabel: request.cancelLabel,
  });
  return { confirmed, dontAskAgain: false };
}

export function resolveConfirmDialog(): void {
  /* 由宿主模态决定结果 */
}

export function cancelConfirmDialog(): void {
  /* 由宿主模态决定结果 */
}
