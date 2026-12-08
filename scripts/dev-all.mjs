// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * dev:all — 一条命令并发拉起「宿主热更 + 扩展页热更」（ADR 0037）。
 *
 * 背景：`tauri dev` 的 vite 只编宿主 `src/`，不碰 `src/packs/**`，也不同步扩展页产物；
 * `dev:pack-ui` 负责编译扩展页并覆盖进已安装副本（%APPDATA%\...\feature-packs）。
 * 二者是两条独立链路，本脚本把它们拉在同一进程组：任一退出即结束另一个，Ctrl+C 一并收摊。
 *
 * 注意（沿用既有约定，本脚本不改变它）：
 *   1. `dev:pack-ui` 只同步「已安装」的 pack（APPDATA 下没有 awam.<id> 会跳过并告警）。
 *   2. 宿主窗口可能在首次 build:pack-ui 完成前就打开 → 扩展页先见旧/空 bundle，
 *      重进该扩展页（或宿主重发 init）即可加载新 UI。
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** label → `npm run` 参数（走 npm 复用各脚本既有 env / 约定）。 */
const TASKS = [
  ["tauri:dev", ["run", "tauri", "--", "dev"]],
  ["dev:pack-ui", ["run", "dev:pack-ui"]],
];

const children = new Map();
let shuttingDown = false;

function alive(child) {
  return child.exitCode === null && child.signalCode === null;
}

function killTree(child, label) {
  try {
    if (process.platform === "win32") {
      // npm 会派生 vite / cargo / tauri 子进程；只杀直接子进程会留下孤儿占用 1420 端口。
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch (err) {
    console.warn(`[dev:all] 终止 ${label} 失败: ${err.message}`);
  }
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const [label, child] of children) {
    if (alive(child)) {
      console.log(`[dev:all] 终止 ${label}`);
      killTree(child, label);
    }
  }
  process.exit(code);
}

for (const [label, args] of TASKS) {
  console.log(`[dev:all] 启动 ${label}：npm ${args.join(" ")}`);
  const child = spawn("npm", args, { cwd: root, stdio: "inherit", shell: true });
  children.set(label, child);
  child.on("error", (err) => {
    console.error(`[dev:all] ${label} 启动失败: ${err.message}`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.log(`[dev:all] ${label} 退出（code=${code} signal=${signal ?? "-"}）`);
    const anyAlive = [...children.values()].some(alive);
    // 任一进程结束都视为「这组一起结束」：另一个还活着则连带收掉，避免残留。
    if (anyAlive) {
      console.log("[dev:all] 仍有进程在跑 → 结束全部");
      shutdown(code ?? 1);
    } else {
      process.exit(code ?? 0);
    }
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log(
  "[dev:all] 宿主 http://localhost:1420 + 扩展页 watch 已拉起 — Ctrl+C 全部退出",
);
