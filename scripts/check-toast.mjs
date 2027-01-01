// SPDX-License-Identifier: GPL-3.0-or-later
// AIA-93: floating toast host + favorites/ops notices out of document flow.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const toast = readFileSync(join(root, "src/state/toast.ts"), "utf8");
const host = readFileSync(join(root, "src/components/shell/ToastHost.vue"), "utf8");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const nav = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");
const discovery = readFileSync(join(root, "src/views/DiscoveryView.vue"), "utf8");
const projects = readFileSync(join(root, "src/views/ProjectsView.vue"), "utf8");
const workGroups = readFileSync(join(root, "src/views/WorkGroupsView.vue"), "utf8");
// ADR-0023 + Dashboard/Packs merge: Extensions pack operations (install/update/enable/disable/uninstall)
// moved into the merged Packs section; that is where toast feedback is wired now.
const extensions = readFileSync(join(root, "src/components/extensions/ExtensionsPacksSection.vue"), "utf8");
const ctx = readFileSync(join(root, "src/components/navigator/NavigatorContextMenu.vue"), "utf8");
const en = JSON.parse(readFileSync(join(root, "src/i18n/locales/en.json"), "utf8"));

assert.ok(toast.includes("showToast"));
assert.ok(toast.includes("toastSuccess"));
assert.ok(toast.includes("pauseToast"));
assert.ok(toast.includes("resumeToast"));
assert.ok(toast.includes("ERROR_MS"));
// error 提示常驻，必须点「确认」才消除，不自动消失。
assert.ok(/const ERROR_MS\s*=\s*0\b/.test(toast));
assert.ok(host.includes("position: fixed"));
assert.ok(host.includes("toast-host"));
assert.ok(host.includes("bottom:"));
assert.ok(host.includes("right:"));
assert.ok(host.includes("common.dismiss"));
assert.ok(host.includes("common.confirm"));
assert.ok(host.includes("item.kind === 'error'"));
assert.ok(host.includes("toast-ack"));
assert.ok(host.includes("pauseToast"));
assert.ok(host.includes("resumeToast"));
assert.ok(host.includes("user-select: text"));
assert.ok(!host.includes(":aria-label=\"'Dismiss'\""));
assert.ok(shell.includes("ToastHost"));
assert.ok(shell.includes('id="afm-toast-host"') || host.includes('id="afm-toast-host"'));
assert.ok(nav.includes("toastSuccess") || nav.includes("toastError"));
assert.ok(!nav.includes('fluent-banner--success">{{ notice }}'));
assert.ok(discovery.includes("toastSuccess"));
assert.ok(discovery.includes("syntaxHint") || discovery.includes("discovery.syntaxHint"));
assert.ok(projects.includes("toastSuccess"));
assert.ok(!projects.includes("const notice = ref"));
assert.ok(workGroups.includes("toastSuccess") || workGroups.includes("toastInfo"));
assert.ok(extensions.includes("toastSuccess"));
assert.ok(!extensions.includes("const notice = ref"));
assert.ok(ctx.includes("favoriteAdded"));
// 右键菜单的失败提示以 error 级别发出，不再以 success 绿框弹出。
assert.ok(
  ctx.includes('notice: [message: string, kind?: "success" | "error", undoable?: boolean]'),
);
assert.ok(ctx.includes('emit("notice", message, "error")'));
assert.ok(ctx.includes("notifyError(localizeFileOpError"));
assert.ok(/function onNotice\([\s\S]{0,120}message: string,[\s\S]{0,100}kind: "success" \| "error"/.test(nav));
assert.ok(/function onNotice\(message: string, kind: "success" \| "error"/.test(discovery));
assert.ok(!shell.includes("chrome-wg-banner"));
assert.ok(en.discovery.syntaxHint);
assert.equal(en.common.dismiss, "Dismiss");
assert.equal(en.common.confirm, "Confirm");

console.log("toast checks OK (AIA-93/97).");
