// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tauri side of the OS-level global shortcut feature: hydrates state, listens
 * to backend events and drives the transactional set / verification flow.
 * Pure logic lives in globalCore.ts; this file only does I/O + state updates.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { nextTick } from "vue";
import {
  GLOBAL_SEARCH_ACTION_ID,
  buildGlobalDocument,
  emptyGlobalDocument,
  normalizeGlobalDocument,
  reduceApplyResult,
  reduceSnapshot,
  reduceVerificationEvent,
} from "./globalCore.ts";
import type {
  GlobalShortcutApplyResult,
  GlobalShortcutSnapshot,
  GlobalShortcutTriggeredEvent,
  GlobalShortcutVerificationEvent,
  GlobalShortcutsDocument,
  SystemReservedResult,
} from "./globalCore.ts";
import {
  globalReservedSource,
  globalShortcutHydrated,
  globalSystemReservedChords,
  globalUiState,
  globalVerificationEvent,
  globalVerificationNotice,
  replaceGlobalUiState,
} from "./globalState.ts";
import { requestGlobalSearchFocus } from "../state/globalSearch.ts";
import { triggerShortcutAction } from "./runtime.ts";

const EVENT_TRIGGERED = "global-shortcuts://triggered";
const EVENT_STATUS = "global-shortcuts://status";
const EVENT_VERIFICATION = "global-shortcuts://verification";

let initialized = false;
let unlisteners: UnlistenFn[] = [];
let lastTriggeredAt = 0;

/** Serialize suspend/resume IPC so a recorder start/stop pair never reorders. */
let suspendChain: Promise<unknown> = Promise.resolve();
export function setGlobalShortcutSuspended(suspended: boolean): Promise<void> {
  suspendChain = suspendChain
    .then(() => invoke("global_shortcuts_set_suspended", { suspended }))
    .catch(() => undefined);
  return suspendChain as Promise<void>;
}

export async function hydrateGlobalShortcuts(): Promise<void> {
  try {
    const snapshot = await invoke<GlobalShortcutSnapshot>("global_shortcuts_get");
    replaceGlobalUiState(reduceSnapshot(globalUiState.value, snapshot));
    try {
      const reserved = await invoke<SystemReservedResult>("global_shortcut_system_reserved");
      globalSystemReservedChords.value = reserved?.chords ?? [];
      globalReservedSource.value = reserved?.source ?? "static";
    } catch {
      globalSystemReservedChords.value = [];
      globalReservedSource.value = "static";
    }
  } catch {
    // IPC unavailable (vite-only): keep the neutral unsupported state.
  } finally {
    globalShortcutHydrated.value = true;
  }
}

function openSearchPanelFromGlobalHotkey(): void {
  lastTriggeredAt = Date.now();
  if (!triggerShortcutAction(GLOBAL_SEARCH_ACTION_ID)) {
    // Handler not registered yet (very early startup) — fall back to the
    // focus token so DiscoveryView picks it up once mounted.
    requestGlobalSearchFocus();
  }
  // Between the backend activation and the WebView actually gaining focus
  // the input may not accept focus yet; re-request after the next frame.
  void nextTick(() => {
    if (Date.now() - lastTriggeredAt < 1500) {
      requestGlobalSearchFocus();
    }
  });
}

function onWindowFocus(): void {
  // The backend emitted `triggered` while the window was still being
  // activated; once focus lands, run the handler once more so the search
  // input is guaranteed to receive focus.
  if (lastTriggeredAt && Date.now() - lastTriggeredAt < 1500) {
    lastTriggeredAt = 0;
    triggerShortcutAction(GLOBAL_SEARCH_ACTION_ID);
  }
}

