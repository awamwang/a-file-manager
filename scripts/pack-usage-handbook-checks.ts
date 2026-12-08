// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import {
  PACK_USAGE_HANDBOOK_REL,
  packUsageHandbookEntryVisible,
} from "../src/state/packUsageHandbookPath.ts";

assert.equal(PACK_USAGE_HANDBOOK_REL, "docs/usage.md");
assert.equal(packUsageHandbookEntryVisible(false), false);
assert.equal(packUsageHandbookEntryVisible(true), true);

console.log("pack-usage-handbook-checks OK");