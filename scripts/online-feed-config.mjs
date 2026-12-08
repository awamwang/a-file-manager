// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展（Feature Pack）feed 的线上权威配置 —— 单一来源。
 *
 * 背景（ADR 0022 / docs/feed-operations-runbook.md §3）：AFM 扩展商店只认一个
 * `manifestUrl`。本模块把「线上生产 feed」的 URL、allow-list 与预期 pack 清单钉成
 * 一处常量，供发版门禁 `scripts/check-online-feed.mjs` 抓取校验；避免文档 / 构建脚本 /
 * CI 三处各写一份导致漂移。
 *
 * 注意：这是「线上 feed 应该长什么样」的契约，不是 AppData 里那份 dogfood 配置。
 * 客户端本身不内置默认 feed（`feed.rs::Default` 为空，读不到文件就走 config-mode），
 * 本常量的唯一职责是给发版检查提供权威目标。
 */

export const ONLINE_FEED = {
  // 当前线上主源（2026-12-04 落地）：OSS 私有桶经 api.awam.wang 的签名路由（302 → 短效直链）。
  // 清单里只放稳定路由，绝不放会过期的签名直链。
  manifestUrl:
    "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/manifest.json",
  // 受批准来源主机（精确或点分子域），语义对齐 Rust store.rs::is_host_allowed。
  allowHosts: ["api.awam.wang"],
  // manifest schema 版本，须等于 Rust store.rs::STORE_MANIFEST_SCHEMA。
  schema: 1,
  // 线上 feed 必须能装到的 pack（缺一即视为发布不完整 / 漏传）。
  expectedPackIds: [
    "awam.tool-runtime",
    "awam.file-gateway",
    "awam.knowledge",
    "awam.ditto",
  ],
};

const LOCAL_HOSTS = new Set(["localhost", "0.0.0.0", "::1", "[::1]"]);

/**
 * 提取小写主机名（仅 http/https，剥离 userinfo 与端口）。语义对齐 Rust store.rs::host_of。
 * @param {string} url
 * @returns {string}
 */
export function hostOf(url) {
  const lower = String(url).trim().toLowerCase();
  const after = lower.startsWith("http://")
    ? lower.slice(7)
    : lower.startsWith("https://")
      ? lower.slice(8)
      : null;
  if (after === null) throw new Error(`feed url not http(s): ${url}`);
  const authority = after.split("/")[0] ?? "";
  const host = authority.split("@").pop() ?? authority;
  const bare = host.split(":")[0] ?? host;
  if (!bare) throw new Error(`feed url missing host: ${url}`);
  return bare;
}

/**
 * 主机是否在 allow-list 内：完全相等，或为某允许域的（点分隔）子域。
 * 语义对齐 Rust store.rs::is_host_allowed。
 * @param {string} url
 * @param {string[]} allowHosts
 * @returns {boolean}
 */
export function isHostAllowed(url, allowHosts) {
  const host = hostOf(url);
  return allowHosts
    .map((a) => String(a).trim().toLowerCase())
    .filter((a) => a.length > 0)
    .some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * 是否为回环 / 本地主机。线上发版门禁禁止它出现在产物 URL 中
 * （否则清单一旦指回 dogfood 的 127.0.0.1，线上用户全部装不到）。
 * @param {string} url
 * @returns {boolean}
 */
export function isLocalHost(url) {
  let host;
  try {
    host = hostOf(url);
  } catch {
    return false;
  }
  if (LOCAL_HOSTS.has(host)) return true;
  if (host.startsWith("127.")) return true; // 127.0.0.0/8 全段为回环
  return false;
}
