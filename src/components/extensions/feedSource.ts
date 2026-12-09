// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展 feed 源判定与预设（纯函数，无 invoke / 无响应式）。
 *
 * dev 构建的扩展 → Packs 分区用它在「本地 dogfood feed ↔ 线上生产 feed」之间一键切换：
 * `feedSourceKindOf` 把当前 `managed_dependency_get_feed` 读回的配置归到
 * online / local / custom / none 四类，两个预设常量直接喂给 `managed_dependency_set_feed`。
 *
 * 权威对齐（由 scripts/check-extension-feed-source.mjs 钉住，防漂移）：
 * - 线上 URL == scripts/online-feed-config.mjs 的 ONLINE_FEED.manifestUrl（发版门禁契约）；
 * - 本地 URL == scripts/build_pack_feed.py `local-feed` 子命令的默认 --base-url + /manifest.json。
 */

/** 当前 feed 配置归属哪一类。 */
export type FeedSourceKind = "online" | "local" | "custom" | "none";

/** 线上生产 feed 预设（api.awam.wang 签名路由，见 docs/feed-operations-runbook.md）。 */
export const ONLINE_FEED_PRESET = {
  manifestUrl:
    "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/manifest.json",
  fallbackManifestUrl: "",
  allowHosts: ["api.awam.wang"],
} as const;

/** 本地 dogfood feed 预设（`python scripts/build_pack_feed.py local-feed` + `python -m http.server 8078`）。 */
export const LOCAL_FEED_PRESET = {
  manifestUrl: "http://127.0.0.1:8078/manifest.json",
  fallbackManifestUrl: "",
  allowHosts: ["127.0.0.1"],
} as const;

/**
 * 归类当前 feed 配置：URL 精确等于预设 → 对应 kind；空 / 全空白 → none；其余 → custom。
 * 只看 manifestUrl（fallback 与 allowHosts 跟随预设写入，不参与归类）。
 */
export function feedSourceKindOf(feed: { manifestUrl: string }): FeedSourceKind {
  const url = feed.manifestUrl.trim();
  if (url === "") return "none";
  if (url === ONLINE_FEED_PRESET.manifestUrl) return "online";
  if (url === LOCAL_FEED_PRESET.manifestUrl) return "local";
  return "custom";
}