export async function initGlobalShortcutRuntime(): Promise<void> {
  if (initialized) return;
  initialized = true;
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onWindowFocus);
  }
  try {
    unlisteners.push(
      await listen<GlobalShortcutTriggeredEvent>(EVENT_TRIGGERED, () => {
        openSearchPanelFromGlobalHotkey();
      }),
    );
    unlisteners.push(
      await listen<GlobalShortcutSnapshot>(EVENT_STATUS, (event) => {
        replaceGlobalUiState(reduceSnapshot(globalUiState.value, event.payload));
      }),
    );
    unlisteners.push(
      await listen<GlobalShortcutVerificationEvent>(EVENT_VERIFICATION, (event) => {
        const payload = event.payload;
        const { state } = reduceVerificationEvent(globalUiState.value, payload);
        globalVerificationEvent.value = payload;
        globalVerificationNotice.value = payload.result;
        replaceGlobalUiState(state);
      }),
    );
  } catch {
    // Non-Tauri environment: nothing to listen to.
  }
  await hydrateGlobalShortcuts();
}

export async function disposeGlobalShortcutRuntime(): Promise<void> {
  if (!initialized) return;
  initialized = false;
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", onWindowFocus);
  }
  for (const unlisten of unlisteners.splice(0)) {
    try {
      unlisten();
    } catch {
      /* ignore */
    }
  }
}

function applyResult(result: GlobalShortcutApplyResult): GlobalShortcutApplyResult {
  const { state } = reduceApplyResult(globalUiState.value, result);
  replaceGlobalUiState(state);
  return result;
}

/** Transactional set: static validation already happened in the recorder. */
export async function applyGlobalShortcutDocument(
  document: GlobalShortcutsDocument,
): Promise<GlobalShortcutApplyResult> {
  const clean = normalizeGlobalDocument(document);
  const result = await invoke<GlobalShortcutApplyResult>("global_shortcuts_set", {
    document: clean,
  });
  return applyResult(result);
}

export async function applyGlobalShortcut(
  chord: Parameters<typeof buildGlobalDocument>[0],
  code?: string,
): Promise<GlobalShortcutApplyResult> {
  return applyGlobalShortcutDocument(buildGlobalDocument(chord, code, true));
}

export async function setGlobalShortcutEnabled(enabled: boolean): Promise<GlobalShortcutApplyResult> {
  const current = globalUiState.value.savedDocument.bindings[0];
  if (!current) return applyGlobalShortcutDocument(emptyGlobalDocument());
  return applyGlobalShortcutDocument(
    normalizeGlobalDocument({
      version: 1,
      bindings: [{ ...current, enabled }],
    }),
  );
}

export async function removeGlobalShortcut(): Promise<GlobalShortcutApplyResult> {
  return applyGlobalShortcutDocument(emptyGlobalDocument());
}

export async function testGlobalShortcut(): Promise<GlobalShortcutApplyResult> {
  const result = await invoke<GlobalShortcutApplyResult>("global_shortcuts_test");
  return applyResult(result);
}

export async function cancelGlobalVerification(): Promise<void> {
  try {
    const snapshot = await invoke<GlobalShortcutSnapshot>("global_shortcuts_cancel_verification");
    const { state } = reduceVerificationEvent(globalUiState.value, {
      bindingId: "g:discovery.globalSearch",
      result: "cancelled",
      snapshot,
    });
    replaceGlobalUiState(state);
    globalVerificationNotice.value = "cancelled";
  } catch {
    /* keep UI state; a verification event will follow if the backend rolled back */
  }
}

export async function retryGlobalShortcuts(): Promise<void> {
  try {
    const snapshot = await invoke<GlobalShortcutSnapshot>("global_shortcuts_retry");
    replaceGlobalUiState({
      ...globalUiState.value,
      savedDocument: normalizeGlobalDocument(snapshot.document),
      statuses: { ...snapshot.statuses },
      capabilities: snapshot.capabilities ?? globalUiState.value.capabilities,
      verification: null,
    });
  } catch {
    /* ignore */
  }
}

export function dismissGlobalVerificationNotice(): void {
  globalVerificationNotice.value = null;
}

export function lastGlobalVerificationEvent(): GlobalShortcutVerificationEvent | null {
  return globalVerificationEvent.value;
}
