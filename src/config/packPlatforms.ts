// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Frontend mirror of the `platforms` declaration in pack.json. The backend is
 * the authority (install/activation); this map only keeps unsupported packs
 * out of the extension dashboard and store rows. `check-ditto-extension.mjs`
 * pins it against the manifests so the two cannot drift.
 */
import { isMacPlatform } from "./platform.ts";

export const PACK_PLATFORMS: Readonly<Record<string, readonly string[]>> = {
  "awam.ditto": ["windows"],
};

/** Pure decision so the truth table can run headless. `mac` = resolved host OS. */
export function packSupportedByHost(packId: string, mac: boolean): boolean {
  const declared = PACK_PLATFORMS[packId];
  if (!declared || declared.length === 0) return true;
  return mac ? declared.includes("macos") : declared.includes("windows");
}

/** Runtime wrapper: UA fallback covers cold start before the capability IPC. */
export function packSupportedHere(packId: string): boolean {
  return packSupportedByHost(packId, isMacPlatform());
}
