// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure checks for the global-shortcut core (no Vue / Tauri).
 * Design: docs/superpowers/specs/2026-12-18-global-shortcut-registration-design.md §10
 */
import assert from "node:assert/strict";
import {
  GLOBAL_BINDING_ID,
  GLOBAL_ACTION_ID,
  GLOBAL_VERIFICATION_TIMEOUT_MS,
  activeGlobalChordKeys,
  buildGlobalDocument,
  createEmptyGlobalUiState,
  emptyGlobalDocument,
  isGlobalCapableAction,
  isSupportedGlobalKey,
  listGlobalCapableActions,
  normalizeGlobalDocument,
  reduceApplyResult,
  reduceSnapshot,
  reduceVerificationEvent,
  reservedChordKeys,
  validateGlobalChord,
  withGlobalBindingBadges,
  type GlobalShortcutCapabilities,
  type GlobalShortcutSnapshot,
  type GlobalShortcutStatus,
} from "../src/shortcuts/globalCore.ts";
import { listShortcutActionsForDisplay } from "../src/shortcuts/registry.ts";

const chord = (partial: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean; key: string }) => partial;

// ---- capability surface: only the Command Panel toggle is global-capable, no default binding ----
assert.deepEqual(listGlobalCapableActions(), ["commandPanel.toggle"]);
assert.equal(isGlobalCapableAction("commandPanel.toggle"), true);
assert.equal(isGlobalCapableAction("discovery.globalSearch"), false);
assert.equal(isGlobalCapableAction("navigator.folderSearch"), false);
assert.deepEqual(emptyGlobalDocument(), { version: 1, bindings: [] });
assert.equal(emptyGlobalDocument().bindings.length, 0, "no default global binding is seeded");
assert.equal(GLOBAL_VERIFICATION_TIMEOUT_MS, 15000);

// ---- normalize / sanitize wire data ----
assert.deepEqual(normalizeGlobalDocument(null), emptyGlobalDocument());
assert.deepEqual(normalizeGlobalDocument({ bindings: "nope" }), emptyGlobalDocument());
{
  const doc = normalizeGlobalDocument({
    version: 99,
    bindings: [
      { id: "evil", actionId: "discovery.globalSearch", chord: { ctrl: true, key: "f" } },
      { id: "x", actionId: GLOBAL_ACTION_ID, chord: { ctrl: true, alt: false, key: " K " }, code: "KeyK", enabled: false },
      { id: "y", actionId: GLOBAL_ACTION_ID, chord: { alt: true, key: "j" } },
    ],
  });
  assert.equal(doc.version, 1);
  assert.equal(doc.bindings.length, 1, "max 1 binding; other actions dropped");
  assert.equal(doc.bindings[0].id, GLOBAL_BINDING_ID, "id forced to canonical");
  assert.deepEqual(doc.bindings[0].chord, { ctrl: true, key: "k" }, "lowercased key, false flags stripped");
  assert.equal(doc.bindings[0].code, "KeyK");
  assert.equal(doc.bindings[0].enabled, false);
}
{
  const badCode = normalizeGlobalDocument({
    bindings: [{ actionId: GLOBAL_ACTION_ID, chord: { ctrl: true, key: "k" }, code: "bad code!" }],
  });
  assert.equal(badCode.bindings[0].code, undefined, "invalid code stripped");
  assert.equal(badCode.bindings[0].enabled, true, "enabled defaults to true");
  assert.equal(
    normalizeGlobalDocument({ bindings: [{ actionId: GLOBAL_ACTION_ID, chord: { ctrl: true, key: "" } }] })
      .bindings.length,
    0,
    "empty key dropped",
  );
}
assert.deepEqual(buildGlobalDocument(chord({ ctrl: true, shift: true, key: "Space" }), "Space"), {
  version: 1,
  bindings: [
    {
      id: GLOBAL_BINDING_ID,
      actionId: GLOBAL_ACTION_ID,
      chord: { ctrl: true, shift: true, key: "space" },
      code: "Space",
      enabled: true,
    },
  ],
});

