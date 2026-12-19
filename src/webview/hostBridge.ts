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

/**
 * 从 asset URL 推导 CSP 源表达式：http(s) 取 origin（不放开整站），
 * 其他自定义 scheme（如 Tauri 的 `asset://localhost/...`）用 `scheme:`。
 */
export function assetSourceExpression(assetUrl: string): string {
  const url = normalizeAssetSrc(assetUrl);
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
  if (!match) return "'none'";
  const scheme = match[1].toLowerCase();
  if (scheme === "http" || scheme === "https") {
    try {
      return new URL(url).origin;
    } catch {
      return `${scheme}:`;
    }
  }
  return `${scheme}:`;
}

/**
 * 扩展 Webview 页面的 CSP（ADR 0037 §7）：页面跑在沙箱 iframe 里，宿主经 srcdoc 注入
 * `<meta http-equiv="Content-Security-Policy">`，只允许加载包内资源（asset 协议来源）：
 * - `script-src` 不给 `'unsafe-inline'`（禁止内联脚本，ADR 明确要求）；
 * - `style-src` 允许 `'unsafe-inline'`（页面自带 `<style>` 与 Vue 动态 style）；
 * - `connect-src` 只放开本机回环（Ditto 页直接 fetch 自己的 127.0.0.1 回环服务），
 *   外部域名一律拦掉。
 */
export function buildWebviewCsp(assetUrl: string): string {
  const source = assetSourceExpression(assetUrl);
  return [
    "default-src 'none'",
    `script-src ${source}`,
    `style-src ${source} 'unsafe-inline'`,
    `img-src ${source} data: blob:`,
    `font-src ${source} data:`,
    "connect-src http://127.0.0.1:* http://localhost:*",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    `base-uri ${source}`,
    "form-action 'none'",
  ].join("; ");
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 把 pack 内 HTML 原文变成可交给 `srcdoc` 的文档：在 `<head>` 起始处注入 CSP meta 与
 * `<base href>`（相对路径仍按 asset URL 解析到包内 assets；`srcdoc` 没有自己的基址）。
 * 注入点必须在任何 `<link>` / `<script>` 之前，否则首个资源已加载、CSP 尚未生效。
 */
export function buildWebviewDocument(rawHtml: string, assetUrl: string): string {
  const baseHref = normalizeAssetSrc(assetUrl);
  const head =
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(buildWebviewCsp(baseHref))}">` +
    `<base href="${escapeHtmlAttribute(baseHref)}">`;
  const headOpen = /<head\b[^>]*>/i.exec(rawHtml);
  if (headOpen?.index !== undefined) {
    const at = headOpen.index + headOpen[0].length;
    return `${rawHtml.slice(0, at)}${head}${rawHtml.slice(at)}`;
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(rawHtml);
  if (htmlOpen?.index !== undefined) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${rawHtml.slice(0, at)}<head>${head}</head>${rawHtml.slice(at)}`;
  }
  return `${head}${rawHtml}`;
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
