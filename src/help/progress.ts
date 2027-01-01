// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Local onboarding progress (ADR 0021, decision R2-2) + one-time operation
 * teaching tips progress.
 *
 * Only one localStorage key is used. Replaying a tour never writes progress;
 * resetting progress removes exactly that one key and nothing else.
 */

const STORAGE_KEY = "afm.help.progress.v1";

/** State of the one-time operation teaching tips (2027-01 teaching tips v2). */
export type TipProgress = {
  /** Tip ids that were already shown once (lifetime cap = 1). */
  shown: string[];
  /** Capabilities the user already performed naturally — permanent opt-out. */
  learned: string[];
  /** Capabilities whose inline menu gesture label the user has already seen. */
  pullExposed: string[];
  /** Standard-action counters (e.g. how many tabs were closed via ×). */
  counts: Record<string, number>;
};

export type HelpProgress = {
  seen: string[];
  done: string[];
  tips: TipProgress;
};

function emptyTips(): TipProgress {
  return { shown: [], learned: [], pullExposed: [], counts: {} };
}

function emptyProgress(): HelpProgress {
  return { seen: [], done: [], tips: emptyTips() };
}

let cached: HelpProgress | null = null;
let storageUnavailable = false;

function clone(progress: HelpProgress): HelpProgress {
  return {
    seen: [...progress.seen],
    done: [...progress.done],
    tips: {
      shown: [...progress.tips.shown],
      learned: [...progress.tips.learned],
      pullExposed: [...progress.tips.pullExposed],
      counts: { ...progress.tips.counts },
    },
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readCounts(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
      out[key] = Math.floor(raw);
    }
  }
  return out;
}

/** Read the progress document; corrupt or unavailable storage means "empty". */
function read(): HelpProgress {
  if (cached) return cached;
  if (storageUnavailable) return clone(emptyProgress());
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cached = emptyProgress();
      return cached;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cached = emptyProgress();
      return cached;
    }
    const record = parsed as Record<string, unknown>;
    const rawTips = record["tips"];
    const tipsRecord =
      rawTips && typeof rawTips === "object" && !Array.isArray(rawTips)
        ? (rawTips as Record<string, unknown>)
        : {};
    // v1 documents have no `tips` field: they migrate to an empty tips state
    // in memory and are only rewritten when something new is recorded.
    cached = {
      seen: stringArray(record["seen"]),
      done: stringArray(record["done"]),
      tips: {
        shown: stringArray(tipsRecord["shown"]),
        learned: stringArray(tipsRecord["learned"]),
        pullExposed: stringArray(tipsRecord["pullExposed"]),
        counts: readCounts(tipsRecord["counts"]),
      },
    };
    return cached;
  } catch {
    storageUnavailable = true;
    return clone(emptyProgress());
  }
}

/** Persist the whole document; one key, no other settings touched. */
function write(progress: HelpProgress): void {
  cached = clone(progress);
  if (storageUnavailable) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    storageUnavailable = true;
  }
}

/** Mark a hint/tour as shown once. */
export function markSeen(id: string): void {
  if (!id) return;
  const current = read();
  if (current.seen.includes(id)) return;
  write({ ...current, seen: [...current.seen, id] });
}

/** Mark a tour as completed (skip counts as completion, so it will not auto-replay). */
export function markDone(id: string): void {
  if (!id) return;
  const current = read();
  if (current.done.includes(id)) return;
  write({ ...current, done: [...current.done, id] });
}

/** Whether a hint/tour was already shown. */
export function isSeen(id: string): boolean {
  return read().seen.includes(id);
}

/** Whether a tour was completed or dismissed. */
export function isDone(id: string): boolean {
  return read().done.includes(id);
}

/* --------------------------- teaching tips ------------------------------ */

/** Record that a one-time tip bubble was actually shown (lifetime cap 1). */
export function markTipShown(tipId: string): void {
  if (!tipId) return;
  const current = read();
  if (current.tips.shown.includes(tipId)) return;
  write({
    ...current,
    tips: { ...current.tips, shown: [...current.tips.shown, tipId] },
  });
}

export function isTipShown(tipId: string): boolean {
  return read().tips.shown.includes(tipId);
}

/** Record that the user performed an advanced capability naturally. */
export function markLearned(capability: string): void {
  if (!capability) return;
  const current = read();
  if (current.tips.learned.includes(capability)) return;
  write({
    ...current,
    tips: { ...current.tips, learned: [...current.tips.learned, capability] },
  });
}

export function isLearned(capability: string): boolean {
  return read().tips.learned.includes(capability);
}

/** Record that the user has seen an inline gesture label in a menu. */
export function markPullExposed(capability: string): void {
  if (!capability) return;
  const current = read();
  if (current.tips.pullExposed.includes(capability)) return;
  write({
    ...current,
    tips: {
      ...current.tips,
      pullExposed: [...current.tips.pullExposed, capability],
    },
  });
}

export function isPullExposed(capability: string): boolean {
  return read().tips.pullExposed.includes(capability);
}

/** Read a standard-action counter. */
export function getCount(key: string): number {
  return read().tips.counts[key] ?? 0;
}

/** Increment a standard-action counter and return the new value. */
export function bumpCount(key: string): number {
  if (!key) return 0;
  const current = read();
  const next = (current.tips.counts[key] ?? 0) + 1;
  write({
    ...current,
    tips: { ...current.tips, counts: { ...current.tips.counts, [key]: next } },
  });
  return next;
}

/** True until any guidance progress has been recorded. */
export function hasAnyProgress(): boolean {
  const current = read();
  return (
    current.seen.length > 0 ||
    current.done.length > 0 ||
    current.tips.shown.length > 0 ||
    current.tips.learned.length > 0 ||
    current.tips.pullExposed.length > 0 ||
    Object.keys(current.tips.counts).length > 0
  );
}

/**
 * Clear onboarding progress only. Deliberately never calls clear() and never
 * touches any other localStorage key, setting, file or user data.
 */
export function resetAllProgress(): void {
  cached = emptyProgress();
  if (storageUnavailable) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    storageUnavailable = true;
  }
}
