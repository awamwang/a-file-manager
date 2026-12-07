// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * dev:pack-ui — 扩展页开发热重载（ADR 0037）。
 *
 * 背景：`tauri dev` 的 vite 只编译宿主 `src/`，**不会**重编 `src/packs/**` 的扩展页，
 * 也不会把产物同步到运行时真正加载的 `%APPDATA%\...\feature-packs\<id>\ui\`。于是改
 * 扩展页要手动 build:pack-ui + 覆盖 app_data + 重启，极易看到旧 bundle。
 *
 * 本脚本把这套闭环自动化：
 *   1. 启动先全量 `build:pack-ui` 一次；
 *   2. 把每个 pack 的 `ui/` 与 `pack.json` 覆盖进已安装副本（只动这两项，
 *      保留 `deps/`、`sidecar/`、`uv.lock`、`src/` 等运行态目录）；
 *   3. watch 扩展页相关源（`src/packs`、`src/webview`、`PackConfigForm`、
 *      `src/i18n/locales`、`packs/<id>/pack.json`），改动防抖后回到第 1 步。
 *
 * 宿主侧改动（ExtensionsView / 路由 / ExtensionWebview）仍由 `tauri dev` 的 vite 热更，
 * 不在本脚本职责内。iframe 拿到新 ui 后需重进该扩展页（或宿主重发 init）才会重载。
 */
import { spawn } from "node:child_process";
import { cp, stat } from "node:fs/promises";
import { existsSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKS = ["tool-runtime", "file-gateway", "knowledge", "ditto"];

/** 已安装副本根：`%APPDATA%\com.a-file-manager.app\feature-packs`（与 Tauri app_data_dir 一致）。 */
function installedRoot() {
  const base = process.env.APPDATA || process.env.XDG_CONFIG_HOME || "";
  if (!base) {
    console.warn("[dev:pack-ui] 未找到 APPDATA，跳过同步（仅重建 bundle）");
    return null;
  }
  return join(base, "com.a-file-manager.app", "feature-packs");
}

function runBuild() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "scripts", "build-pack-ui.mjs")], {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env },
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`build:pack-ui exited ${code}`)),
    );
  });
}

/** 只覆盖已安装副本里的 ui/ 与 pack.json，其余目录一律不动。 */
async function syncPack(installRoot, packId) {
  const target = join(installRoot, `awam.${packId}`);
  if (!existsSync(target)) {
    console.warn(`[dev:pack-ui] 未安装 awam.${packId}，跳过同步`);
    return;
  }
  const srcUi = join(root, "packs", packId, "ui");
  const dstUi = join(target, "ui");
  await cp(srcUi, dstUi, { recursive: true, force: true });
  await cp(join(root, "packs", packId, "pack.json"), join(target, "pack.json"), { force: true });
  console.log(`[dev:pack-ui] synced awam.${packId} → ${target}`);
}

let running = false;
const queue = { pending: false, timer: null };

async function rebuildAndSync() {
  if (running) {
    queue.pending = true;
    return;
  }
  running = true;
  try {
    await runBuild();
    const installRoot = installedRoot();
    if (installRoot && existsSync(installRoot)) {
      for (const packId of PACKS) await syncPack(installRoot, packId);
    }
    console.log("[dev:pack-ui] done — 重进扩展页即可看到新 UI");
  } catch (err) {
    console.error("[dev:pack-ui] build failed:", err.message);
  } finally {
    running = false;
    if (queue.pending) {
      queue.pending = false;
      schedule();
    }
  }
}

function schedule() {
  if (queue.timer) clearTimeout(queue.timer);
  queue.timer = setTimeout(rebuildAndSync, 400);
}

/** 被 watch 的源根（存在才监听）。 */
const WATCH_TARGETS = [
  join(root, "src", "packs"),
  join(root, "src", "webview"),
  join(root, "src", "i18n", "locales"),
  join(root, "src", "components", "extensions", "PackConfigForm.vue"),
  join(root, "packs"),
];

function shouldRebuild(file) {
  if (!file) return true;
  const f = file.replace(/\\/g, "/");
  // packs/*/ui、packs/*/deps、packs/*/.venv 等产物/依赖目录不触发（避免自激循环）。
  if (/\/packs\/[^/]+\/(ui|deps|\.venv|sidecar|data)\//.test(f)) return false;
  if (/\/src\/packs\/[^/]+\/webview\/index\.html$/.test(f)) return true;
  return (
    /\/src\/packs\//.test(f) ||
    /\/src\/webview\//.test(f) ||
    /\/src\/i18n\/locales\//.test(f) ||
    /\/src\/components\/extensions\/PackConfigForm\.vue$/.test(f) ||
    /\/packs\/[^/]+\/pack\.json$/.test(f)
  );
}

async function startWatch() {
  for (const target of WATCH_TARGETS) {
    if (!existsSync(target)) continue;
    let recursive = true;
    // 目录才用 recursive；单文件（PackConfigForm.vue）直接 watch。
    try {
      recursive = (await stat(target)).isDirectory();
    } catch {
      continue;
    }
    try {
      const watcher = watchCompat(target, recursive);
      watcher.on("change", (_event, file) => {
        if (shouldRebuild(file ? join(target, file) : target)) schedule();
      });
    } catch (err) {
      console.warn(`[dev:pack-ui] watch failed for ${target}: ${err.message}`);
    }
  }
}

/** Windows 上目录 recursive 支持良好；个别平台不支持时降级为仅顶层。 */
function watchCompat(target, recursive) {
  try {
    return watch(target, { recursive });
  } catch {
    return watch(target);
  }
}

await rebuildAndSync();
await startWatch();
console.log("[dev:pack-ui] watching src/packs, src/webview, locales, PackConfigForm, pack.json — Ctrl+C 退出");
