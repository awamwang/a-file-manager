// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Fast pre-commit Rust compile check.
 *
 * Runs an incremental `cargo check` against src-tauri and reports only the
 * diagnostics that matter, with a hard wall-clock budget (default 12s) so a
 * cold cache / busy target can never stall a commit indefinitely.
 *
 * Why not `npm run test:rust`: that compiles the test harness and runs every
 * test (minutes). This script only asks rustc "does the default dev flavor
 * still type-check?" — the same feature set `tauri dev` uses (default =
 * ai-addon), so a warm target stays warm.
 *
 * Measured on this repo (warm target, no competing cargo):
 *   no source change  ~1.5s
 *   leaf module edit  ~5s
 * Cold target, Cargo.toml / Cargo.lock edits, edits to the crate root module
 * (lib.rs) or another cargo process holding the build lock all exceed the
 * budget — the script aborts and tells you why instead of hanging.
 *
 * Usage:
 *   node scripts/check-rust-quick.mjs                 # errors fail, warnings print
 *   node scripts/check-rust-quick.mjs --deny-warnings # warnings also fail
 *   node scripts/check-rust-quick.mjs --timeout 30000 # custom budget (ms)
 *   AFM_SKIP_RUST_CHECK=1 git commit ...              # bypass (hook only)
 *
 * Exit codes: 0 = clean / warnings only, 1 = compile errors or timeout.
 *
 * Deliberately NOT a `test:*` gate: ADR 0025 requires the `npm test` chain to be
 * deterministic, while this helper aborts on a wall-clock budget (cold target / held
 * cargo build lock). Wired as `npm run check:rust` + `.git/hooks/pre-commit`; exempted
 * from the check-*.mjs wiring invariant in `scripts/check-test-hygiene.mjs`.
 */
import { spawn } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const denyWarnings = args.includes("--deny-warnings");
const timeoutIdx = args.indexOf("--timeout");
const timeoutMs = Number.parseInt(
  timeoutIdx >= 0 ? args[timeoutIdx + 1] : process.env.AFM_RUST_CHECK_TIMEOUT || "",
  10,
) || 12_000;

const DIAG_RE = /^(.+?):(\d+):(\d+): (error|warning)(?:\[[^\]]+\])?: (.*)$/;
// `--message-format=short` prints bare diagnostics for build scripts / cargo itself.
const BARE_ERROR_RE = /^error(?:\[[^\]]+\])?: (.*)$/;
// Only diagnostics from first-party crate sources count; ignore patched third-party
// (`patches/`) and registry noise such as incremental-lock warnings.
// cargo runs rustc with the package dir (src-tauri) as cwd, so short paths look like
// `src\file_ops\mod.rs` / `build.rs`; absolute paths contain `src-tauri`.
function isOwnPath(file) {
  const p = file.replace(/[\\/]+/g, "/");
  if (/(^|\/)(\.cargo\/registry|target|patches)\//i.test(p)) return false;
  if (p === "build.rs" || p.startsWith("src/")) return true;
  return /(^|\/)src-tauri\/(src\/|build\.rs$)/i.test(p);
}

function fmtPath(file) {
  const p = file.replace(/[\\/]+/g, "/");
  if (!/^[a-zA-Z]:\//.test(p) && !p.startsWith("/")) return p;
  const rel = relative(root.replace(/\\/g, "/"), p);
  return rel && !rel.startsWith("..") ? rel : p;
}

const started = Date.now();
const child = spawn(
  process.env.AFM_CARGO_BIN || "cargo",
  ["check", "--manifest-path", "src-tauri/Cargo.toml", "--message-format=short"],
  { cwd: root, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] },
);

let stdout = "";
let stderr = "";
let timedOut = false;
child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));

const timer = setTimeout(() => {
  timedOut = true;
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", shell: true });
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}, timeoutMs);

child.on("error", (err) => {
  clearTimeout(timer);
  console.error(`✗ 无法启动 cargo：${err.message}`);
  process.exit(1);
});

child.on("close", (code) => {
  clearTimeout(timer);
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  const lines = (stdout + "\n" + stderr).split(/\r?\n/);

  const errors = [];
  const warnings = [];
  const seen = new Set();
  for (const line of lines) {
    const m = DIAG_RE.exec(line.trim());
    if (m) {
      const [, file, lineNo, col, level, msg] = m;
      if (!isOwnPath(file)) continue;
      const key = `${level}|${file}|${lineNo}|${msg}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = `${fmtPath(file)}:${lineNo}:${col}: ${msg}`;
      if (level === "error") errors.push(entry);
      else warnings.push(entry);
      continue;
    }
    const bare = BARE_ERROR_RE.exec(line.trim());
    if (bare && !/Build script|aborting due to/i.test(bare[1])) {
      // cargo-level failure (lock contention, manifest error, …)
      const key = `bare|${bare[1]}`;
      if (!seen.has(key)) {
        seen.add(key);
        errors.push(bare[1]);
      }
    }
  }

  if (timedOut) {
    console.error(`✗ Rust 增量检查超过 ${(timeoutMs / 1000).toFixed(0)}s，已中止（未确认是否有编译错误）。`);
    console.error("  常见原因：target 缓存冷/被另一路 cargo 抢占构建锁、改了 Cargo.toml/Cargo.lock 或 crate 根模块。");
    console.error("  处理：等构建结束或跑一次 `npm run test:rust` 预热；单次放行可用 AFM_RUST_CHECK_TIMEOUT=60000 或 git commit --no-verify。");
    process.exit(1);
  }

  if (errors.length > 0) {
    console.error(`✗ Rust 编译检查失败：${errors.length} 个错误，${warnings.length} 个告警（${elapsed}s）`);
    for (const e of errors.slice(0, 40)) console.error(`  error  ${e}`);
    if (errors.length > 40) console.error(`  … 另有 ${errors.length - 40} 个错误`);
    for (const w of warnings.slice(0, 10)) console.error(`  warn   ${w}`);
    process.exit(1);
  }

  // A cargo/rustc failure that did not carry a file location (e.g. "could not compile").
  if (code !== 0 && lines.some((l) => /^error/i.test(l.trim()))) {
    console.error(`✗ Rust 编译检查失败（cargo 退出码 ${code}，${elapsed}s）`);
    process.exit(1);
  }

  if (denyWarnings && warnings.length > 0) {
    console.error(`✗ Rust 编译检查：${warnings.length} 个告警（--deny-warnings，${elapsed}s）`);
    for (const w of warnings.slice(0, 40)) console.error(`  warn   ${w}`);
    process.exit(1);
  }

  if (warnings.length > 0) {
    console.log(`✓ cargo check 通过（${elapsed}s），但有 ${warnings.length} 个告警：`);
    for (const w of warnings.slice(0, 15)) console.log(`  warn   ${w}`);
    if (warnings.length > 15) console.log(`  … 另有 ${warnings.length - 15} 个告警`);
  } else {
    console.log(`✓ cargo check 通过（${elapsed}s，无告警）`);
  }
  process.exit(0);
});
