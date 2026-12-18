// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reactive state for OS-level global shortcuts. Kept separate from
 * globalCore.ts (pure) and globalRuntime.ts (Tauri I/O) so runtime.ts can
 * read the active-global chord set without importing Tauri event code.
 */

import { ref } from "vue";
import type {
  GlobalShortcutStatus,
  GlobalShortcutUiState,
  GlobalShortcutVerificationEvent,
} from "./globalCore.ts";
import { GLOBAL_BINDING_ID, createEmptyGlobalUiState } from "./globalCore.ts";
import type { ShortcutChord } from "./types.ts";

export const globalUiState = ref<GlobalShortcutUiState>(createEmptyGlobalUiState());
/** Bumped on every state replacement; dispatch map cache invalidates on it. */
export const globalShortcutsVersion = ref(0);
export const globalShortcutHydrated = ref(false);
export const globalSystemReservedChords = ref<ShortcutChord[]>([]);
export const globalReservedSource = ref<"symbolic" | "static">("static");
export const globalVerificationEvent = ref<GlobalShortcutVerificationEvent | null>(null);
/** One-shot user-visible notice for async verification results. */
export const globalVerificationNotice = ref<"verified" | "timeout" | "cancelled" | null>(null);

export function replaceGlobalUiState(next: GlobalShortcutUiState): void {
  globalUiState.value = next;
  globalShortcutsVersion.value += 1;
}

export function currentBindingStatus(): GlobalShortcutStatus | undefined {
  return globalUiState.value.statuses[GLOBAL_BINDING_ID];
}
