// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * dev 模式 feed 切换器（Extensions → Packs）的行为单元 —— ADR 0025 baseline。
 * 被 scripts/check-extension-feed-source.mjs spawn 运行（node --experimental-strip-types）。
 */
import assert from "node:assert/strict";
import { ONLINE_FEED } from "./online-feed-config.mjs";
import {
  feedSourceKindOf,
  LOCAL_FEED_PRESET,
  ONLINE_FEED_PRESET,
} from "../src/components/extensions/feedSource.ts";

// 预设必须与发版门禁的权威常量一致（scripts/online-feed-config.mjs），防两处漂移。
assert.equal(
  ONLINE_FEED_PRESET.manifestUrl,
  ONLINE_FEED.manifestUrl,
  "ONLINE_FEED_PRESET.manifestUrl must match the release-gate ONLINE_FEED contract",
);
assert.deepEqual(
  [...ONLINE_FEED_PRESET.allowHosts],
  ONLINE_FEED.allowHosts,
  "ONLINE_FEED_PRESET.allowHosts must match the release-gate ONLINE_FEED allow-list",
);

// 归类语义：精确命中预设 → online / local；空 / 空白 → none；其余 → custom。
assert.equal(feedSourceKindOf({ manifestUrl: ONLINE_FEED.manifestUrl }), "online");
assert.equal(feedSourceKindOf({ manifestUrl: LOCAL_FEED_PRESET.manifestUrl }), "local");
assert.equal(feedSourceKindOf({ manifestUrl: "" }), "none");
assert.equal(feedSourceKindOf({ manifestUrl: "   " }), "none");
assert.equal(feedSourceKindOf({ manifestUrl: "https://example.com/manifest.json" }), "custom");
// 前后空白不改变归类（feedSourceKindOf 内部 trim）。
assert.equal(feedSourceKindOf({ manifestUrl: ` ${LOCAL_FEED_PRESET.manifestUrl} ` }), "local");
assert.equal(feedSourceKindOf({ manifestUrl: ` ${ONLINE_FEED.manifestUrl}\t` }), "online");

// 本地预设必须指向 dogfood 端口（build_pack_feed.py local-feed 的默认 --base-url / --port）。
assert.equal(
  LOCAL_FEED_PRESET.manifestUrl,
  "http://127.0.0.1:8078/manifest.json",
  "LOCAL_FEED_PRESET must point at the local-feed dogfood server",
);
assert.deepEqual([...LOCAL_FEED_PRESET.allowHosts], ["127.0.0.1"]);

console.log("extension-feed-source checks OK: presets pinned to authoritative constants, kind classification verified.");
