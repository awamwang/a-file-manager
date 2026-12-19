// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展开发模式（dev mode：仓库 packs 目录全局开关热加载，Extensions → Packs
 * 分区）的 surface gate —— ADR 0025 baseline。
 *
 * 覆盖三层中的 wiring 层（行为由 cargo dev_link 测试 + install/update 语义测试把守）：
 * 1. FE↔BE 名称奇偶：invoke("extension_host_dev_mode_status"/"..._set") 与
 *    dev_link.rs 命令定义、lib.rs invoke_handler 注册逐字成对（重命名 = 静默断连）；
 * 2. 事件常量成对：PACK_RELOADED_EVENT（FE state）↔ extension-host:pack-reloaded（BE）；
 * 3. 热重载链路锚点：ExtensionWebview 以 `<!-- afm-reload:<nonce> -->` srcdoc 标记重载、App 全局订阅、
 *    开关接线（toggleDevMode → setPackDevMode）、卸载停监视（on_pack_uninstalled）、
 *    启动重挂（reattach_dev_mode）；
 * 4. 安全边界（负面断言）：webview_api.rs 白名单绝不出现安装/开关类命令；
 *    dev 命令必须 cfg!(debug_assertions) 门控（release 拒绝，同 dev_feed_server 先例）；
 *    旧 per-pack 链接命令不得残留（前端不得再 invoke）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const state = read("src/state/packDevLinks.ts");
const webview = read("src/components/extensions/ExtensionWebview.vue");
const section = read("src/components/extensions/ExtensionsPacksSection.vue");
const appVue = read("src/App.vue");
const devLink = read("src-tauri/src/extension_host/dev_link.rs");
const commands = read("src-tauri/src/extension_host/commands.rs");
const lib = read("src-tauri/src/lib.rs");
const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
const zhCN = read("src/i18n/locales/zh-CN.json");

// --- 1. FE↔BE 名称奇偶（逐字成对） ---
const DEV_MODE_COMMANDS = [
  "extension_host_dev_mode_status",
  "extension_host_dev_mode_set",
];
// FE 调用点
assert.ok(
  state.includes('"extension_host_dev_mode_status"'),
  "packDevLinks.ts must invoke extension_host_dev_mode_status",
);
assert.ok(
  state.includes('"extension_host_dev_mode_set"'),
  "packDevLinks.ts must invoke extension_host_dev_mode_set",
);
// 旧 per-pack 链接命令不得残留（一次性迁移到全局开关）
for (const legacy of ["extension_host_dev_link", "extension_host_dev_unlink", "extension_host_dev_links"]) {
  assert.ok(
    !state.includes(`"${legacy}"`),
    `packDevLinks.ts must no longer invoke ${legacy} (replaced by the global toggle)`,
  );
}
// BE 定义与注册
for (const cmd of DEV_MODE_COMMANDS) {
  assert.ok(
    devLink.includes(`pub async fn ${cmd}`) || devLink.includes(`pub fn ${cmd}`),
    `dev_link.rs must define ${cmd}`,
  );
  assert.ok(
    lib.includes(`extension_host::${cmd},`),
    `lib.rs must register ${cmd} in invoke_handler`,
  );
}

// --- 2. 事件常量成对（FE ↔ BE） ---
assert.ok(
  devLink.includes('pub const PACK_RELOADED_EVENT: &str = "extension-host:pack-reloaded"'),
  "dev_link.rs must define PACK_RELOADED_EVENT as extension-host:pack-reloaded",
);
assert.ok(
  state.includes('export const PACK_RELOADED_EVENT = "extension-host:pack-reloaded"'),
  "packDevLinks.ts must mirror PACK_RELOADED_EVENT verbatim",
);
assert.ok(
  state.includes("listen<PackReloadedEvent>(PACK_RELOADED_EVENT"),
  "packDevLinks.ts must listen on PACK_RELOADED_EVENT",
);
// 重载反应链：bump epoch + 重取贡献 + toast 正负两态
assert.ok(
  state.includes("packReloadEpochs[payload.packId]"),
  "reload listener must bump packReloadEpochs",
);
assert.ok(
  state.includes("void reloadContributions()"),
  "reload listener must refresh contributions",
);
assert.ok(
  state.includes("extensions.devModeReloaded"),
  "successful reload must toast extensions.devModeReloaded",
);
assert.ok(
  state.includes("extensions.devModeReloadFailed"),
  "failed reload must toast extensions.devModeReloadFailed",
);