// ---- supported key table ----
assert.equal(isSupportedGlobalKey(chord({ ctrl: true, key: "k" }), "KeyK"), true);
assert.equal(isSupportedGlobalKey(chord({ ctrl: true, key: "space" })), true);
assert.equal(isSupportedGlobalKey(chord({ ctrl: true, key: "f13" })), true);
assert.equal(isSupportedGlobalKey(chord({ ctrl: true, key: "pause" })), false);
assert.equal(isSupportedGlobalKey(chord({ ctrl: true, key: "k" }), "invalid-code"), false);

// ---- validation matrix ----
const noReserved = new Set<string>();
assert.deepEqual(
  validateGlobalChord({ actionId: "discovery.globalSearch", chord: chord({ ctrl: true, key: "k" }), reserved: noReserved }),
  { ok: false, reason: "notCapable" },
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, key: "k" }),
    reserved: noReserved,
    platformSupported: false,
  }),
  { ok: false, reason: "unsupportedPlatform" },
);
assert.deepEqual(
  validateGlobalChord({ actionId: GLOBAL_ACTION_ID, chord: chord({ key: "k" }), reserved: noReserved }),
  { ok: false, reason: "modifierRequired" },
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ shift: true, key: "k" }),
    reserved: noReserved,
  }),
  { ok: false, reason: "modifierRequired" },
  "shift alone is not a global modifier",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, key: "1" }),
    reserved: noReserved,
  }),
  { ok: false, reason: "reserved" },
  "fixed in-app chords (jumpTab) are refused for global",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, key: "pause" }),
    reserved: noReserved,
  }),
  { ok: false, reason: "globalKeyUnsupported" },
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, key: "space" }),
    reserved: reservedChordKeys(true),
    isMac: true,
  }),
  { ok: false, reason: "systemReserved" },
  "⌘Space (Spotlight) is reserved on macOS",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ alt: true, key: "tab" }),
    reserved: reservedChordKeys(false),
    isMac: false,
  }),
  { ok: false, reason: "systemReserved" },
  "Alt+Tab is reserved on Windows",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ meta: true, key: "k" }),
    reserved: noReserved,
    isMac: false,
  }),
  { ok: false, reason: "systemReserved" },
  "Windows-key chords are always system reserved",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ meta: true, key: "k" }),
    reserved: noReserved,
    isMac: true,
  }),
  { ok: true },
  "literal Control+K on macOS is fine",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, shift: true, key: "f" }),
    reserved: noReserved,
    isMac: true,
  }),
  { ok: false, reason: "conflict", ownerId: "discovery.globalSearch" },
  "must not shadow another in-app action",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, shift: true, key: "p" }),
    reserved: noReserved,
    isMac: true,
  }),
  { ok: true },
  "command panel toggle's own chord is allowed (idempotent replace)",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, alt: true, key: "k" }),
    reserved: noReserved,
    isMac: false,
  }),
  { ok: true, warning: "altGr" },
  "Windows Ctrl+Alt+letter is allowed but warns AltGr",
);
assert.deepEqual(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, alt: true, key: "k" }),
    reserved: noReserved,
    isMac: true,
  }),
  { ok: true },
  "no AltGr warning on macOS",
);

// dynamic reserved (macOS CopySymbolicHotKeys) is merged
const dynReserved = reservedChordKeys(true, [chord({ ctrl: true, shift: true, key: "k" })]);
assert.equal(dynReserved.has("Ctrl+Shift+K"), true);
assert.equal(
  validateGlobalChord({
    actionId: GLOBAL_ACTION_ID,
    chord: chord({ ctrl: true, shift: true, key: "k" }),
    reserved: dynReserved,
    isMac: true,
  }).reason,
  "systemReserved",
);

