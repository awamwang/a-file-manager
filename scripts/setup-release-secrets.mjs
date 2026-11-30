#!/usr/bin/env node
/**
 * 把本地 scripts/release-secrets.env 中的 token 同步到 GitHub Actions Secrets。
 *
 * 用法：
 *   npm run secrets:sync -- [options]
 *
 *   --check            只检查本地是否填写 + 线上是否存在，不写入
 *   --dry-run          预览将要写入的 secret 名称，不写入
 *   --file <path>      指定本地 env 文件（默认 scripts/release-secrets.env）
 *   --repo <owner/repo> 目标仓库（默认 awamwang/a-file-manager）
 *   --use-gh-token     本地值为空时，用当前 `gh auth token` 填充
 *                      SCOOP_BUCKET_TOKEN / WINGET_PAT（需 gh 已登录且有 repo scope）
 *   --help
 *
 * 安全约定：
 * - 值通过 stdin 传给 `gh secret set`（不指定 --body 时即从 stdin 读），
 *   不出现在进程参数或日志里；兼容不提供 --body-file 的 gh 版本。
 * - 只输出 secret 名称，绝不回显 token 内容。
 * - 需要 GitHub CLI 已登录（gh auth status），且对目标仓库有 admin 权限。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KNOWN = ["HOMEBREW_TAP_TOKEN", "SCOOP_BUCKET_TOKEN", "WINGET_PAT"];
const GH_TOKEN_FALLBACK = ["SCOOP_BUCKET_TOKEN", "WINGET_PAT"];

function parseArgs(argv) {
  const out = {
    file: resolve(ROOT, "scripts/release-secrets.env"),
    repo: "awamwang/a-file-manager",
    check: false,
    dryRun: false,
    useGhToken: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") out.check = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--use-gh-token") out.useGhToken = true;
    else if (a === "--file") out.file = resolve(process.cwd(), argv[++i] ?? "");
    else if (a === "--repo") out.repo = argv[++i] ?? out.repo;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`未知参数：${a}（用 --help 查看用法）`);
  }
  return out;
}

function parseEnv(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.replace(/^export\s+/, "").match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function runGh(args, input) {
  const result = spawnSync("gh", args, {
    input,
    encoding: "utf8",
    cwd: ROOT,
  });
  if (result.error) throw new Error(`无法执行 gh：${result.error.message}`);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`gh ${args.slice(0, 2).join(" ")} 失败${detail ? `：${detail}` : ""}`);
  }
  return (result.stdout || "").trim();
}

function remoteSecrets(repo) {
  const names = runGh(["api", `repos/${repo}/actions/secrets`, "--jq", ".secrets[].name"]);
  return new Set(names.split("\n").map((s) => s.trim()).filter(Boolean));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^\s*\/\*+\s*/, ""));
    return;
  }

  if (!existsSync(args.file)) {
    throw new Error(
      `找不到本地密钥文件：${args.file}\n` +
        `请复制 scripts/release-secrets.example.env 为 scripts/release-secrets.env 并填入 token。`,
    );
  }
  const local = parseEnv(readFileSync(args.file, "utf8"));

  if (args.useGhToken) {
    let cliToken = null;
    for (const name of GH_TOKEN_FALLBACK) {
      if (local[name]) continue;
      if (cliToken === null) cliToken = runGh(["auth", "token"]);
      local[name] = cliToken;
    }
    if (cliToken !== null) {
      console.warn(
        "[注意] 正在复用当前 gh 登录 token 作为 Actions Secret。" +
          "它等价于把你的 GitHub 登录凭据放进 CI，建议尽快换成专用 PAT。",
      );
    }
  }

  const filled = KNOWN.filter((name) => local[name]);

  if (args.check) {
    const remote = remoteSecrets(args.repo);
    console.log(`目标仓库：${args.repo}`);
    for (const name of KNOWN) {
      const hasLocal = Boolean(local[name]);
      const hasRemote = remote.has(name);
      console.log(
        `- ${name.padEnd(20)} 本地：${hasLocal ? "已填" : "空  "}  线上：${hasRemote ? "已配置" : "未配置"}`,
      );
    }
    console.log(
      "\n说明：SCOOP_BUCKET_TOKEN 未配置时 workflow 会回退到 HOMEBREW_TAP_TOKEN；" +
        "WINGET_PAT 未配置时只上传 manifest artifact。",
    );
    return;
  }

  if (filled.length === 0) {
    console.log("本地密钥文件里没有填写任何 token，无需同步。");
    return;
  }

  if (args.dryRun) {
    console.log("[dry-run] 将写入以下 Secrets（不输出值）：");
    for (const name of filled) console.log(`- ${name}`);
    return;
  }

  let failed = false;
  for (const name of filled) {
    try {
      runGh(["secret", "set", name, "--repo", args.repo], local[name]);
      console.log(`✓ 已同步 ${name}`);
    } catch (error) {
      failed = true;
      console.error(`✗ ${name}：${error.message}`);
    }
  }
  const remote = remoteSecrets(args.repo);
  const missing = filled.filter((name) => !remote.has(name));
  if (missing.length) {
    failed = true;
    console.error(`以下 Secrets 在线上仍不可见：${missing.join(", ")}`);
  } else {
    console.log(`\n完成：${filled.length} 个 Secrets 已写入 ${args.repo}。`);
  }
  if (failed) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
}
