// SPDX-License-Identifier: GPL-3.0-or-later
// AIA-167: list-row hover title shows the entry's full name first, then kind
// + size (files) + modified time from listing fields. The same full-name-first
// rule applies to the Discovery and Providers list rows (2026-12-01): the
// floating hover tip must never show only the file type.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const view = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");

for (const needle of [
  "function entryHoverTitle",
  "entryHoverTitle(entry)",
  "entry.name",
  "navigator.colSize",
  "navigator.colModified",
  "formatSize(entry)",
  "formatModified(entry)",
  "modifiedMs",
]) {
  if (!view.includes(needle)) {
    console.error(`NavigatorView missing hover-title piece: ${needle}`);
    process.exit(1);
  }
}

if (!view.includes(":title=\"entryHoverTitle(entry)\"")) {
  console.error("NavigatorView rows must bind :title=\"entryHoverTitle(entry)\"");
  process.exit(1);
}

if (view.includes("entry.kind === 'dir' ? t('navigator.folder') : t('navigator.file')")) {
  // Kind-only title on the icon span was replaced by the richer row tip.
  // Allow the same ternary inside entryHoverTitle (kind line); ban only if it remains as a :title binding.
  const titleKindOnly =
    /:title="entry\.kind === 'dir' \? t\('navigator\.folder'\) : t\('navigator\.file'\)"/;
  if (titleKindOnly.test(view)) {
    console.error("NavigatorView still binds kind-only :title on list chrome");
    process.exit(1);
  }
}

const hoverFn = view.slice(view.indexOf("function entryHoverTitle"));
const hoverBody = hoverFn.slice(0, hoverFn.indexOf("\nfunction ") > 0 ? hoverFn.indexOf("\nfunction ") : 800);

// Folders must omit size in the hover tip (no child-count on listing entries).
if (!hoverBody.includes('entry.kind !== "dir"') && !hoverBody.includes("entry.kind !== 'dir'")) {
  console.error("entryHoverTitle must gate size to non-dir entries");
  process.exit(1);
}

// Full name must lead the tip: `entry.name` comes before the kind line.
const nameIdx = hoverBody.indexOf("entry.name");
const kindIdx = hoverBody.indexOf("entry.kind");
if (nameIdx < 0 || kindIdx < 0 || nameIdx > kindIdx) {
  console.error("entryHoverTitle must lead with the entry full name before the kind line");
  process.exit(1);
}

// Discovery list rows: hover tip shows the full name first.
const discovery = readFileSync(join(root, "src/views/DiscoveryView.vue"), "utf8");
for (const needle of [
  "function hitHoverTitle",
  "hitHoverTitle(hit)",
  "hit.name",
]) {
  if (!discovery.includes(needle)) {
    console.error(`DiscoveryView missing hover-title piece: ${needle}`);
    process.exit(1);
  }
}
if (!discovery.includes(":title=\"hitHoverTitle(hit)\"")) {
  console.error("DiscoveryView rows must bind :title=\"hitHoverTitle(hit)\"");
  process.exit(1);
}
if (/:title="hit\.isDir \?/.test(discovery)) {
  console.error("DiscoveryView still binds a kind-only :title");
  process.exit(1);
}

// Providers list rows: hover tip shows the full name first.
const providers = readFileSync(join(root, "src/views/ProvidersView.vue"), "utf8");
for (const needle of [
  "function entryHoverTitle",
  "entryHoverTitle(entry)",
  "entry.name",
]) {
  if (!providers.includes(needle)) {
    console.error(`ProvidersView missing hover-title piece: ${needle}`);
    process.exit(1);
  }
}
if (!providers.includes(":title=\"entryHoverTitle(entry)\"")) {
  console.error("ProvidersView rows must bind :title=\"entryHoverTitle(entry)\"");
  process.exit(1);
}
if (/:title="entry\.isDir \?/.test(providers)) {
  console.error("ProvidersView still binds a kind-only :title");
  process.exit(1);
}

console.log("entry-hover-title: ok");
