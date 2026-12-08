// SPDX-License-Identifier: GPL-3.0-or-later
/** Headless truth table for the settings rows gated by host capabilities. */
import assert from "node:assert/strict";
import { NEUTRAL_PLATFORM } from "../src/config/platform.ts";
import { isPlatformUnsupportedSetting } from "../src/state/settingsUi.ts";

const caps = (os: string, systemThumbnails: boolean) => ({
  ...NEUTRAL_PLATFORM,
  os,
  systemThumbnails,
});

assert.equal(
  isPlatformUnsupportedSetting("power.thumbnailDiskCache", caps("windows", true)),
  false,
  "Windows with a thumbnail provider keeps the cache row",
);
assert.equal(
  isPlatformUnsupportedSetting("power.thumbnailDiskCache", caps("macos", false)),
  true,
  "macOS without a system thumbnail provider must hide the cache row",
);
assert.equal(
  isPlatformUnsupportedSetting("power.thumbnailDiskCache", caps("macos", true)),
  false,
  "a future macOS thumbnail provider must restore the row",
);
assert.equal(
  isPlatformUnsupportedSetting("power.thumbnailDiskCache", caps("", false)),
  false,
  "unknown host (vite-only / IPC pending) never hides a row",
);

console.log("settings platform checks OK (thumbnail cache gated by systemThumbnails).");
