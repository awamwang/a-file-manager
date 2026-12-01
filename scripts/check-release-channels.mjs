// SPDX-License-Identifier: GPL-3.0-or-later
// 发版渠道注册门禁：新版本沿用模板时，必须按下载源类型分别重写地址。
//
// 为什么单独设门禁：github 与 edgeone 的 url 语义不同（Release 页 vs 镜像直链）。
// 统一替换不会让构建失败，只会让官网的 EdgeOne 按钮悄悄指回 GitHub——下载仍能完成，
// 所以没人会发现镜像源已经失效。
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runner = join(root, "scripts", "release-channels-checks.ts");
const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;

const result = spawnSync(
  process.execPath,
  ["--import", registerUrl, "--experimental-strip-types", runner],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
