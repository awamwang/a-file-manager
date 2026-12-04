// SPDX-License-Identifier: GPL-3.0-or-later
/** 构建期替换 `@tauri-apps/api/event` 的 shim：宿主转发事件 → 页面回调。 */
import { afm } from "../sdk";

export type UnlistenFn = () => void;

export type Event<T> = { event: string; id: number; payload: T };

export function listen<T>(
  event: string,
  handler: (event: Event<T>) => void,
): Promise<UnlistenFn> {
  const off = afm.events.on(event, (payload) => {
    handler({ event, id: 0, payload: payload as T });
  });
  return Promise.resolve(off);
}

/** 页面不能 emit 到宿主；保留签名只为类型兼容。 */
export function emit(): Promise<void> {
  return Promise.reject(new Error("emit() is not available inside an extension webview"));
}
