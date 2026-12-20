// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run tauri:build` 入口。
 *
 *   npm run tauri:build                 # 正式 release：LTO + codegen-units=1
 *   npm run tauri:build -- --fast       # 本地快速安装包
 *   npm run tauri:build -- --fast --print-plan
 *
 * --fast 仍是 release 构建（custom-protocol、无调试控制台），只临时关掉 fat LTO、
 * 提高 codegen-units，并打开 incremental，便于本机反复打可用安装包。
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FAST_PACK_CARGO_ENV,
  applyFastPackEnv,
  hasBundlesFlag,
  hostBundleList,
} from "./fast-pack-profile.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);

if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage: npm run tauri:build -- [--fast] [--print-plan] [tauri build args]

  default     official release profile (lto=true, codegen-units=1)
  --fast      local installer: release semantics, faster compile
  --print-plan  print the resolved command as JSON and exit`);
  process.exit(0);
}

const printPlan = argv.includes("--print-plan");
const fast = argv.includes("--fast");
const forwarded = argv.filter((arg) => arg !== "--print-plan" && arg !== "--fast");

if (fast && forwarded.includes("--debug")) {
  console.error("--fast cannot be combined with --debug (debug builds open a console and enable debug_assertions)");
  process.exit(1);
}

const tauriArgs = ["build", ...forwarded];
if (fast && !hasBundlesFlag(forwarded)) {
  tauriArgs.push("--bundles", hostBundleList());
}

const env = fast ? applyFastPackEnv(process.env) : { ...process.env };
const plan = {
  fast,
  debug: forwarded.includes("--debug"),
  command: "tauri",
  args: tauriArgs,
  env: fast ? { ...FAST_PACK_CARGO_ENV } : {},
};

if (printPlan) {
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  process.exit(0);
}

const tauriJs = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const result = spawnSync(process.execPath, [tauriJs, ...tauriArgs], {
  cwd: root,
  env,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
