// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 贡献入口解析：把清单里的 `entry` 字符串收成可渲染计划。
 * Pack 页面入口有两种——`builtin:<id>`（宿主内置 Vue）与
 * `webview:<packId>/<webviewId>`（pack 自带 HTML）。
 */

/** `extensionsSections[].entry` / `routes[].entry` 的 Webview 写法前缀。 */
export const WEBVIEW_ENTRY_PREFIX = "webview:";

/** 内置 Vue 组件入口前缀（须同时落在宿主注册表里才算可解析）。 */
export const BUILTIN_ENTRY_PREFIX = "builtin:";

/** 解析后的 Pack 页面渲染计划。 */
export type PackPagePlan =
  | { kind: "builtin"; entry: string }
  | { kind: "webview"; packId: string; webviewId: string };

/** 解析 `webview:<packId>/<webviewId>`；格式非法时返回 null。 */
export function parseWebviewEntry(
  entry: string,
): { packId: string; webviewId: string } | null {
  if (!entry.startsWith(WEBVIEW_ENTRY_PREFIX)) return null;
  const rest = entry.slice(WEBVIEW_ENTRY_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  return { packId: rest.slice(0, slash), webviewId: rest.slice(slash + 1) };
}

/** 拼回清单用的 webview entry 字符串。 */
export function formatWebviewEntry(packId: string, webviewId: string): string {
  return `${WEBVIEW_ENTRY_PREFIX}${packId}/${webviewId}`;
}

/**
 * 把 entry 收成渲染计划。
 * `knownBuiltinEntries` 是宿主已注册的 builtin key 集合（例如 builtinEntries 的 keys）。
 */
export function resolvePackPageEntry(
  entry: string | null | undefined,
  knownBuiltinEntries: ReadonlySet<string>,
): PackPagePlan | null {
  if (!entry) return null;
  const webview = parseWebviewEntry(entry);
  if (webview) {
    return { kind: "webview", packId: webview.packId, webviewId: webview.webviewId };
  }
  if (knownBuiltinEntries.has(entry)) {
    return { kind: "builtin", entry };
  }
  return null;
}

/** 入口是否可作为 Pack 页面（分区 / 路由）解析。 */
export function isPackPageEntry(
  entry: string | null | undefined,
  knownBuiltinEntries: ReadonlySet<string>,
): boolean {
  return resolvePackPageEntry(entry, knownBuiltinEntries) !== null;
}
