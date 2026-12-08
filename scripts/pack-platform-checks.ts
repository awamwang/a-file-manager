// SPDX-License-Identifier: GPL-3.0-or-later
/** Runtime checks for the FE mirror of pack.json `platforms` (headless). */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_PLATFORMS, packSupportedByHost } from "../src/config/packPlatforms.ts";

// Truth table: a Windows-only pack is hidden on macOS, available on Windows;
// undeclared packs stay universal on both.
assert.equal(packSupportedByHost("awam.ditto", true), false);
assert.equal(packSupportedByHost("awam.ditto", false), true);
assert.equal(packSupportedByHost("awam.knowledge", true), true);
assert.equal(packSupportedByHost("awam.knowledge", false), true);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const declared = new Map<string, string[]>();
for (const dir of readdirSync(join(root, "packs"))) {
  const path = join(root, "packs", dir, "pack.json");
  let manifest: { id?: string; platforms?: string[] };
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    continue;
  }
  if (manifest.platforms?.length) declared.set(manifest.id ?? dir, manifest.platforms);
}

// Every OS-restricted manifest must have a matching FE mirror and vice versa.
assert.deepEqual([...declared.keys()].sort(), Object.keys(PACK_PLATFORMS).sort());
for (const [id, platforms] of declared) {
  assert.deepEqual([...PACK_PLATFORMS[id]].sort(), [...platforms].sort(), `${id}: FE platform mirror`);
}

console.log("pack platform gates OK (FE mirror matches every OS-restricted manifest).");
