// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure core for OS-level global shortcuts (only the search panel).
 *
 * Design: docs/superpowers/specs/2026-12-18-global-shortcut-registration-design.md
 * No Vue / Tauri imports so `scripts/global-shortcut-checks.ts` can exercise it
 * in Node.
 */

import { chordKey, formatChordLabel } from "./chord.ts";
import {
  FIXED_CHORD_KEYS,
  SHORTCUT_ACTIONS,
  effectiveChordsForId,
  findShortcutAction,
} from "./registry.ts";
import type {
  ShortcutActionBinding,
  ShortcutActionRow,
  ShortcutChord,
  ShortcutOverrides,
} from "./types.ts";

export const GLOBAL_SEARCH_ACTION_ID = "discovery.globalSearch";
export const GLOBAL_BINDING_ID = "g:discovery.globalSearch";
export const GLOBAL_MAX_BINDINGS = 1;
export const GLOBAL_VERIFICATION_TIMEOUT_MS = 15000;
export const GLOBAL_KEY_MAX_LEN = 24;
const CODE_PATTERN = /^[A-Z][A-Za-z0-9]{0,24}$/;

export type GlobalShortcutBinding = {
  id: string;
  actionId: string;
  chord: ShortcutChord;
  code?: string;
  enabled: boolean;
};

export type GlobalShortcutsDocument = {
  version: number;
  bindings: GlobalShortcutBinding[];
};

export type GlobalShortcutStatus =
  | { state: "active" }
  | { state: "verifying" }
  | { state: "conflict" }
  | { state: "invalid"; detail: string }
  | { state: "unsupported"; detail: string }
  | { state: "error"; detail: string };

export type GlobalShortcutCapabilities = {
  supported: boolean;
  reason?: string;
  requiresPressTest?: boolean;
};

export type GlobalShortcutSnapshot = {
  document: GlobalShortcutsDocument;
  statuses: Record<string, GlobalShortcutStatus>;
  capabilities: GlobalShortcutCapabilities;
};

export type GlobalShortcutVerification = {
  bindingId: string;
  chord: ShortcutChord;
  timeoutMs: number;
};

export type GlobalShortcutRejected = {
  bindingId: string;
  state: GlobalShortcutStatus;
};

export type GlobalShortcutApplyResult =
  | { outcome: "applied"; snapshot: GlobalShortcutSnapshot }
  | { outcome: "rejected"; snapshot: GlobalShortcutSnapshot; rejected: GlobalShortcutRejected }
  | {
      outcome: "verificationRequired";
      snapshot: GlobalShortcutSnapshot;
      verification: GlobalShortcutVerification;
    };

export type GlobalShortcutVerificationEvent = {
  bindingId: string;
  result: "verified" | "timeout" | "cancelled";
  snapshot: GlobalShortcutSnapshot;
};

export type GlobalShortcutTriggeredEvent = {
  bindingId: string;
  actionId: string;
  activated: boolean;
};

export type SystemReservedResult = {
  chords: ShortcutChord[];
  source: "symbolic" | "static";
};

export const NEUTRAL_GLOBAL_CAPABILITIES: GlobalShortcutCapabilities = {
  supported: false,
  reason: "unknown",
};

export function emptyGlobalDocument(): GlobalShortcutsDocument {
  return { version: 1, bindings: [] };
}

function isChord(value: unknown): value is ShortcutChord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (typeof raw.key !== "string" || raw.key.length === 0 || raw.key.length > GLOBAL_KEY_MAX_LEN) {
    return false;
  }
  for (const modifier of ["ctrl", "shift", "alt", "meta"] as const) {
    if (raw[modifier] !== undefined && typeof raw[modifier] !== "boolean") return false;
  }
  return true;
}

function normalizeChord(chord: ShortcutChord): ShortcutChord {
  return {
    ...(chord.ctrl ? { ctrl: true } : {}),
    ...(chord.shift ? { shift: true } : {}),
    ...(chord.alt ? { alt: true } : {}),
    ...(chord.meta ? { meta: true } : {}),
    key: chord.key.trim().toLowerCase(),
  };
}

