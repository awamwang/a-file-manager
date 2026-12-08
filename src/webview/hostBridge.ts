// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 宿主侧 Webview Bridge：协议校验、权限子集、asset URL、init 载荷与高度策略。
 * ExtensionWebview 只做 Vue 接线；页面侧 SDK 仍走 sdk.ts。
 */
import {
  WEBVIEW_PROTOCOL_VERSION,
  type HostToPage,
  type PageToHost,
} from "./protocol.ts";

/** 拼 pack 内 HTML 的绝对路径；缺根目录时返回 null。 */
export function buildPackHtmlPath(
  installPath: string,
  entry: string,
): string | null {
  const base = installPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = entry.replace(/^\/+/, "");
  if (!base) return null;
  return `${base}/${rel}`;
}

/**
 * convertFileSrc 会把 `/` 编成 `%2F`，相对资源解析会塌到 scope 外。
 * 还原字面 `/`，解码后路径不变、相对路径仍落在 feature-packs 内。
 */
export function normalizeAssetSrc(converted: string): string {
  return converted.replace(/%2F/g, "/");
}

/** 路由 query → init 载荷：剔除 null，数组去掉非 string。 */
export function normalizeInitQuery(
  query: Record<string, string | (string | null)[] | null | undefined> | undefined,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(query ?? {})) {
    if (typeof value === "string") out[key] = value;
    else if (Array.isArray(value)) {
      const items = value.filter((v): v is string => typeof v === "string");
      if (items.length) out[key] = items;
    }
  }
  return out;
}

/** 清单 permissions 是否允许该命令（宿主再校验；不信页面）。 */
export function isCommandAllowed(
  allowed: readonly string[],
  command: string,
): boolean {
  return allowed.includes(command);
}

/** 清单 events 是否允许订阅/转发。 */
export function isEventAllowed(
  allowed: readonly string[],
  event: string,
): boolean {
  return allowed.includes(event);
}

export function invokeDeniedMessage(command: string): string {
  return `command '${command}' is not permitted for this webview`;
}

/** 页面自报高度：非法则 null；合法则夹到 [240, 4000]。 */
export function clampExplicitHeight(height: unknown): number | null {
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) {
    return null;
  }
  return Math.max(240, Math.min(4000, height));
}

/** iframe 高度：有显式高度用显式，否则跟视口估算。 */
export function computeFrameHeight(
  viewportHeight: number,
  explicitHeight: number | null,
): number {
  return explicitHeight ?? Math.max(420, Math.min(1400, viewportHeight - 300));
}

/** 是否为本协议版本的页面→宿主消息。 */
export function isPageToHostMessage(
  data: unknown,
  version: number = WEBVIEW_PROTOCOL_VERSION,
): data is PageToHost {
  return (
    Boolean(data) &&
    typeof data === "object" &&
    (data as { v?: unknown }).v === version &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

export type InitPayloadInput = {
  packId: string;
  webviewId: string;
  locale: string;
  messages: Record<string, unknown>;
  cssVars: Record<string, string>;
  theme: "light" | "dark";
  configRows: unknown[];
  selection: string[];
  permissions: string[];
  events: string[];
  query: Record<string, string | string[]>;
};

/** 构造 `afm:init`（调用方再 JSON 深拷以去掉 Vue Proxy）。 */
export function buildInitMessage(input: InitPayloadInput): HostToPage {
  return {
    type: "afm:init",
    v: WEBVIEW_PROTOCOL_VERSION,
    ...input,
  };
}

/** 构造主题推送。 */
export function buildThemeMessage(
  cssVars: Record<string, string>,
  theme: "light" | "dark",
): HostToPage {
  return {
    type: "afm:theme",
    v: WEBVIEW_PROTOCOL_VERSION,
    cssVars,
    theme,
  };
}

/** 结构化克隆安全载荷：去掉 Proxy，避免 DataCloneError。 */
export function cloneForPostMessage<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
