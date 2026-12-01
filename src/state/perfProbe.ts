// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opt-in operation spans (`[AFM_perf]`).
 * Enable with `localStorage.setItem("afm.perfProbe", "1")` then reload;
 * always no-ops when disabled so release builds stay quiet.
 */

export type PerfDetail = Record<string, string | number | boolean | null | undefined>;

function enabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("afm.perfProbe") === "1";
  } catch {
    return false;
  }
}

/** Format optional detail bag as `k=v` pairs for the console line. */
function formatDetail(detail?: PerfDetail): string {
  if (!detail) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(detail)) {
    if (value === undefined || value === null || value === "") continue;
    parts.push(`${key}=${String(value)}`);
  }
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/**
 * Perf-baseline mode (`--afm-perf-baseline`): additionally record span timings
 * in-memory (capped) so the runner can report them to the CLI. No console
 * noise; independent of the localStorage probe switch.
 */
const MAX_RECORDED_SPANS = 500;
const recordedSpans: Array<{ name: string; ms: number; detail?: string }> = [];
let spanRecording = false;

export function setSpanRecording(on: boolean): void {
  spanRecording = on;
}

export function getRecordedSpans(): ReadonlyArray<{
  name: string;
  ms: number;
  detail?: string;
}> {
  return recordedSpans;
}

function resolveDetail(
  detail: PerfDetail | (() => PerfDetail) | undefined,
): PerfDetail | undefined {
  if (typeof detail === "function") return detail();
  return detail;
}

// Dev capture ring buffer: mirrors `[AFM_perf]` console lines so a manual
// reproduction can be dumped in one call. Bounded, and only ever written when
// the switch is on, so release runs pay nothing.
const MAX_PERF_LINES = 3000;
const perfLines: string[] = [];
let perfDumpInstalled = false;

function installPerfDump(): void {
  if (perfDumpInstalled) return;
  perfDumpInstalled = true;
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__afmPerfDump = (): string => {
      const text = perfLines.join("\n");
      try {
        void navigator.clipboard?.writeText(text);
      } catch {
        // Clipboard may be unavailable in the webview; the console copy still works.
      }
      console.info(
        `[AFM_perf] dump ${perfLines.length} lines (copied to clipboard):\n` + text,
      );
      return text;
    };
    g.__afmPerfClear = (): void => {
      perfLines.length = 0;
      console.info("[AFM_perf] cleared");
    };
  } catch {
    // Non-browser host: skip the global, lines still accumulate for dump via import.
  }
}

function recordPerfLine(line: string): void {
  perfLines.push(line);
  if (perfLines.length > MAX_PERF_LINES) perfLines.shift();
  installPerfDump();
}

/** Return the captured `[AFM_perf]` lines (also installed as `__afmPerfDump()`). */
export function getPerfLines(): ReadonlyArray<string> {
  return perfLines;
}

/** Instant mark (no duration). */
export function perfMark(name: string, detail?: PerfDetail): void {
  if (!enabled()) return;
  const line = `[AFM_perf] ${name}${formatDetail(detail)}`;
  console.info(line);
  recordPerfLine(line);
}

/**
 * Whether the `[AFM_perf]` switch is on. Callers use this to avoid building
 * expensive detail objects (e.g. path lists) when disabled.
 */
export function perfEnabled(): boolean {
  return enabled();
}

/**
 * Time an async or sync operation and log `[AFM_perf] <name> <ms>ms …`.
 * When disabled, runs `fn` with no timing overhead beyond one flag check.
 * `detail` may be a thunk evaluated after `fn` so callers can include `n=…`.
 */
export async function perfSpan<T>(
  name: string,
  fn: () => Promise<T> | T,
  detail?: PerfDetail | (() => PerfDetail),
): Promise<T> {
  if (!enabled() && !spanRecording) {
    return await fn();
  }
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    const ms = (performance.now() - t0).toFixed(1);
    if (spanRecording && recordedSpans.length < MAX_RECORDED_SPANS) {
      recordedSpans.push({
        name,
        ms: Math.round(Number(ms) * 10) / 10,
        detail: formatDetail(resolveDetail(detail)) || undefined,
      });
    }
    if (enabled()) {
      const line = `[AFM_perf] ${name} ${ms}ms${formatDetail(resolveDetail(detail))}`;
      console.info(line);
      recordPerfLine(line);
    }
  }
}