// ---- display merge ----
const rows = listShortcutActionsForDisplay();
{
  const doc = buildGlobalDocument(chord({ ctrl: true, shift: true, key: "k" }), "KeyK");
  const statuses: Record<string, GlobalShortcutStatus> = { [GLOBAL_BINDING_ID]: { state: "active" } };
  const merged = withGlobalBindingBadges(rows, doc, statuses);
  const search = merged.find((row) => row.id === GLOBAL_ACTION_ID)!;
  const added = search.bindings.find((binding) => binding.isGlobal);
  assert.ok(added, "global-only chord appended to the search row");
  assert.equal(added?.label, "Ctrl+Shift+K");
  assert.deepEqual(added?.globalStatus, { state: "active" });
  const other = merged.find((row) => row.id === "discovery.globalSearch")!;
  assert.equal(other.bindings.some((binding) => binding.isGlobal), false);
}
{
  // same chord as an existing binding: marked in place, not duplicated
  const doc = buildGlobalDocument(chord({ ctrl: true, shift: true, key: "p" }), "KeyP");
  const statuses: Record<string, GlobalShortcutStatus> = {
    [GLOBAL_BINDING_ID]: { state: "conflict" },
  };
  const merged = withGlobalBindingBadges(rows, doc, statuses);
  const panel = merged.find((row) => row.id === GLOBAL_ACTION_ID)!;
  // commandPanel.toggle has two default chords (Ctrl+Shift+P and `); the global
  // chord marks the first in place instead of appending a duplicate.
  assert.equal(panel.bindings.length, 2);
  assert.equal(panel.bindings[0].isGlobal, true);
  assert.deepEqual(panel.bindings[0].globalStatus, { state: "conflict" });
}
{
  // empty doc adds nothing
  const merged = withGlobalBindingBadges(rows, emptyGlobalDocument(), {});
  const search = merged.find((row) => row.id === GLOBAL_ACTION_ID)!;
  assert.equal(search.bindings.some((binding) => binding.isGlobal), false);
}

// ---- DOM dispatch suppression ----
{
  const doc = buildGlobalDocument(chord({ ctrl: true, shift: true, key: "k" }));
  assert.equal(activeGlobalChordKeys(doc, { [GLOBAL_BINDING_ID]: { state: "active" } }).has("Ctrl+Shift+K"), true);
  assert.equal(activeGlobalChordKeys(doc, { [GLOBAL_BINDING_ID]: { state: "verifying" } }).size, 0);
  assert.equal(activeGlobalChordKeys(doc, { [GLOBAL_BINDING_ID]: { state: "conflict" } }).size, 0);
  assert.equal(activeGlobalChordKeys(doc, {}).size, 0);
  const disabled = buildGlobalDocument(chord({ ctrl: true, shift: true, key: "k" }), undefined, false);
  assert.equal(
    activeGlobalChordKeys(disabled, { [GLOBAL_BINDING_ID]: { state: "active" } }).size,
    0,
    "disabled binding does not suppress DOM dispatch",
  );
}

// ---- reducers: transactional apply / verification ----
const caps: GlobalShortcutCapabilities = { supported: true, requiresPressTest: true };
const baseState = {
  ...createEmptyGlobalUiState(),
  capabilities: caps,
};
const chordA = chord({ ctrl: true, shift: true, key: "k" });
const chordB = chord({ ctrl: true, shift: true, key: "j" });
const docA = buildGlobalDocument(chordA, "KeyK");
const docB = buildGlobalDocument(chordB, "KeyJ");
const snap = (
  document: ReturnType<typeof buildGlobalDocument>,
  statuses: Record<string, GlobalShortcutStatus>,
): GlobalShortcutSnapshot => ({ document, statuses, capabilities: caps });

