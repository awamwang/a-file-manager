// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建三个扩展的 Webview 页面（ADR 0037）。
 *
 * 每个 pack 单独跑一次 vite（lib/IIFE 模式），产物落到 `packs/<id>/ui/`：
 *   ui/index.html       ← 从 `src/packs/<id>/webview/index.html` 拷过来
 *   ui/assets/main.js   ← 页面 + Vue 运行时 + shim（单文件）
 *   ui/assets/style.css ← 组件 scoped 样式
 *
 * `packs/<id>/ui/` 是构建产物（已 gitignore），由 `pack-src`/`pack-dir` 打进 zip。
 */
import { build } from "vite";
import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKS = ["tool-runtime", "file-gateway", "knowledge", "ditto"];

async function buildPack(packId) {
  const htmlSrc = join(root, "src", "packs", packId, "webview", "index.html");
  if (!existsSync(htmlSrc)) {
    throw new Error(`${packId}: missing src/packs/${packId}/webview/index.html`);
  }
  process.env.AFM_PACK_ID = packId;
  await build({ configFile: join(root, "vite.webview.config.ts"), mode: "production" });
  const uiDir = join(root, "packs", packId, "ui");
  await mkdir(uiDir, { recursive: true });
  await cp(htmlSrc, join(uiDir, "index.html"));
  console.log(`[pack-ui] ${packId} → packs/${packId}/ui`);
}

for (const packId of PACKS) {
  await buildPack(packId);
}
