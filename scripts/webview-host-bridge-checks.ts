// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  assetSourceExpression,
  buildInitMessage,
  buildPackHtmlPath,
  buildWebviewCsp,
  buildWebviewDocument,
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

// Webview CSP：asset 来源表达式与策略内容（ADR 0037 §7）
assert.equal(
  assetSourceExpression("http://asset.localhost/C%3A%2Fpacks%2Fui%2Findex.html"),
  "http://asset.localhost",
);
assert.equal(
  assetSourceExpression("https://asset.localhost/x/index.html"),
  "https://asset.localhost",
);
assert.equal(assetSourceExpression("asset://localhost/index.html"), "asset:");
assert.equal(assetSourceExpression("index.html"), "'none'");

const csp = buildWebviewCsp(
  "http://asset.localhost/C%3A%2Fpacks%2Fui%2Findex.html",
);
assert.match(csp, /default-src 'none'/);
assert.match(csp, /script-src http:\/\/asset\.localhost(;|$)/);
assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
assert.match(csp, /style-src http:\/\/asset\.localhost 'unsafe-inline'/);
assert.match(csp, /connect-src http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
assert.match(csp, /object-src 'none'/);
assert.match(csp, /base-uri http:\/\/asset\.localhost/);

// buildWebviewDocument：CSP meta + <base> 注入到 <head> 起始处、位于首个资源之前
const doc = buildWebviewDocument(
  "<!doctype html><html><head><link rel=\"stylesheet\" href=\"./a.css\"></head><body></body></html>",
  "http://asset.localhost/C%3A%2Fpacks%2Fui%2Findex.html",
);
const metaAt = doc.indexOf('<meta http-equiv="Content-Security-Policy"');
const baseAt = doc.indexOf('<base href="http://asset.localhost/C%3A/packs/ui/index.html">');
const linkAt = doc.indexOf("<link");
assert.ok(metaAt > 0 && baseAt > metaAt && linkAt > baseAt, "注入顺序有误");

// 无 <head> 但有 <html>：补一个 <head> 后注入
const doc2 = buildWebviewDocument(
  "<html lang=\"zh\"><body><script src=\"./s.js\"></script></body></html>",
  "asset://localhost/ui/index.html",
);
assert.match(doc2, /<html lang="zh"><head><meta http-equiv="Content-Security-Policy"/);
assert.ok(doc2.indexOf("<base href=\"asset://localhost/ui/index.html\">") < doc2.indexOf("<script"));

// 既无 <head> 也无 <html>：直接前置
const doc3 = buildWebviewDocument("<div id=\"app\"></div>", "asset://localhost/ui/index.html");
assert.ok(doc3.startsWith('<meta http-equiv="Content-Security-Policy"'));

// CSP/base 属性里的引号转义
const docAttr = buildWebviewDocument("<head></head>", 'asset://localhost/a"b/index.html');
assert.ok(docAttr.includes('<base href="asset://localhost/a&quot;b/index.html">'));
assert.ok(docAttr.includes("script-src asset:;"));

console.log(
  "webview-host-bridge OK (asset/query/allow/height/protocol/init/csp/document).",
);
