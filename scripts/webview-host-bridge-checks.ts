// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  buildInitMessage,
  buildPackHtmlPath,
  clampExplicitHeight,
  computeFrameHeight,
  invokeDeniedMessage,
  isCommandAllowed,
  isEventAllowed,
  isPageToHostMessage,
  normalizeAssetSrc,
  normalizeInitQuery,
} from "../src/webview/hostBridge.ts";
import { WEBVIEW_PROTOCOL_VERSION } from "../src/webview/protocol.ts";

assert.equal(
  buildPackHtmlPath("C:\\packs\\awam.ditto\\", "/ui/index.html"),
  "C:/packs/awam.ditto/ui/index.html",
);
assert.equal(buildPackHtmlPath("", "ui/index.html"), null);

assert.equal(
  normalizeAssetSrc("http://asset.localhost/C%3A%2Fpacks%2Fui%2Findex.html"),
  "http://asset.localhost/C%3A/packs/ui/index.html",
);

assert.deepEqual(
  normalizeInitQuery({ a: "1", b: null, c: ["x", null, "y"], d: undefined }),
  { a: "1", c: ["x", "y"] },
);

assert.equal(isCommandAllowed(["settings_get"], "settings_get"), true);
assert.equal(isCommandAllowed(["settings_get"], "settings_set"), false);
assert.equal(isEventAllowed(["managed-dependency:health-changed"], "other"), false);
assert.match(invokeDeniedMessage("x"), /not permitted/);

assert.equal(clampExplicitHeight(0), null);
assert.equal(clampExplicitHeight(100), 240);
assert.equal(clampExplicitHeight(5000), 4000);
assert.equal(clampExplicitHeight(800), 800);

assert.equal(computeFrameHeight(900, null), 600);
assert.equal(computeFrameHeight(900, 500), 500);

assert.equal(
  isPageToHostMessage({ type: "afm:ready", v: WEBVIEW_PROTOCOL_VERSION }),
  true,
);
assert.equal(isPageToHostMessage({ type: "afm:ready", v: 0 }), false);
assert.equal(isPageToHostMessage(null), false);

const init = buildInitMessage({
  packId: "awam.ditto",
  webviewId: "main",
  locale: "zh-CN",
  messages: {},
  cssVars: {},
  theme: "light",
  configRows: [],
  selection: [],
  permissions: ["settings_get"],
  events: [],
  query: {},
});
assert.equal(init.type, "afm:init");
assert.equal(init.v, WEBVIEW_PROTOCOL_VERSION);
assert.equal(init.packId, "awam.ditto");

console.log("webview-host-bridge OK (asset/query/allow/height/protocol/init).");
