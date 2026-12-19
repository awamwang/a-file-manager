// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Aggregated gate runner (replaces the 206-step serial `npm run test:* && ...` chain).
 *
 * Why: the serial chain mixed ~190 pure-static gates with 13 gates that spawn `cargo test`.
 * Every cargo gate ran one after another against the shared `src-tauri/target` directory,
 * so the suite paid cargo startup/compile cost ~13 times and could stall for tens of
 * minutes on the cargo build lock (`target/debug/.cargo-build-lock`, seen twice in Dec
 * 2026). The static gates themselves only take ~0.3–1.7 s each.
 *
 * How it works:
 *   - Discovery: every `test:*` key in package.json except RELEASE_ONLY_TEST_KEYS (and
 *     any script that would re-enter this runner) runs. Adding a gate only needs the
 *     `test:<name>` key — no chain edit.
 *   - Classification: a gate is "heavy" when its command mentions cargo directly
 *     (`test:rust`) or its `node scripts/check-*.mjs` body spawns `cargo`. Heavy gates run
 *     one at a time (queue of 1) in parallel with the static pool, so cargo never fights
 *     itself for the build lock. `test:rust` runs first in the heavy queue to warm the
 *     test profile for the filtered cargo gates that follow.
 *   - Static gates run in a bounded pool (default: min(8, max(4, cpus - 1)) workers).
 *   - Failures do not abort the run: every gate runs, failed gates print their captured
 *     output, and the exit code is 1 if anything failed, timed out, or could not spawn.
 *   - Every gate has a wall-clock timeout so a hung cargo/node child becomes a named
 *     failure instead of an indefinite stall.
 *
 * Usage:
 *   node scripts/run-gates.mjs                 # full suite (what `npm test` runs)
 *   node scripts/run-gates.mjs --filter undo   # only gates whose key matches "undo"
 *   node scripts/run-gates.mjs --concurrency 4 # static pool size
 *   node scripts/run-gates.mjs --timeout 600000
 *   node scripts/run-gates.mjs --list          # show classification without running
 *   node scripts/run-gates.mjs --verbose       # also print output of passing gates
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GATE_RUNNER, RELEASE_ONLY_TEST_KEYS } from "./gate-wiring.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const cp = process.argv.slice(2);
const help = cp.includes("--help") || cp.includes("-h");
if (help) {
  console.log(
    [
      "Usage: node scripts/run-gates.mjs [options]",
      "  --filter <substr>     run only test:* keys containing <substr>",
      "  --concurrency <n>     static gate pool size (default: min(8, max(4, cpus - 1)))",
      "  --timeout <ms>        per-gate timeout in ms (default: 120000 static / 1800000 heavy)",
      "  --list                print gate classification and exit",
      "  --verbose             print output of passing gates too",
      "  --help                show this help",
    ].join("\n"),
  );
  process.exit(0);
}

function flagValue(name, envDefault) {
  const eq = cp.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = cp.indexOf(name);
  if (i >= 0 && cp[i + 1]) return cp[i + 1];
  return envDefault;
}
const verbose = cp.includes("--verbose");
const listOnly = cp.includes("--list");
const filter = flagValue("--filter", "");
const defaultConcurrency = Math.max(4, Math.min(8, (cpus().length || 4) - 1));
const concurrency = Math.max(1, Number.parseInt(flagValue("--concurrency", String(defaultConcurrency)), 10) || defaultConcurrency);
const timeoutOverride = Number.parseInt(flagValue("--timeout", ""), 10);
const LIGHT_TIMEOUT_MS = Number.isFinite(timeoutOverride) && timeoutOverride > 0 ? timeoutOverride : 120_000;
const HEAVY_TIMEOUT_MS = Number.isFinite(timeoutOverride) && timeoutOverride > 0 ? timeoutOverride : 1_800_000;
const MAX_FAILURE_OUTPUT = 40_000;

