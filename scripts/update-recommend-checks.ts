// SPDX-License-Identifier: GPL-3.0-or-later
// Run via: node --import scripts/register-ts-resolve.mjs --experimental-strip-types scripts/update-recommend-checks.ts
//
// 推荐升级弹框的纯判定与同版本去重基线：不碰 DOM / invoke，只钉住触发与文案回落规则。

import assert from "node:assert/strict";
import {
  DISMISSED_STORAGE_KEY,
  readDismissedVersion,
  resolveRecommendNotes,
  shouldShowRecommend,
  writeDismissedVersion,
  type DismissStorage,
} from "../src/state/updateRecommend.ts";

const available = (version: string, recommended: boolean) => ({
  state: "available",
  version,
  recommended,
});

// 默认关闭：非推荐版本绝不弹框
assert.equal(shouldShowRecommend(null, ""), false);
assert.equal(shouldShowRecommend(available("0.7.0", false), ""), false);
assert.equal(shouldShowRecommend({ state: "upToDate", version: "0.7.0", recommended: true }, ""), false);
// 推荐版本：检测到即弹
assert.equal(shouldShowRecommend(available("0.7.0", true), ""), true);
// 同版本取消后不再弹；新版本仍可再弹
assert.equal(shouldShowRecommend(available("0.7.0", true), "0.7.0"), false);
assert.equal(shouldShowRecommend(available("0.8.0", true), "0.7.0"), true);
// 版本缺失时不可弹（避免把 dismissedVersion="" 判成已跳过）
assert.equal(shouldShowRecommend(available("", true), ""), false);

// 自定义说明优先，留空/纯空白用默认提示词
assert.equal(
  resolveRecommendNotes("  修复了关键问题  ", "0.7.0", (v) => `推荐升级 ${v} 版本`),
  "修复了关键问题",
);
assert.equal(
  resolveRecommendNotes("   ", "0.7.0", (v) => `推荐升级 ${v} 版本`),
  "推荐升级 0.7.0 版本",
);
assert.equal(
  resolveRecommendNotes("", "0.7.0", (v) => `推荐升级 ${v} 版本`),
  "推荐升级 0.7.0 版本",
);

// 持久化往返 + 坏存储兜底
const values = new Map<string, string>();
const mem: DismissStorage = {
  getItem: (k) => values.get(k) ?? null,
  setItem: (k, v) => void values.set(k, v),
};
assert.equal(readDismissedVersion(mem), "");
writeDismissedVersion("0.7.0", mem);
assert.equal(values.get(DISMISSED_STORAGE_KEY), "0.7.0");
assert.equal(readDismissedVersion(mem), "0.7.0");
const broken: DismissStorage = {
  getItem: () => { throw new Error("denied"); },
  setItem: () => { throw new Error("denied"); },
};
assert.equal(readDismissedVersion(broken), "");
assert.doesNotThrow(() => writeDismissedVersion("0.7.0", broken));

console.log("update-recommend-checks: ok");
