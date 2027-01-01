// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const list = read("src-tauri/src/navigator/list.rs");
const browse = read("src/state/navigatorBrowse.ts");
const shell = read("src/components/shell/AppShell.vue");
const panel = read("src/components/navigator/PropertiesPanel.vue");
const defaults = read("src-tauri/src/settings/defaults.rs");
const glyphs = read("src/components/icons/glyphs.ts");
const memory = read("src/state/folderViewMemory.ts");
const core = read("src/state/folderViewCore.ts");
const store = read("src-tauri/src/folder_view/store.rs");

if (!list.includes("entry_is_hidden") || !list.includes("FILE_ATTRIBUTE_HIDDEN")) {
  console.error("listing must skip FILE_ATTRIBUTE_HIDDEN");
  process.exit(1);
}
if (!browse.includes("showHidden: showHiddenItems.value")) {
  console.error("navigator list must pass showHidden");
  process.exit(1);
}

// The show-hidden toggle lives in the view-settings panel now, not as a
// standalone toolbar eye button.
if (shell.includes("onToggleShowHidden")) {
  console.error("show-hidden toggle must not remain as a standalone toolbar button");
  process.exit(1);
}
if (!panel.includes("chrome.showHidden") || !panel.includes("onShowHiddenChange")) {
  console.error("view-settings panel needs the show-hidden toggle");
  process.exit(1);
}
if (!panel.includes("showHiddenItems ? 'eye' : 'eyeOff'")) {
  console.error("show-hidden toggle must use eye / eyeOff glyphs");
  process.exit(1);
}
if (!panel.includes("applyShowHiddenLive")) {
  console.error("panel toggle must apply the flag live without writing the global default");
  process.exit(1);
}

// FIL-31: show-hidden uses eye / eyeOff; view-mode trigger uses list — not the same glyph.
if (!shell.includes('name="list"')) {
  console.error("view-mode trigger must use list glyph (distinct from eye)");
  process.exit(1);
}
if (!glyphs.includes("list:") || !glyphs.includes("eyeOff:") || !glyphs.includes("eye:")) {
  console.error("glyphs catalog must define list, eye, and eyeOff");
  process.exit(1);
}
const listBlock = glyphs.slice(glyphs.indexOf("list:"), glyphs.indexOf("eye:"));
if (!listBlock.includes("\\uEA37")) {
  console.error("list glyph should use Segoe List U+EA37");
  process.exit(1);
}
if (listBlock.includes("\\uE7B3") || listBlock.includes("\\uE894")) {
  console.error("list glyph must not reuse eye / eyeOff Segoe codepoints");
  process.exit(1);
}
// Segoe U+E894 paints an X/cross, not an eye: eyeOff must stay SVG-only so the
// off state always shows the eye-with-slash shape.
const eyeOffBlock = glyphs.slice(glyphs.indexOf("eyeOff:"), glyphs.indexOf("shield:"));
if (!eyeOffBlock.includes("svgOnly: true")) {
  console.error("eyeOff glyph must be svgOnly (Segoe U+E894 renders as a plain X)");
  process.exit(1);
}
if (!eyeOffBlock.includes("paths: [") || eyeOffBlock.includes("paths: []")) {
  console.error("eyeOff glyph must carry its eye-with-slash SVG paths");
  process.exit(1);
}

// showHidden is saved with the folder view (save + restore + reset fallback).
if (!memory.includes("showHidden: showHiddenItems.value")) {
  console.error("saveCurrentFolderView must persist the live show-hidden flag");
  process.exit(1);
}
if (!memory.includes("applyShowHiddenLive(resolved.showHidden)")) {
  console.error("applyResolvedView must restore the saved show-hidden flag");
  process.exit(1);
}
if (!core.includes("showHidden?: boolean") || !core.includes("typeof rec.showHidden === \"boolean\"")) {
  console.error("folderViewCore must carry + coerce the show-hidden field");
  process.exit(1);
}
if (!core.includes("showHidden: upper?.showHidden ?? lower.showHidden")) {
  console.error("showHidden must participate in the memory > system > global merge");
  process.exit(1);
}
if (!store.includes("pub show_hidden: Option<bool>")) {
  console.error("Rust FolderView must persist show_hidden");
  process.exit(1);
}

if (!defaults.includes("json!(false)") || !defaults.includes("core.showHidden")) {
  console.error("core.showHidden must default off");
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/show-hidden-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
