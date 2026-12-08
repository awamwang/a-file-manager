// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Ditto 扩展回归门禁（ADR 0025 / 0038 / 0039）。
 * 静态断言 + 真实 SQLite 的 Python 离线单测，不联网、不碰本机 Ditto 库。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (rel) => readFileSync(join(root, rel), "utf8");
const json = (rel) => JSON.parse(read(rel));

const manifest = json("packs/ditto/pack.json");
assert.equal(manifest.id, "awam.ditto", "pack id");
assert.equal(manifest.apiVersion, "afm-extension.1", "apiVersion");
assert.equal(manifest.extensionKind, "service", "extensionKind");
assert.equal(manifest.main, "src/awam_ditto/__main__.py", "main entry");
// Ditto itself is Windows-only (winreg / HKCU DB path). The declaration must
// stay on the pack so install/activation are refused on macOS; the FE mirror
// is checked at runtime below so the store/dashboard cannot drift.
assert.deepEqual(manifest.platforms, ["windows"], "Ditto is Windows-only");
const packSupport = read("src-tauri/src/extension_host/platform_support.rs");
assert.match(packSupport, /pub fn supports_os\(/, "host has a pure OS gate");
assert.match(
  read("src-tauri/src/extension_host/host.rs"),
  /supports_current_os\(m\.platforms\.as_deref\(\)\)/,
  "manifest OS gate runs during normalization (install + load)",
);
assert.match(read("src-tauri/src/managed_dependency/store.rs"), /pub platforms: Vec<String>/);
assert.match(read("scripts/build_pack_feed.py"), /entry\["platforms"\] = meta\["platforms"\]/);
// Pin a *minimum* rather than an exact version: the pack ships patch releases
// independently of this gate, but a rollback below the shipped baseline
// (ADR 0039 managed lifecycle) must still turn the gate red.
const compareVersion = (left, right) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "version is semver");
assert.ok(
  compareVersion(manifest.version, "0.2.2") >= 0,
  `ditto pack version must be >= 0.2.2 (got ${manifest.version})`,
);
assert.ok(manifest.contributions.sidecars.length === 1, "one sidecar");
assert.equal(manifest.contributions.sidecars[0].portEnv, "AWAM_DITTO_PORT", "portEnv");
assert.equal(manifest.contributions.config.length, 3, "three config rows");

const webviewApi = read("src-tauri/src/extension_host/webview_api.rs");
const block = webviewApi.match(/pub const ALLOWED_COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/);
assert.ok(block, "ALLOWED_COMMANDS must exist");
const allowed = new Set([...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
const aiRead = [
  "ai_addon_status",
  "ai_agent_targets_list",
  "ai_skills_library_get",
  "ai_mcp_catalog_list",
  "ai_providers_list",
  "ai_project_ai_dirs",
  "ai_project_deployments",
];
for (const command of aiRead) assert.ok(allowed.has(command), `${command} must be webview-readable`);
for (const command of [
  "ai_skills_import",
  "ai_agent_targets_discover",
  "ai_mcp_deploy",
  "ai_project_open_editor",
]) assert.ok(!allowed.has(command), `${command} must stay host-only`);

const permissions = manifest.contributions.webviews[0].permissions;
assert.ok(permissions.includes("ai_skills_library_get"), "page must declare skills read");
assert.ok(permissions.every((p) => allowed.has(p)), "page permissions must be a host whitelist subset");

const db = read("packs/ditto/src/awam_ditto/ditto_db.py");
assert.ok(db.includes('MARKER_PREFIX = "afm:ditto:"'), "managed-entry marker");
assert.ok(db.includes("lDontAutoDelete"), "must use Ditto's native never-auto-delete field");
assert.ok(db.includes("crc32_for(path)"), "CRC must be written to Main");
assert.ok(
  db.includes("def ansi_bytes_with("),
  "ANSI code page must be injectable so the captured CRC fixture is testable off Windows",
);
assert.ok(db.includes("CF_UNICODETEXT") && db.includes("CF_TEXT"), "both text formats");
assert.ok(!/stickyClipOrder\s*=\s*[^-\s]/.test(db), "do not turn entries into sticky");
assert.ok(db.includes("SendToRecycleBin"), "backup clearing must use recycle bin");
assert.ok(db.includes("DittoRunningError"), "writing while Ditto runs must be blocked");

const view = read("src/packs/ditto/DittoView.vue");
assert.ok(view.includes("ai_skills_library_get"), "page reads AI directory via host bridge");
assert.ok(view.includes("packManagedLifecycle"), "page uses shared managed lifecycle");
assert.ok(view.includes("ensureManagedPack"), "start goes through managed_dependency_ensure seam");
assert.ok(view.includes("actionLabel"), "single add/update button switches label");
assert.ok(view.includes("<details"), "backup list is collapsed by default");
assert.ok(view.includes("clearBackups"), "single/all backup clearing buttons");
assert.ok(read("src/packs/ditto/webview/index.html").length > 0, "webview html exists");
assert.ok(read("scripts/build-pack-ui.mjs").includes('"ditto"'), "pack UI build registration");

for (const locale of ["de", "en", "fr", "ja", "zh-CN", "zh-TW"]) {
  const doc = json(`src/i18n/locales/${locale}.json`);
  assert.ok(doc.nav && doc.nav.ditto, `${locale}: nav.ditto`);
}

const feGates = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/pack-platform-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (feGates.stdout) process.stdout.write(feGates.stdout);
if (feGates.stderr) process.stderr.write(feGates.stderr);
if (feGates.status !== 0) process.exit(feGates.status ?? 1);

const tests = spawnSync("python", ["-m", "unittest", "discover", "-s", "packs/ditto/tests", "-v"], {
  cwd: root,
  encoding: "utf8",
});
if (tests.status !== 0) {
  throw new Error(`python offline tests failed:\n${tests.stdout}\n${tests.stderr}`);
}
console.log("check-ditto-extension: ok (static + python offline tests)");