// --- 3. 热重载链路锚点 ---
// ExtensionWebview：epoch → iframe cache-bust 重载
assert.ok(
  webview.includes("packReloadEpochs[props.packId]"),
  "ExtensionWebview must read packReloadEpochs for its pack",
);
assert.ok(
  webview.includes("afm-reload:${nonce}"),
  "ExtensionWebview must reload the srcdoc iframe with an afm-reload nonce marker",
);
// Packs 分区：devBuild 门控 + 全局开关接线（一个 checkbox，无逐包控制）
assert.ok(
  section.includes('v-if="devBuild"'),
  "the dev mode card must be gated on devBuild (release never shows it)",
);
assert.ok(
  section.includes("@change=\"toggleDevMode\""),
  "the dev mode toggle must be wired to toggleDevMode",
);
assert.ok(
  section.includes("await setPackDevMode(enabled)"),
  "toggleDevMode must call setPackDevMode with the checkbox state",
);
assert.ok(
  section.includes("box.checked = !enabled;"),
  "toggleDevMode must roll the checkbox back when the backend rejects",
);
assert.ok(
  section.includes('"extension_host_list_packs"'),
  "ExtensionsPacksSection must keep refreshing via extension_host_list_packs",
);
// App 全局订阅（保存源文件可能发生在任何页面）
assert.ok(
  appVue.includes("ensurePackDevLinksStarted"),
  "App.vue must start the global pack-reloaded listener on mount",
);
// 后端：卸载停监视（否则监视线程会把刚卸载的 pack 复活）
assert.ok(
  commands.includes("super::dev_link::on_pack_uninstalled(&id)"),
  "extension_host_uninstall_pack must stop the pack's dev mode watcher on uninstall",
);
assert.ok(
  devLink.includes("pub(crate) fn on_pack_uninstalled"),
  "dev_link.rs must define on_pack_uninstalled",
);
// 后端：启动重挂
assert.ok(
  devLink.includes("pub(crate) fn reattach_dev_mode"),
  "dev_link.rs must define reattach_dev_mode",
);
assert.ok(
  lib.includes("extension_host::reattach_dev_mode(app.handle(), &dir)"),
  "lib.rs startup must reattach dev mode after load_from_disk",
);
// 仓库 packs 目录定位：编译期 CARGO_MANIFEST_DIR（dev 构建必然在源码树里）
assert.ok(
  devLink.includes('env!("CARGO_MANIFEST_DIR")'),
  "repo_packs_dir must be located via CARGO_MANIFEST_DIR (compile-time source checkout)",
);

// --- 4. 安全边界（负面断言） ---
// webview 页面白名单绝不出现 dev mode 安装/开关类命令（页面不得自装/自开关）
for (const cmd of DEV_MODE_COMMANDS) {
  assert.ok(
    !webviewApi.includes(cmd),
    `webview_api.rs must never allow ${cmd} from extension webviews`,
  );
}
// dev 命令必须 release 拒绝：cfg!(debug_assertions) 门控（同 dev_feed_server 先例）
assert.ok(
  devLink.includes("cfg!(debug_assertions)"),
  "dev mode commands must be gated on cfg!(debug_assertions) (release rejects)",
);

// --- i18n：新 key 存在（跨 locale 奇偶由 test:i18n 把守） ---
for (const key of [
  "devModeTitle",
  "devModeHint",
  "devModeNoticeOn",
  "devModeNoticeOff",
  "devModeReloaded",
  "devModeReloadFailed",
]) {
  assert.ok(zhCN.includes(`"${key}"`), `zh-CN must define extensions.${key}`);
}
// 旧 devLink 键不得残留（已全部换成 devMode*）
assert.ok(
  !zhCN.includes('"devLink'),
  "zh-CN must not keep legacy devLink* keys (replaced by devMode*)",
);

console.log("extension-dev-mode OK: FE/BE command parity + event pair + toggle wiring + reload chain anchors + webview denylist + devBuild gating.");