/** Sanitize persisted/wire JSON: only the search panel, normalized, max 1. */
export function normalizeGlobalDocument(raw: unknown): GlobalShortcutsDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyGlobalDocument();
  const source = raw as Record<string, unknown>;
  const list = Array.isArray(source.bindings) ? source.bindings : [];
  const bindings: GlobalShortcutBinding[] = [];
  for (const candidate of list) {
    if (bindings.length >= GLOBAL_MAX_BINDINGS) break;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const entry = candidate as Record<string, unknown>;
    if (entry.actionId !== GLOBAL_SEARCH_ACTION_ID) continue;
    if (!isChord(entry.chord)) continue;
    const chord = normalizeChord(entry.chord);
    if (!chord.key) continue;
    const code =
      typeof entry.code === "string" && CODE_PATTERN.test(entry.code.trim())
        ? entry.code.trim()
        : undefined;
    bindings.push({
      id: GLOBAL_BINDING_ID,
      actionId: GLOBAL_SEARCH_ACTION_ID,
      chord,
      ...(code ? { code } : {}),
      enabled: entry.enabled !== false,
    });
  }
  return { version: 1, bindings };
}

export function globalChordKey(chord: ShortcutChord): string {
  return chordKey(chord);
}

export function buildGlobalDocument(chord: ShortcutChord, code?: string, enabled = true): GlobalShortcutsDocument {
  return normalizeGlobalDocument({
    version: 1,
    bindings: [
      {
        id: GLOBAL_BINDING_ID,
        actionId: GLOBAL_SEARCH_ACTION_ID,
        chord,
        ...(code ? { code } : {}),
        enabled,
      },
    ],
  });
}

/** Only the search panel supports being set as an OS global shortcut. */
export function isGlobalCapableAction(actionId: string): boolean {
  if (actionId !== GLOBAL_SEARCH_ACTION_ID) return false;
  return findShortcutAction(actionId)?.globalCapable === true;
}

/** Actions that declare `globalCapable` — static gate asserts exactly one. */
export function listGlobalCapableActions(): string[] {
  return SHORTCUT_ACTIONS.filter((action) => action.globalCapable).map((action) => action.id);
}

const SUPPORTED_KEYS = new Set<string>([
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
  ..."0123456789".split(""),
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10",
  "f11", "f12", "f13", "f14", "f15", "f16", "f17", "f18", "f19", "f20",
  ",", ".", "/", ";", "'", "[", "]", "\\", "-", "=", "`",
  "space", "tab", "enter", "backspace", "delete", "escape", "insert",
  "home", "end", "pageup", "pagedown",
  "arrowup", "arrowdown", "arrowleft", "arrowright",
]);

export function isSupportedGlobalKey(chord: ShortcutChord, code?: string): boolean {
  if (!SUPPORTED_KEYS.has(chord.key)) return false;
  if (code !== undefined && !CODE_PATTERN.test(code)) return false;
  return true;
}

/* -------------------------------------------------------------------------- *
 * Static reserved combinations (canonical Windows-first chords; on macOS
 * `ctrl` means ⌘ and `meta` means the literal Control key)
 * -------------------------------------------------------------------------- */

function c(partial: Partial<ShortcutChord> & { key: string }): ShortcutChord {
  return { ...partial };
}

export const MACOS_STATIC_RESERVED_CHORDS: readonly ShortcutChord[] = [
  c({ ctrl: true, key: "space" }), // ⌘Space Spotlight
  c({ ctrl: true, alt: true, key: "space" }), // ⌥⌘Space Finder search
  c({ ctrl: true, key: "tab" }), // ⌘Tab app switcher
  c({ ctrl: true, shift: true, key: "tab" }), // ⌘⇧Tab
  c({ ctrl: true, key: "q" }),
  c({ ctrl: true, key: "h" }),
  c({ ctrl: true, key: "m" }),
  c({ ctrl: true, alt: true, key: "escape" }), // ⌥⌘Esc Force Quit
  c({ ctrl: true, shift: true, key: "3" }),
  c({ ctrl: true, shift: true, key: "4" }),
  c({ ctrl: true, shift: true, key: "5" }),
  c({ ctrl: true, key: "`" }), // ⌘` cycle windows
  c({ meta: true, key: "space" }), // ⌃Space input source
  c({ meta: true, key: "arrowup" }), // ⌃↑ Mission Control
  c({ meta: true, key: "arrowdown" }), // ⌃↓ App windows
  c({ meta: true, key: "arrowleft" }), // ⌃← Desktop
  c({ meta: true, key: "arrowright" }), // ⌃→ Desktop
];

