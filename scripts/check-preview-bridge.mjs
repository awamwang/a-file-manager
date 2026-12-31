// SPDX-License-Identifier: GPL-3.0-or-later
// AIA-168 / AIA-174 / AIA-244 / AIA-254: Preview Bridge — Space →
// QuickLook → Peek → builtin (+ selection follow); × dismiss sticky.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { parse } from "vue/compiler-sfc";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const bridgeRs = read("src-tauri/src/preview_bridge/mod.rs");
const libRs = read("src-tauri/src/lib.rs");
const defaults = read("src-tauri/src/settings/defaults.rs");
const migrate = read("src-tauri/src/settings/migrate.rs");
const types = read("src-tauri/src/settings/types.rs");
const registry = read("src/shortcuts/registry.ts");
const runtime = read("src/shortcuts/runtime.ts");
const chord = read("src/shortcuts/chord.ts");
const nav = read("src/views/NavigatorView.vue");
const fe = read("src/state/previewBridge.ts");
const pane = read("src/components/navigator/PreviewPane.vue");
const fields = read("src/i18n/settingsFields.ts");

assert.ok(bridgeRs.includes("preview_bridge_invoke"));
assert.ok(bridgeRs.includes("preview_bridge_switch"));
assert.ok(bridgeRs.includes("preview_bridge_dismiss"));
assert.ok(bridgeRs.includes("dismiss_bridge"));
assert.ok(bridgeRs.includes("PowerToys.Peek.UI.exe"));
assert.ok(bridgeRs.includes("QuickLook.App.Pipe."));
assert.ok(bridgeRs.includes("QuickLook.App.PipeMessages.Toggle|"));
assert.ok(bridgeRs.includes("QuickLook.App.PipeMessages.Switch|"));
assert.ok(bridgeRs.includes("fallback_builtin"));
assert.ok(bridgeRs.includes("session_active"));
assert.ok(bridgeRs.includes("dismiss_clears_builtin_session_and_stays_inactive"));
assert.ok(bridgeRs.includes("pick_auto_backend"));
assert.ok(bridgeRs.includes("auto_prefers_quicklook_before_peek"));
assert.ok(bridgeRs.includes("auto_falls_back_to_peek_when_quicklook_missing"));
assert.ok(
  bridgeRs.includes("Windows tries classic QuickLook Named Pipe first") ||
    bridgeRs.includes("try classic QuickLook Named Pipe first"),
  "Windows auto must document QL-before-Peek (AIA-254)",
);
assert.ok(
  bridgeRs.includes("host-native Quick Look provider") &&
    bridgeRs.includes("crate::platform::preview_provider()"),
  "macOS preview must go through the registered platform provider",
);
assert.ok(
  read("src-tauri/src/settings/platform_policy.rs").includes("allowed_preview_values"),
  "preview values must come from the platform policy, not a static OS-agnostic enum",
);
assert.ok(
  bridgeRs.includes("not a claim") ||
    bridgeRs.includes("not zero-adapter") ||
    bridgeRs.includes("thin protocol"),
  "Rust module must not claim zero-adapter for all QL",
);
assert.ok(libRs.includes("preview_bridge::preview_bridge_invoke"));
assert.ok(libRs.includes("preview_bridge::preview_bridge_switch"));
assert.ok(libRs.includes("preview_bridge::preview_bridge_dismiss"));
assert.ok(defaults.includes('"preview.externalProvider"'));
assert.ok(defaults.includes('"auto"'));
assert.ok(defaults.includes('"peek"'));
assert.ok(defaults.includes('"quicklook"'));
assert.ok(migrate.includes("schema v7"));
assert.ok(
  /SETTINGS_SCHEMA_VERSION:\s*u32\s*=\s*\d+/.test(types),
  "settings schema version const must remain",
);
assert.ok(
  Number(types.match(/SETTINGS_SCHEMA_VERSION:\s*u32\s*=\s*(\d+)/)?.[1] ?? 0) >= 7,
  "preview.externalProvider requires schema >= 7",
);

assert.ok(registry.includes('id: "navigator.previewBridge"'));
assert.ok(registry.includes('key: "space"'));
assert.ok(chord.includes('if (key === " ") return "space"'));
assert.ok(runtime.includes("isEditableTarget"));
assert.ok(nav.includes("navigator.previewBridge"));
assert.ok(nav.includes("invokePreviewBridge"));
assert.ok(nav.includes("switchPreviewBridge"));
assert.ok(nav.includes("dismissPreviewBridge"));
assert.ok(nav.includes("closePreviewPane"));
assert.ok(nav.includes('previewBridgeSessionActive'));
assert.ok(nav.includes("previewBridgeForcePane"));
assert.ok(nav.includes('@close="closePreviewPane"'));
// Persistent preview session: tab switch / Work Group switch / navigation /
// empty selection / OS focus loss must not end the external preview session.
assert.ok(
  !nav.includes("previewSessionDir"),
  "preview session must not be bound to a directory/tab (tab + Work Group switches keep following)",
);
assert.ok(
  !nav.includes("AFM lost OS focus while a Space session was active"),
  "losing OS focus must not end the preview session",
);
assert.ok(
  !nav.includes("old session is stale"),
  "tab navigation must not discard the preview session",
);
assert.ok(
  /Tab \/ Work Group switches and navigation clear the selection[\s\S]{0,400}?return;/.test(nav),
  "empty selection (tab / Work Group switch clear) keeps the session alive",
);
assert.ok(
  bridgeRs.includes("quicklook_window_visible"),
  "QuickLook manual close is detected through a visible preview window probe",
);
assert.ok(bridgeRs.includes("HwndWrapper[QuickLook.exe;;"));
assert.ok(bridgeRs.includes("quicklook_follow_decision"));
assert.ok(bridgeRs.includes("quicklook_window_seen"));
assert.ok(bridgeRs.includes("quicklook_follow_ends_only_after_window_was_seen_open"));
assert.ok(bridgeRs.includes("quicklook_window_class_matches_visible_wpf_wrapper_only"));
assert.ok(fe.includes("preview_bridge_invoke"));
assert.ok(fe.includes("preview_bridge_switch"));
assert.ok(fe.includes("preview_bridge_dismiss"));
assert.ok(fe.includes("dismissPreviewBridge"));
assert.ok(fe.includes("previewBridgeSessionActive"));
assert.ok(fe.includes("sessionEpoch"));
assert.ok(fields.includes('"preview.externalProvider"'));

