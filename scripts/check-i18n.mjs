// SPDX-License-Identifier: GPL-3.0-or-later
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync, statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const localeIds = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const catalogs = Object.fromEntries(
  localeIds.map((id) => [
    id,
    JSON.parse(readFileSync(join(root, `src/i18n/locales/${id}.json`), "utf8")),
  ]),
);

function flatten(obj, prefix = "", out = []) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flatten(value, path, out);
    } else {
      out.push(path);
    }
  }
  return out;
}

const keySets = Object.fromEntries(
  localeIds.map((id) => [id, flatten(catalogs[id]).sort()]),
);
const enKeys = keySets.en;

function lookup(messages, path) {
  return path.split(".").reduce(
    (node, part) =>
      node && typeof node === "object" && part in node ? node[part] : undefined,
    messages,
  );
}

/** A registry key missing from any catalog would render as a raw key at runtime. */
let failed = false;
const registrySource = readFileSync(join(root, "src/help/registry.ts"), "utf8");
const registryKeys = [
  ...new Set(
    [...registrySource.matchAll(/\b(?:titleKey|hintKey|bodyKey):\s*"([^"]+)"/g)].map(
      (match) => match[1],
    ),
  ),
].sort();
for (const key of registryKeys) {
  for (const id of localeIds) {
    if (!keySets[id].includes(key)) {
      failed = true;
      console.error(`Guidance registry key missing in ${id}: ${key}`);
    }
  }
}
if (!registryKeys.length) {
  failed = true;
  console.error("Guidance registry keys could not be extracted from src/help/registry.ts");
}

for (const id of localeIds) {
  if (id === "en") continue;
  const keys = keySets[id];
  const missing = enKeys.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !enKeys.includes(k));
  if (missing.length || extra.length) {
    failed = true;
    console.error(`Locale key mismatch en ↔ ${id}`);
    for (const k of missing) console.error(`  missing ${id}: ${k}`);
    for (const k of extra) console.error(`  extra ${id}: ${k}`);
  }
}
// A key referenced by source code but absent from a catalog renders as the raw
// key at runtime. Locale-vs-locale parity alone cannot catch that; scan the FE.
function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(vue|ts|tsx|js|jsx)$/.test(entry)) out.push(path);
  }
  return out;
}

const usedKeys = new Map();
function rememberKey(key, file) {
  if (!usedKeys.has(key)) usedKeys.set(key, new Set());
  usedKeys.get(key).add(file);
}
for (const file of sourceFiles(join(root, "src"))) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/(?:\$t|\$te|\bt|\bite)\(\s*(["'])((?:[^"\\']|\\.)+)\1/g)) {
    rememberKey(match[2], file);
  }
  // Data-driven labels (e.g. sourceOptions[].labelKey) never appear in a t()
  // call. Only dotted values are i18n keys; plain "key" fields are shortcuts.
  for (const match of source.matchAll(/\b[A-Za-z][A-Za-z0-9]*Key\s*:\s*"([A-Za-z][\w.-]*\.[^"\n]+)"/g)) {
    rememberKey(match[1], file);
  }
}
if (usedKeys.size < 1000) {
  failed = true;
  console.error(`Source i18n key extraction looks broken (${usedKeys.size} keys) — refusing to judge`);
}
for (const [key, files] of usedKeys) {
  for (const id of localeIds) {
    if (!keySets[id].includes(key)) {
      failed = true;
      console.error(`Source i18n key missing in ${id}: ${key} (${[...files].join(", ")})`);
    }
  }
}

// Copy still written verbatim in English is as broken as a missing key. Scope
// this to the AI provider section, where ja/de/fr had 25+ English strings.
const providerKeys = enKeys.filter((key) => key.startsWith("ai.providers."));
const allowedEnglishEcho = new Set([
  "ai.providers.fieldBaseUrl", // canonical label in zh too
  "ai.providers.fieldApiKey", // canonical label in zh too
]);
if (providerKeys.length < 25) {
  failed = true;
  console.error(`ai.providers key extraction looks broken (${providerKeys.length} keys) — refusing to judge`);
}
for (const id of localeIds) {
  if (id === "en") continue;
  for (const key of providerKeys) {
    if (allowedEnglishEcho.has(key)) continue;
    const value = lookup(catalogs[id], key);
    if (typeof value !== "string" || !value.trim() || value === lookup(catalogs.en, key)) {
      failed = true;
      console.error(`Untranslated ai.providers value in ${id}: ${key}`);
    }
  }
}

if (failed) process.exit(1);

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/i18n-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(
  `i18n locale parity OK (${enKeys.length} keys × ${localeIds.join("/")}; ${registryKeys.length} guidance registry keys; ${usedKeys.size} source-used keys present in every catalog; ${providerKeys.length} ai.providers keys localized).`,
);
