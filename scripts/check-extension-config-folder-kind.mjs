// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * contributions.config `folder` / `file` kind：宿主 serde 往返 + 通用配置表单路径选取接线。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/extension-config-folder-kind-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "extension-config-folder-kind behavior checks failed");

const cargo = spawnSync(
  "cargo",
  ["test", "--lib", "kind_", "--manifest-path", join(root, "src-tauri/Cargo.toml")],
  { cwd: root, encoding: "utf8" },
);
if (cargo.stdout) process.stdout.write(cargo.stdout);
if (cargo.stderr) process.stderr.write(cargo.stderr);
assert.equal(cargo.status, 0, "cargo folder/file kind tests failed");

const types = read("src-tauri/src/extension_host/types.rs");
assert.ok(types.includes("Folder,"), "ConfigValueKind must include Folder variant");
assert.ok(types.includes("File,"), "ConfigValueKind must include File variant");

const core = read("src/state/extensionConfigCore.ts");
assert.ok(core.includes('"folder"'), "ConfigKind must include folder");
assert.ok(core.includes('"file"'), "ConfigKind must include file");

const contributions = read("src/state/featurePack/contributions.ts");
assert.ok(contributions.includes('"folder"'), "FeaturePackConfigContribution kind must include folder");
assert.ok(contributions.includes('"file"'), "FeaturePackConfigContribution kind must include file");

const packForm = read("src/components/extensions/PackConfigForm.vue");
assert.ok(
  /row\.kind\s*===\s*['"]folder['"]/.test(packForm),
  "PackConfigForm must branch on folder kind",
);
assert.ok(
  /row\.kind\s*===\s*['"]file['"]/.test(packForm),
  "PackConfigForm must branch on file kind",
);
assert.ok(packForm.includes("@tauri-apps/plugin-dialog"), "PackConfigForm must use dialog plugin");
assert.ok(packForm.includes("browseFolder"), "PackConfigForm must define browseFolder");
assert.ok(packForm.includes("browseFile"), "PackConfigForm must define browseFile");
assert.ok(packForm.includes("directory: true"), "folder picker must request a directory");
assert.ok(packForm.includes("directory: false"), "file picker must request a file");

const viteWebview = read("vite.webview.config.ts");
assert.ok(
  viteWebview.includes("@tauri-apps/plugin-dialog") &&
    viteWebview.includes("shims/pluginDialog"),
  "webview 构建须把 plugin-dialog 替换为宿主桥 shim",
);
const dialogShim = read("src/webview/shims/pluginDialog.ts");
assert.ok(
  dialogShim.includes("afm.pickDirectory"),
  "dialog shim 须经 afm 目录选取",
);
assert.ok(
  dialogShim.includes("afm.pickFile"),
  "dialog shim 须经 afm 文件选取",
);
const protocol = read("src/webview/protocol.ts");
assert.ok(
  protocol.includes("afm:pick-directory"),
  "协议须声明目录选取桥接",
);
assert.ok(
  protocol.includes("afm:pick-file"),
  "协议须声明文件选取桥接",
);
const webviewVue = read("src/components/extensions/ExtensionWebview.vue");
assert.ok(
  webviewVue.includes("afm:pick-directory") &&
    webviewVue.includes("afm:pick-directory-result"),
  "宿主须处理目录选取往返",
);
assert.ok(
  webviewVue.includes("afm:pick-file") &&
    webviewVue.includes("afm:pick-file-result"),
  "宿主须处理文件选取往返",
);

const knowledgePack = read("packs/knowledge/pack.json");
assert.ok(
  /"id":\s*"data-root"[\s\S]*?"kind":\s*"folder"/.test(knowledgePack),
  "knowledge data-root must use folder kind",
);

const dittoPack = read("packs/ditto/pack.json");
assert.ok(
  /"id":\s*"db-path"[\s\S]*?"kind":\s*"file"/.test(dittoPack),
  "ditto db-path must use file kind",
);

console.log("check-extension-config-folder-kind: ok");