assert.ok(pane.includes('emit("close")') || pane.includes("emit('close')"));
assert.ok(pane.includes("preview-close"));
assert.ok(pane.includes("common.dismiss"));
assert.ok(pane.includes('name="close"'));

// 直接执行组件普通脚本里的纯调度器，手动控制慢盘返回顺序，不依赖计时或桌面环境。
const { descriptor, errors } = parse(pane);
assert.deepEqual(errors, []);
assert.ok(descriptor.script, "预览窗格提供独立的请求调度器");
const { outputText: queueSource } = ts.transpileModule(descriptor.script.content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { createPreviewQueue } = await import(`data:text/javascript,${encodeURIComponent(queueSource)}`);
const requests = [];
const published = [];
const select = createPreviewQueue(
  (path) => new Promise((resolve, reject) => requests.push({ path, resolve, reject })),
  (payload) => published.push(payload),
);
for (let i = 0; i < 100; i++) select(`file${i}`);
assert.deepEqual(requests.map((r) => r.path), ["file0", "file1"], "慢盘最多两个在途请求");
requests[1].reject(new Error("stale"));
await Promise.resolve();
assert.deepEqual(requests.map((r) => r.path), ["file0", "file1", "file99"], "只补发最新选择");
assert.deepEqual(published, [], "过期错误不能结束最新选择的加载状态");
requests[2].resolve({ path: "file99" });
await Promise.resolve();
requests[0].resolve({ path: "file0" });
await Promise.resolve();
assert.deepEqual(published, [{ path: "file99" }], "旧结果不能覆盖新预览");

select("a");
select("b");
select("queued");
select(null);
requests[3].resolve({ path: "a" });
requests[4].reject(new Error("closed"));
await Promise.resolve();
assert.equal(requests.length, 5, "关闭时清空待发请求");
assert.equal(published.length, 1, "关闭后在途成功或失败均失效");
select("a");
requests[5].reject(new Error("unreadable"));
await Promise.resolve();
assert.equal(published[1]?.path, "a");
assert.equal(published[1]?.error, "unreadable");

select("same");
select(null);
select("same");
requests[7].resolve({ path: "same", text: "fresh" });
requests[6].reject(new Error("stale"));
await Promise.resolve();
assert.deepEqual(published.slice(2), [{ path: "same", text: "fresh" }], "重开同一路径也须隔离旧请求");

const previewRs = read("src-tauri/src/preview/mod.rs");
assert.ok(libRs.includes("preview::preview_load"));
assert.ok(/#\[tauri::command\]\s*pub async fn preview_load\(/.test(previewRs));
assert.ok(/spawn_blocking\(move \|\| preview_load_blocking\(/.test(previewRs));
assert.ok(pane.includes('invoke<PreviewPayload>("preview_load", { path })'));
assert.ok(pane.includes("const queuePreview = createPreviewQueue("));
assert.ok(pane.includes("queuePreview(path)"));
assert.ok(pane.includes("([, path]) => load(path)"), "关闭窗格也进入失效逻辑");
assert.ok(pane.includes("onBeforeUnmount(() => load(null))"));
assert.ok(/if \(!props.enabled \|\| !path\)\s*\{\s*queuePreview\(null\)/.test(pane));
assert.ok(/if \(isVirtualEntryPath\(path\)\)\s*\{\s*queuePreview\(null\)/.test(pane));

const en = JSON.parse(read("src/i18n/locales/en.json"));
const autoLabel = en.settings.fields.preview.externalProvider.options.auto;
assert.equal(autoLabel.includes("Peek"), true);
assert.ok(
  autoLabel.includes("QuickLook → Peek"),
  `auto option must prefer QuickLook before Peek, got: ${autoLabel}`,
);
assert.ok(
  en.settings.fields.preview.externalProvider.description.includes("prefers classic QuickLook") ||
    en.settings.fields.preview.externalProvider.description.includes("Missing QL"),
  "en description should explain QL-first / silent fallback",
);
assert.ok(en.shortcuts.items.navigatorPreviewBridge);
assert.ok(en.previewBridge.fallbackBuiltin);
assert.ok(en.common.dismiss);

const zh = JSON.parse(read("src/i18n/locales/zh-CN.json"));
assert.ok(
  zh.settings.fields.preview.externalProvider.options.auto.includes("QuickLook → Peek"),
  "zh-CN auto label must prefer QuickLook before Peek",
);

console.log(
  "Preview Bridge checks OK (QL→Peek→builtin + selection follow + AIA-244 × dismiss sticky).",
);
