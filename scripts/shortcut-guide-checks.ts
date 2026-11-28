// SPDX-License-Identifier: GPL-3.0-or-later
// Behavioral unit for the shortcut guide (ADR 0034): badge derivation from
// effective chords + the hold-reveal state machine. Pinned by
// scripts/check-shortcut-guide.mjs.
import assert from "node:assert/strict";
import {
  createGuideHoldController,
  guideBadgeForActionId,
  guideBadgeForChordKey,
  guideHighlightForActionIds,
  readShortcutGuideEnabled,
  type GuideKeyEvent,
} from "../src/shortcuts/guideCore.ts";

// —— Badge derivation ——
assert.equal(guideBadgeForChordKey("3"), "3");
assert.equal(guideBadgeForChordKey("9"), "9");
assert.equal(guideBadgeForChordKey("`"), "`", "default work group keeps the backquote glyph");
assert.equal(guideBadgeForChordKey("0"), null, "Alt+0 is not a tab badge");
assert.equal(guideBadgeForChordKey("D"), null, "non-digit remap hides the badge");
assert.equal(guideBadgeForChordKey(undefined), null);
assert.equal(guideBadgeForChordKey(""), null);

assert.equal(
  guideBadgeForActionId("x", () => [{ key: "7" }]),
  "7",
);
assert.equal(guideBadgeForActionId("x", () => []), null, "no binding → no badge");

// —— Settings reader ——
assert.equal(readShortcutGuideEnabled({}), true, "missing key defaults to on");
assert.equal(readShortcutGuideEnabled({ "power.shortcutGuideEnabled": true }), true);
assert.equal(readShortcutGuideEnabled({ "power.shortcutGuideEnabled": false }), false);
assert.equal(readShortcutGuideEnabled({ "power.shortcutGuideEnabled": "yes" }), false);
assert.equal(readShortcutGuideEnabled(undefined), true);
assert.equal(readShortcutGuideEnabled(null), true);

// —— Highlight state (phase 2): key-name chip for targets without digits ——
{
  const chordsFor = (id: string) =>
    id === "chrome.focusAddress"
      ? [{ key: "l", ctrl: true }]
      : id === "chrome.focusAddressAltD"
        ? [{ key: "d", alt: true }]
        : [];
  const labelsFor = (id: string) => [id === "chrome.focusAddress" ? "Ctrl+L" : "Alt+D"];
  assert.equal(
    guideHighlightForActionIds(["chrome.focusAddress", "chrome.focusAddressAltD"], chordsFor, labelsFor, "ctrl"),
    "Ctrl+L",
    "ctrl hold picks the ctrl-prefixed candidate",
  );
  assert.equal(
    guideHighlightForActionIds(["chrome.focusAddress", "chrome.focusAddressAltD"], chordsFor, labelsFor, "alt"),
    "Alt+D",
    "alt hold skips past the ctrl candidate",
  );
  assert.equal(
    guideHighlightForActionIds(["chrome.focusAddress"], chordsFor, labelsFor, "alt"),
    null,
    "no matching chord → no highlight",
  );
}

// —— Hold-reveal state machine ——
function ctrlEvent(key = "Control"): GuideKeyEvent {
  return { key, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
}
function altEvent(key = "Alt"): GuideKeyEvent {
  return { key, ctrlKey: false, altKey: true, shiftKey: false, metaKey: false };
}

// Async fake timer replacement: run with real timers at small delays.
await new Promise<void>((resolve) => setTimeout(resolve, 0));

// Reveal after the delay; keyup resets.
{
  const events: string[] = [];
  const hold = createGuideHoldController({
    revealDelayMs: 10,
    onReveal: (m) => events.push(`reveal:${m}`),
    onHide: (m) => events.push(`hide:${m}`),
  });
  hold.handleKeydown(ctrlEvent());
  assert.equal(hold.state, "pending");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(hold.state, "revealed");
  assert.equal(hold.activeModifier, "ctrl");
  hold.handleKeyup({ key: "Control" });
  assert.equal(hold.state, "idle");
  assert.deepEqual(events, ["reveal:ctrl", "hide:ctrl"]);
}

// Guide keys (digits / backquote) do not cancel a held guide.
{
  const hold = createGuideHoldController({ revealDelayMs: 5 });
  hold.handleKeydown(altEvent());
  await new Promise((r) => setTimeout(r, 20));
  hold.handleKeydown(altEvent("5"));
  assert.equal(hold.state, "revealed", "pressing a digit keeps the guide up");
  hold.handleKeydown(altEvent("`"));
  assert.equal(hold.state, "revealed");
  hold.handleKeyup({ key: "Alt" });
  assert.equal(hold.state, "idle");
}

// Non-guide keys cancel the held guide.
{
  const hidden: string[] = [];
  const hold = createGuideHoldController({
    revealDelayMs: 5,
    onHide: (m) => hidden.push(m),
  });
  hold.handleKeydown(ctrlEvent());
  await new Promise((r) => setTimeout(r, 20));
  hold.handleKeydown({ key: "s", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  assert.equal(hold.state, "idle", "pressing a non-guide key cancels the guide");
  assert.deepEqual(hidden, ["ctrl"]);
}

// Editable targets never start (and cancel a running) guide.
{
  const hold = createGuideHoldController({
    revealDelayMs: 5,
    isEditableTarget: (t) => t === "input",
  });
  hold.handleKeydown(ctrlEvent("Control"));
  hold.handleKeydown({ ...ctrlEvent("Control"), target: "input" });
  assert.equal(hold.state, "idle");
  hold.handleKeydown(ctrlEvent());
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hold.state, "revealed");
  hold.handleKeydown({ ...ctrlEvent("x"), target: "input" });
  assert.equal(hold.state, "idle", "editable focus cancels the running guide");
}

// A second modifier while one is held switches (cancel, not stick).
{
  const hold = createGuideHoldController({ revealDelayMs: 5 });
  hold.handleKeydown(ctrlEvent());
  await new Promise((r) => setTimeout(r, 20));
  hold.handleKeydown(altEvent());
  assert.equal(hold.state, "pending", "second modifier restarts pending");
  assert.equal(hold.activeModifier, "alt");
  hold.handleKeyup({ key: "Alt" });
  assert.equal(hold.state, "idle");
}

// Window blur cancels without leaking the timer.
{
  const hold = createGuideHoldController({ revealDelayMs: 5 });
  hold.handleKeydown(ctrlEvent());
  hold.handleBlur();
  assert.equal(hold.state, "idle");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hold.state, "idle", "timer must not reveal after blur");
  hold.dispose();
}

console.log("shortcut-guide checks OK: badges + settings reader + hold-reveal state machine.");
