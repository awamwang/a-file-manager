// SPDX-License-Identifier: GPL-3.0-or-later
// 贡献入口解析的行为单测：builtin / webview 语法与非法形态。
import assert from "node:assert/strict";
import {
  formatWebviewEntry,
  hasAddressablePackSection,
  isPackPageEntry,
  parseWebviewEntry,
  resolvePackPageEntry,
  TOOL_RUNTIME_SECTION_ID,
} from "../src/state/featurePack/contributionEntry.ts";

const known = new Set(["builtin:tool-runtime", "builtin:knowledge"]);

assert.deepEqual(parseWebviewEntry("webview:awam.ditto/main"), {
  packId: "awam.ditto",
  webviewId: "main",
});
assert.equal(parseWebviewEntry("webview:/main"), null);
assert.equal(parseWebviewEntry("webview:pack/"), null);
assert.equal(parseWebviewEntry("builtin:tool-runtime"), null);

assert.equal(formatWebviewEntry("awam.ditto", "main"), "webview:awam.ditto/main");

assert.deepEqual(resolvePackPageEntry("builtin:tool-runtime", known), {
  kind: "builtin",
  entry: "builtin:tool-runtime",
});
assert.deepEqual(resolvePackPageEntry("webview:awam.knowledge/main", known), {
  kind: "webview",
  packId: "awam.knowledge",
  webviewId: "main",
});
assert.equal(resolvePackPageEntry("builtin:unknown", known), null);
assert.equal(resolvePackPageEntry("", known), null);
assert.equal(resolvePackPageEntry(null, known), null);

assert.equal(isPackPageEntry("webview:awam.ditto/main", known), true);
assert.equal(isPackPageEntry("builtin:knowledge", known), true);
assert.equal(isPackPageEntry("builtin:missing", known), false);

assert.equal(
  hasAddressablePackSection(
    [{ id: TOOL_RUNTIME_SECTION_ID, entry: "webview:awam.tool-runtime/main" }],
    TOOL_RUNTIME_SECTION_ID,
    known,
  ),
  true,
  "webview entry must count as addressable tool-runtime section",
);
assert.equal(
  hasAddressablePackSection(
    [{ id: TOOL_RUNTIME_SECTION_ID, entry: "builtin:tool-runtime" }],
    TOOL_RUNTIME_SECTION_ID,
    known,
  ),
  true,
  "legacy builtin entry remains addressable",
);
assert.equal(
  hasAddressablePackSection(
    [{ id: TOOL_RUNTIME_SECTION_ID, entry: "builtin:missing" }],
    TOOL_RUNTIME_SECTION_ID,
    known,
  ),
  false,
);

console.log("contribution-entry OK (webview parse/format; builtin allowlist; resolve plan; addressable section).");
