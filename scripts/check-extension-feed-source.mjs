// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * dev 模式 feed 切换器（Extensions → Packs 分区）的 surface gate —— ADR 0025 baseline。
 *
 * 覆盖三层：
 * 1. FE 纯逻辑：src/components/extensions/feedSource.ts 保持纯函数（无 invoke / 无响应式）；
 * 2. FE↔BE 名称奇偶：invoke("managed_dependency_get_feed"/"set_feed"/"health_get") 与
 *    commands.rs / lib.rs 的命令定义、注册逐字成对（重命名 = 静默断连）；
 * 3. 行为单元：spawn scripts/extension-feed-source-checks.ts（预设钉权威常量 + 归类语义）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pure = read("src/components/extensions/feedSource.ts");
const view = read("src/components/extensions/ExtensionsPacksSection.vue");
const commands = read("src-tauri/src/managed_dependency/commands.rs");
const lib = read("src-tauri/src/lib.rs");
const buildFeed = read("scripts/build_pack_feed.py");
const zhCN = read("src/i18n/locales/zh-CN.json");

// --- 1. 纯模块：导出齐全且真纯 ---
assert.ok(pure.includes("export function feedSourceKindOf"), "feedSourceKindOf must be exported");
assert.ok(pure.includes("export const ONLINE_FEED_PRESET"), "ONLINE_FEED_PRESET must be exported");
assert.ok(pure.includes("export const LOCAL_FEED_PRESET"), "LOCAL_FEED_PRESET must be exported");
assert.ok(!pure.includes("invoke("), "the classifier must not call invoke (stays pure)");
assert.ok(!pure.includes(".value"), "the classifier must not read refs (stays pure)");

// --- 2. FE↔BE 名称奇偶（逐字） ---
// FE 调用点
assert.ok(
  view.includes('"managed_dependency_get_feed"'),
  "ExtensionsPacksSection must invoke managed_dependency_get_feed",
);
assert.ok(
  view.includes('"managed_dependency_set_feed"'),
  "ExtensionsPacksSection must invoke managed_dependency_set_feed",
);
assert.ok(view.includes('"health_get"'), "ExtensionsPacksSection must invoke health_get for devBuild");
assert.ok(
  view.includes('feedSourceKindOf'),
  "ExtensionsPacksSection must classify the feed via the pure module",
);
assert.ok(
  view.includes('v-if="devBuild"'),
  "the feed switcher must be gated on devBuild (release never shows it)",
);
assert.ok(
  view.includes("extensions.noticeFeedSwitched"),
  "switching must toast extensions.noticeFeedSwitched",
);
// BE 定义与注册
assert.ok(
  commands.includes("pub async fn managed_dependency_set_feed"),
  "backend must define managed_dependency_set_feed",
);
assert.ok(
  commands.includes("pub async fn managed_dependency_get_feed"),
  "backend must define managed_dependency_get_feed",
);
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_set_feed,"),
  "lib.rs must register managed_dependency_set_feed in invoke_handler",
);
assert.ok(
  lib.includes("managed_dependency::commands::managed_dependency_get_feed,"),
  "lib.rs must register managed_dependency_get_feed in invoke_handler",
);
// devBuild 判定走后端 debug_assertions（覆盖 tauri dev 与 debug 构建，release 为 false）
assert.ok(lib.includes("pub dev_build: bool"), "HealthPayload must carry dev_build");
assert.ok(
  lib.includes("dev_build: cfg!(debug_assertions)"),
  "dev_build must come from cfg!(debug_assertions)",
);

// --- 2b. dev 模式本地 feed 服务（「启动/停止本地 Feed」按钮）FE↔BE 名称奇偶 ---
const devFeedServer = read("src-tauri/src/dev_feed_server.rs");
// FE 调用点
assert.ok(view.includes('"dev_feed_server_status"'), "ExtensionsPacksSection must invoke dev_feed_server_status");
assert.ok(view.includes('"dev_feed_server_start"'), "ExtensionsPacksSection must invoke dev_feed_server_start");
assert.ok(view.includes('"dev_feed_server_stop"'), "ExtensionsPacksSection must invoke dev_feed_server_stop");
assert.ok(view.includes('@click="startFeedServer"'), "the start button must be wired to startFeedServer");
assert.ok(view.includes('@click="stopFeedServer"'), "the stop button must be wired to stopFeedServer");
assert.ok(view.includes("feedServerStateLabel"), "the server chip must render via feedServerStateLabel");
// BE 定义与注册（三处成对：FE 调用 / 命令定义 / invoke_handler 注册）
for (const cmd of ["dev_feed_server_start", "dev_feed_server_stop", "dev_feed_server_status"]) {
  assert.ok(
    devFeedServer.includes(`pub fn ${cmd}`),
    `dev_feed_server.rs must define ${cmd}`,
  );
  assert.ok(
    lib.includes(`dev_feed_server::${cmd},`),
    `lib.rs must register ${cmd} in invoke_handler`,
  );
}
// release 永不启用：三条命令必须走 cfg!(debug_assertions) 门控
assert.ok(
  devFeedServer.includes("cfg!(debug_assertions)"),
  "dev_feed_server commands must be gated on cfg!(debug_assertions) (release rejects)",
);
// 只绑回环：绝不对外网监听
assert.ok(
  devFeedServer.includes('pub const LOCAL_FEED_HOST: &str = "127.0.0.1"'),
  "dev_feed_server must bind loopback only (127.0.0.1)",
);

// --- 3. 本地预设的产线锚点：build_pack_feed.py local-feed 默认 --base-url/--port ---
assert.ok(
  buildFeed.includes("http://127.0.0.1:8078"),
  "build_pack_feed.py local-feed default must stay http://127.0.0.1:8078 (LOCAL_FEED_PRESET anchor)",
);

// --- i18n：新 key 存在（跨 locale 奇偶由 test:i18n 把守） ---
assert.ok(zhCN.includes('"feedSourceLabel"'), "zh-CN must define extensions.feedSourceLabel");
assert.ok(zhCN.includes('"noticeFeedSwitched"'), "zh-CN must define extensions.noticeFeedSwitched");
assert.ok(zhCN.includes('"feedServerLabel"'), "zh-CN must define extensions.feedServerLabel");
assert.ok(zhCN.includes('"feedServerStart"'), "zh-CN must define extensions.feedServerStart");
assert.ok(zhCN.includes('"feedServerStop"'), "zh-CN must define extensions.feedServerStop");
assert.ok(
  zhCN.includes('"noticeFeedServerStarted"'),
  "zh-CN must define extensions.noticeFeedServerStarted",
);

// --- 行为单元 ---
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/extension-feed-source-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "extension-feed-source behavior checks failed");

console.log("extension-feed-source OK: pure classifier + FE/BE command parity + devBuild gate + preset anchors.");