export const WINDOWS_STATIC_RESERVED_CHORDS: readonly ShortcutChord[] = [
  c({ alt: true, key: "tab" }),
  c({ alt: true, key: "escape" }),
  c({ ctrl: true, key: "escape" }),
  c({ ctrl: true, shift: true, key: "escape" }),
  c({ ctrl: true, alt: true, key: "delete" }),
  c({ alt: true, key: "space" }), // system menu for the active window
];

/** Canonical chord keys reserved by the OS, merging static + dynamic lists. */
export function reservedChordKeys(
  isMac: boolean,
  dynamicReserved: readonly ShortcutChord[] = [],
): Set<string> {
  const keys = new Set<string>();
  const base = isMac ? MACOS_STATIC_RESERVED_CHORDS : WINDOWS_STATIC_RESERVED_CHORDS;
  for (const chord of base) keys.add(chordKey(chord));
  for (const chord of dynamicReserved) keys.add(chordKey(chord));
  return keys;
}

/* -------------------------------------------------------------------------- *
 * Static validation (recording / before commit)
 * -------------------------------------------------------------------------- */

export type GlobalChordValidationReason =
  | "notCapable"
  | "unsupportedPlatform"
  | "modifierRequired"
  | "reserved"
  | "globalKeyUnsupported"
  | "systemReserved"
  | "conflict";

export type GlobalChordValidationResult = {
  ok: boolean;
  reason?: GlobalChordValidationReason;
  ownerId?: string;
  warning?: "altGr";
};

export type GlobalChordValidationInput = {
  actionId: string;
  chord: ShortcutChord;
  code?: string;
  overrides?: Readonly<ShortcutOverrides>;
  reserved: ReadonlySet<string>;
  platformSupported?: boolean;
  isMac?: boolean;
  /** Search's own global chord already registered — same chord is an idempotent replace. */
  previousGlobalChord?: ShortcutChord;
};

export function validateGlobalChord(input: GlobalChordValidationInput): GlobalChordValidationResult {
  const { actionId, chord, code } = input;
  if (!isGlobalCapableAction(actionId)) return { ok: false, reason: "notCapable" };
  if (input.platformSupported === false) return { ok: false, reason: "unsupportedPlatform" };
  const hasPrimary = Boolean(chord.ctrl || chord.alt || chord.meta);
  if (!hasPrimary) return { ok: false, reason: "modifierRequired" };
  const key = chordKey(chord);
  const bareReserved = ["escape", "enter", "tab", "backspace"];
  if (FIXED_CHORD_KEYS.has(key) || (!chord.ctrl && !chord.alt && !chord.meta && !chord.shift && bareReserved.includes(chord.key))) {
    return { ok: false, reason: "reserved" };
  }
  if (!isSupportedGlobalKey(chord, code)) return { ok: false, reason: "globalKeyUnsupported" };
  if (input.reserved.has(key)) return { ok: false, reason: "systemReserved" };
  // Windows key combinations are always reserved by the shell.
  if (input.isMac === false && chord.meta) return { ok: false, reason: "systemReserved" };

  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    const chords = effectiveChordsForId(action.id, input.overrides);
    if (chords.some((existing) => chordKey(existing) === key)) {
      return { ok: false, reason: "conflict", ownerId: action.id };
    }
  }

  if (
    input.isMac === false &&
    chord.ctrl &&
    chord.alt &&
    !chord.meta &&
    /^([a-z]|[0-9])$/.test(chord.key)
  ) {
    return { ok: true, warning: "altGr" };
  }
  return { ok: true };
}

/* -------------------------------------------------------------------------- *
 * Display merge: attach global badge / extra binding to action rows
 * -------------------------------------------------------------------------- */

export type GlobalAwareBinding = ShortcutActionBinding & {
  isGlobal?: boolean;
  globalStatus?: GlobalShortcutStatus;
};

export type GlobalAwareActionRow = Omit<ShortcutActionRow, "bindings"> & {
  bindings: GlobalAwareBinding[];
};