// applied: saves the new document
{
  const stateA = { ...baseState, savedDocument: docA, statuses: { [GLOBAL_BINDING_ID]: { state: "active" as const } } };
  const res = reduceApplyResult(stateA, { outcome: "applied", snapshot: snap(docB, { [GLOBAL_BINDING_ID]: { state: "active" } }) });
  assert.equal(res.outcome, "applied");
  assert.deepEqual(res.state.savedDocument, docB);
  assert.deepEqual(res.state.statuses[GLOBAL_BINDING_ID], { state: "active" });
  assert.equal(res.state.verification, null);
}
// rejected: keeps previously saved doc; shows candidate's conflict status
{
  const stateA = { ...baseState, savedDocument: docA, statuses: { [GLOBAL_BINDING_ID]: { state: "active" as const } } };
  const res = reduceApplyResult(stateA, {
    outcome: "rejected",
    snapshot: snap(docA, { [GLOBAL_BINDING_ID]: { state: "conflict" } }),
    rejected: { bindingId: GLOBAL_BINDING_ID, state: { state: "conflict" } },
  });
  assert.equal(res.outcome, "rejected");
  assert.deepEqual(res.state.savedDocument, docA, "failed submit must not persist");
  assert.deepEqual(res.state.statuses[GLOBAL_BINDING_ID], { state: "conflict" });
}
// verificationRequired: keeps saved doc, exposes verification with 15s timeout, status verifying
{
  const stateA = { ...baseState, savedDocument: docA };
  const verification = { bindingId: GLOBAL_BINDING_ID, chord: chordB, timeoutMs: GLOBAL_VERIFICATION_TIMEOUT_MS };
  const res = reduceApplyResult(stateA, {
    outcome: "verificationRequired",
    snapshot: snap(docA, { [GLOBAL_BINDING_ID]: { state: "verifying" } }),
    verification,
  });
  assert.equal(res.outcome, "verificationRequired");
  assert.deepEqual(res.state.savedDocument, docA, "candidate is not saved before the test press");
  assert.deepEqual(res.state.verification, verification);
  assert.deepEqual(res.state.statuses[GLOBAL_BINDING_ID], { state: "verifying" });
}
// snapshot while verifying must not promote the candidate document
{
  const stateA = { ...baseState, savedDocument: docA };
  const next = reduceSnapshot(stateA, snap(docB, { [GLOBAL_BINDING_ID]: { state: "verifying" } }));
  assert.deepEqual(next.savedDocument, docA);
  assert.deepEqual(next.statuses[GLOBAL_BINDING_ID], { state: "verifying" });
}
// verification verified: candidate now persisted, overlay cleared
{
  const state = {
    ...baseState,
    savedDocument: docA,
    statuses: { [GLOBAL_BINDING_ID]: { state: "verifying" as const } },
    verification: { bindingId: GLOBAL_BINDING_ID, chord: chordB, timeoutMs: GLOBAL_VERIFICATION_TIMEOUT_MS },
  };
  const res = reduceVerificationEvent(state, {
    bindingId: GLOBAL_BINDING_ID,
    result: "verified",
    snapshot: snap(docB, { [GLOBAL_BINDING_ID]: { state: "active" } }),
  });
  assert.equal(res.result, "verified");
  assert.deepEqual(res.state.savedDocument, docB);
  assert.deepEqual(res.state.statuses[GLOBAL_BINDING_ID], { state: "active" });
  assert.equal(res.state.verification, null);
}
// verification timeout / cancel: rolled back to the previous doc, overlay cleared
for (const result of ["timeout", "cancelled"] as const) {
  const state = {
    ...baseState,
    savedDocument: docA,
    statuses: { [GLOBAL_BINDING_ID]: { state: "verifying" as const } },
    verification: { bindingId: GLOBAL_BINDING_ID, chord: chordB, timeoutMs: GLOBAL_VERIFICATION_TIMEOUT_MS },
  };
  const res = reduceVerificationEvent(state, {
    bindingId: GLOBAL_BINDING_ID,
    result,
    snapshot: snap(docA, { [GLOBAL_BINDING_ID]: { state: "active" } }),
  });
  assert.equal(res.result, result);
  assert.deepEqual(res.state.savedDocument, docA, `${result}: previous binding restored`);
  assert.deepEqual(res.state.statuses[GLOBAL_BINDING_ID], { state: "active" });
  assert.equal(res.state.verification, null);
  assert.ok(res.state.capabilities.requiresPressTest);
}
// delete binding: applied with empty doc
{
  const stateA = { ...baseState, savedDocument: docA };
  const res = reduceApplyResult(stateA, { outcome: "applied", snapshot: snap(emptyGlobalDocument(), {}) });
  assert.deepEqual(res.state.savedDocument, emptyGlobalDocument());
  assert.deepEqual(res.state.statuses, {});
}

console.log("global-shortcut-checks: OK");
