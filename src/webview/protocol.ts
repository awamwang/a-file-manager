// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0037 — 扩展页面（沙箱 iframe）与宿主之间的 postMessage 协议。
 *
 * 两侧唯一通道。页面**没有** Tauri IPC，所有宿主能力都经 `afm:*` 消息往返；
 * 宿主按清单声明过滤命令与事件（`webviews[].permissions` / `.events`）。
 * 版本化字段 `v` 用于将来改协议时快速失败，而不是静默错配。
 */

export const WEBVIEW_PROTOCOL_VERSION = 1;

/** 页面请求宿主弹的确认框（宿主用 Fluent 模态呈现）。 */
export type ConfirmRequest = {
  title: string;
  message: string;
  danger?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
};

/** 宿主 → 页面。 */
export type HostToPage =
  | {
      type: "afm:init";
      v: number;
      packId: string;
      webviewId: string;
      locale: string;
      /** 当前语言的完整 i18n 词典（页面自建 i18n 实例）。 */
      messages: Record<string, unknown>;
      /** `--fluent-*` 变量的当前取值，页面注入 `:root` 后与宿主同观感。 */
      cssVars: Record<string, string>;
      theme: "light" | "dark";
      /** 本 pack 的配置声明（PackConfigForm 等复用组件的入参）。 */
      configRows: unknown[];
      /** 宿主当前选中的文件/目录（页面按需做「用选中项填充」）。 */
      selection: string[];
      /** 允许调用的命令（已按清单过滤）。 */
      permissions: string[];
      /** 允许订阅的事件（已按清单过滤）。 */
      events: string[];
      /** 打开该页面的宿主路由 query（深链预选用）；null 值已在宿主侧剔除。 */
      query: Record<string, string | string[]>;
    }
  | { type: "afm:invoke-result"; v: number; id: number; ok: true; value: unknown }
  | { type: "afm:invoke-result"; v: number; id: number; ok: false; error: string }
  | { type: "afm:event"; v: number; name: string; payload: unknown }
  | { type: "afm:confirm-result"; v: number; id: number; confirmed: boolean }
  | { type: "afm:pick-directory-result"; v: number; id: number; path: string | null }
  | { type: "afm:pick-file-result"; v: number; id: number; path: string | null }
  | { type: "afm:theme"; v: number; cssVars: Record<string, string>; theme: "light" | "dark" };

/** 页面 → 宿主。 */
export type PageToHost =
  | { type: "afm:ready"; v: number }
  | { type: "afm:invoke"; v: number; id: number; command: string; args: unknown }
  | { type: "afm:subscribe"; v: number; events: string[] }
  | { type: "afm:toast"; v: number; kind: "info" | "success" | "error"; message: string }
  | { type: "afm:confirm"; v: number; id: number; request: ConfirmRequest }
  | { type: "afm:navigate"; v: number; path: string }
  | { type: "afm:resize"; v: number; height: number }
  | { type: "afm:open-pack-usage-handbook"; v: number; packId: string }
  | { type: "afm:pick-directory"; v: number; id: number; title?: string }
  | { type: "afm:pick-file"; v: number; id: number; title?: string };

/** 页面初始化上下文（`afm:init` 去掉消息包装后的部分）。 */
export type WebviewInit = Omit<Extract<HostToPage, { type: "afm:init" }>, "type" | "v">;
