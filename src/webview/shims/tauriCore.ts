// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `@tauri-apps/api/core` 的 shim（仅扩展页面构建使用）。
 *
 * 页面里没有 Tauri IPC，`invoke` 一律经 `afm` 桥到宿主；宿主按清单 `permissions`
 * 过滤后再真正执行。宿主构建不走这个文件（vite alias 只配在 webview 配置里）。
 */
import { afm } from "../sdk";

export function invoke<T = unknown>(
  command: string,
  args?: Record<string, unknown> | null,
): Promise<T> {
  return afm.invoke<T>(command, args ?? null);
}

/** 页面里没有 asset 协议语义；相对资源由 iframe 自身 URL 解析。 */
export function convertFileSrc(path: string): string {
  return path;
}
