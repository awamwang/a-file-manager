// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `state/toast` 的 shim（仅扩展页面构建使用）。
 *
 * 页面内的 toast 会贴在 iframe 自己的角落、还可能被裁掉；统一交给宿主在应用层级
 * 弹，位置与样式和 AFM 其它提示一致。
 */
import { ref } from "vue";
import { afm } from "../sdk";

export type ToastKind = "info" | "success" | "error";

export type ToastItem = {
  id: number;
  kind: ToastKind;
  message: string;
  durationMs: number;
};

/** 页面里不维护 toast 队列；保留空 ref 只为类型/模板兼容。 */
export const toasts = ref<ToastItem[]>([]);

export function showToast(kind: ToastKind, message: string): number {
  afm.toast(kind, message);
  return 0;
}

export function toastSuccess(message: string): number {
  return showToast("success", message);
}

export function toastError(message: string): number {
  return showToast("error", message);
}

export function toastInfo(message: string): number {
  return showToast("info", message);
}

export function dismissToast(): void {
  /* 由宿主管理生命周期 */
}

export function pauseToast(): void {
  /* 由宿主管理生命周期 */
}

export function resumeToast(): void {
  /* 由宿主管理生命周期 */
}