export function withGlobalBindingBadges(
  rows: readonly ShortcutActionRow[],
  document: GlobalShortcutsDocument,
  statuses: Readonly<Record<string, GlobalShortcutStatus>>,
): GlobalAwareActionRow[] {
  return rows.map((row) => {
    const bindings: GlobalAwareBinding[] = row.bindings.map((binding) => {
      const match = document.bindings.find(
        (entry) =>
          entry.actionId === row.id && chordKey(entry.chord) === chordKey(binding.chord),
      );
      if (!match) return { ...binding };
      return {
        ...binding,
        isGlobal: true,
        globalStatus: statuses[match.id],
      };
    });
    if (row.id === GLOBAL_SEARCH_ACTION_ID) {
      for (const entry of document.bindings) {
        if (entry.actionId !== row.id) continue;
        if (bindings.some((binding) => chordKey(binding.chord) === chordKey(entry.chord))) continue;
        bindings.push({
          chord: entry.chord,
          label: formatChordLabel(entry.chord),
          isGlobal: true,
          globalStatus: statuses[entry.id],
        });
      }
    }
    return { ...row, bindings };
  });
}

/** Canonical chord keys whose active global binding owns DOM dispatch. */
export function activeGlobalChordKeys(
  document: GlobalShortcutsDocument,
  statuses: Readonly<Record<string, GlobalShortcutStatus>>,
): Set<string> {
  const keys = new Set<string>();
  for (const entry of document.bindings) {
    if (!entry.enabled) continue;
    if (statuses[entry.id]?.state === "active") {
      keys.add(chordKey(entry.chord));
    }
  }
  return keys;
}

/* -------------------------------------------------------------------------- *
 * UI state reducer (transactional submit / verification events)
 * -------------------------------------------------------------------------- */

export type GlobalShortcutUiState = {
  savedDocument: GlobalShortcutsDocument;
  statuses: Record<string, GlobalShortcutStatus>;
  capabilities: GlobalShortcutCapabilities;
  verification: GlobalShortcutVerification | null;
};

export function createEmptyGlobalUiState(): GlobalShortcutUiState {
  return {
    savedDocument: emptyGlobalDocument(),
    statuses: {},
    capabilities: NEUTRAL_GLOBAL_CAPABILITIES,
    verification: null,
  };
}

export function reduceSnapshot(
  state: GlobalShortcutUiState,
  snapshot: GlobalShortcutSnapshot,
): GlobalShortcutUiState {
  const status = snapshot.statuses[GLOBAL_BINDING_ID];
  const verifying = status?.state === "verifying";
  return {
    savedDocument: nextSavedDocument(state, snapshot),
    statuses: { ...snapshot.statuses },
    capabilities: snapshot.capabilities ?? state.capabilities,
    verification: verifying
      ? state.verification
      : state.verification && state.verification.bindingId !== GLOBAL_BINDING_ID
        ? state.verification
        : null,
  };
}

function nextSavedDocument(
  state: GlobalShortcutUiState,
  snapshot: GlobalShortcutSnapshot,
): GlobalShortcutsDocument {
  // During verificationRequired the backend snapshot still carries the
  // previously persisted document; never treat the candidate as saved.
  if (snapshot.statuses[GLOBAL_BINDING_ID]?.state === "verifying") {
    return state.savedDocument;
  }
  return normalizeGlobalDocument(snapshot.document);
}

export function reduceApplyResult(
  state: GlobalShortcutUiState,
  result: GlobalShortcutApplyResult,
): { state: GlobalShortcutUiState; outcome: GlobalShortcutApplyResult["outcome"] } {
  switch (result.outcome) {
    case "applied":
      return {
        outcome: "applied",
        state: {
          savedDocument: normalizeGlobalDocument(result.snapshot.document),
          statuses: { ...result.snapshot.statuses },
          capabilities: result.snapshot.capabilities ?? state.capabilities,
          verification: null,
        },
      };
    case "rejected":
      return {
        outcome: "rejected",
        state: {
          savedDocument: state.savedDocument,
          statuses: { ...result.snapshot.statuses },
          capabilities: result.snapshot.capabilities ?? state.capabilities,
          verification: null,
        },
      };
    case "verificationRequired":
      return {
        outcome: "verificationRequired",
        state: {
          savedDocument: state.savedDocument,
          statuses: { ...result.snapshot.statuses },
          capabilities: result.snapshot.capabilities ?? state.capabilities,
          verification: result.verification,
        },
      };
  }
}

export function reduceVerificationEvent(
  state: GlobalShortcutUiState,
  event: GlobalShortcutVerificationEvent,
): { state: GlobalShortcutUiState; result: GlobalShortcutVerificationEvent["result"] } {
  return {
    result: event.result,
    state: {
      savedDocument: normalizeGlobalDocument(event.snapshot.document),
      statuses: { ...event.snapshot.statuses },
      capabilities: event.snapshot.capabilities ?? state.capabilities,
      verification: null,
    },
  };
}