// ── discovery + classification ────────────────────────────────────────────────
const CARGO_SPAWN = /spawnSync?\(\s*["']cargo["']|execFileSync?\(\s*["']cargo["']/;

function specFor(key) {
  const command = String(pkg.scripts[key] ?? "").trim();
  const nodeScript = command.match(/^node\s+(scripts\/[A-Za-z0-9._-]+\.mjs)$/);
  if (nodeScript) {
    // Run the script directly with this Node binary: no npm/shell layer, so timeouts can
    // kill the actual process, and it works without `npm run` quoting differences.
    return { cmd: process.execPath, args: [join(root, nodeScript[1])], script: nodeScript[1] };
  }
  const parts = command.split(/\s+/);
  if (parts[0] === "npm" && parts[1] === "run") {
    return {
      cmd: process.platform === "win32" ? "npm.cmd" : "npm",
      args: ["run", key],
      script: null,
    };
  }
  return { cmd: parts[0], args: parts.slice(1), script: null };
}

function isHeavy(key, spec) {
  if (/\bcargo\b/.test(String(pkg.scripts[key] ?? ""))) return true;
  if (!spec.script) return false;
  try {
    return CARGO_SPAWN.test(readFileSync(join(root, spec.script), "utf8"));
  } catch {
    return false;
  }
}

const allKeys = Object.keys(pkg.scripts).filter(
  (k) =>
    k.startsWith("test:") &&
    !RELEASE_ONLY_TEST_KEYS.includes(k) &&
    String(pkg.scripts[k]).trim() !== GATE_RUNNER &&
    !String(pkg.scripts[k]).includes("run-gates.mjs"),
);
const selected = allKeys.filter((k) => !filter || k.includes(filter));
const gates = selected.map((key) => {
  const spec = specFor(key);
  return { key, spec, heavy: isHeavy(key, spec) };
});
// test:rust warms the cargo test profile; run it first in the heavy queue.
gates.sort((a, b) => Number(b.key === "test:rust") - Number(a.key === "test:rust"));
const light = gates.filter((g) => !g.heavy);
const heavy = gates.filter((g) => g.heavy);

if (listOnly) {
  console.log(`light (${light.length}) — concurrency ${concurrency}:`);
  for (const g of light) console.log(`  ${g.key} -> ${pkg.scripts[g.key]}`);
  console.log(`heavy (${heavy.length}) — serial:`);
  for (const g of heavy) console.log(`  ${g.key} -> ${pkg.scripts[g.key]}`);
  process.exit(0);
}
if (gates.length === 0) {
  console.error(`run-gates: no test:* gates matched filter "${filter}"`);
  process.exit(1);
}

// ── execution ─────────────────────────────────────────────────────────────────
const startedAt = Date.now();
const results = [];
let completed = 0;
const total = gates.length;

function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      /* fall through to child.kill */
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

function runGate(gate) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const timeoutMs = gate.heavy ? HEAVY_TIMEOUT_MS : LIGHT_TIMEOUT_MS;
    let settled = false;
    let output = "";
    let timedOut = false;
    let spawnError = null;

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        gate,
        ok: !timedOut && !spawnError && code === 0,
        code,
        signal,
        timedOut,
        spawnError,
        output,
        ms: Date.now() - t0,
      });
    };

    let child;
    let timer = null;
    try {
      child = spawn(gate.spec.cmd, gate.spec.args, {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
      });
    } catch (err) {
      spawnError = err;
      finish(null, null);
      return;
    }
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      output += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      output += d.toString("utf8");
    });
    child.on("error", (err) => {
      spawnError = err;
      finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

function report(result) {
  completed += 1;
  results.push(result);
  const secs = (result.ms / 1000).toFixed(1);
  const tag = result.ok
    ? "ok  "
    : result.timedOut
      ? "TIME"
      : result.spawnError
        ? "SPWN"
        : `FAIL(${result.code ?? result.signal ?? "?"})`;
  process.stdout.write(
    `${tag.padEnd(10)} [${String(completed).padStart(3)}/${total}] ${result.gate.key} (${secs}s)\n`,
  );
  if (verbose && result.ok && result.output.trim()) {
    process.stdout.write(
      result.output
        .trimEnd()
        .split("\n")
        .map((l) => `    | ${l}`)
        .join("\n") + "\n",
    );
  }
}

async function runStaticPool() {
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= light.length) return;
      report(await runGate(light[i]));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, light.length) }, () => worker()));
}

async function runHeavyQueue() {
  for (const gate of heavy) {
    report(await runGate(gate));
  }
}

process.stdout.write(
  `run-gates: ${light.length} static (concurrency ${concurrency}) + ${heavy.length} cargo-serial gates = ${total} gates\n`,
);
await Promise.all([runStaticPool(), runHeavyQueue()]);

// ── summary ───────────────────────────────────────────────────────────────────
const wallMs = Date.now() - startedAt;
const failed = results.filter((r) => !r.ok);
const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 5);

for (const r of failed) {
  const reason = r.timedOut
    ? `TIMED OUT after ${(r.ms / 1000).toFixed(0)}s`
    : r.spawnError
      ? `SPAWN ERROR: ${r.spawnError.message}`
      : `exit code ${r.code ?? r.signal}`;
  let out = r.output;
  if (out.length > MAX_FAILURE_OUTPUT) {
    out = `... (${out.length - MAX_FAILURE_OUTPUT} chars truncated) ...\n` + out.slice(-MAX_FAILURE_OUTPUT);
  }
  console.log(`\n===== FAILED GATE: ${r.gate.key} — ${reason} =====`);
  if (out.trim()) console.log(out.trimEnd());
}

console.log(
  `\nrun-gates summary: ${results.length - failed.length} passed, ${failed.length} failed` +
    ` in ${(wallMs / 1000).toFixed(1)}s; slowest: ` +
    slowest.map((r) => `${r.gate.key} ${(r.ms / 1000).toFixed(1)}s`).join(", "),
);
if (failed.length > 0) {
  console.log(`failed gates: ${failed.map((r) => r.gate.key).join(", ")}`);
  process.exit(1);
}
