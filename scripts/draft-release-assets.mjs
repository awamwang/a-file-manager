// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Precondition for `feed-only` dispatch: before undrafting an existing Release,
 * assert that every canonical installer asset is already present. A feed-only
 * run deliberately skips the app jobs, so without this check a draft Release
 * could be published with only the feed manifest.
 *
 * Pure check + CLI; called by release.yml finalize with the asset names from
 * `gh release view`. No network inside this module.
 */
import assert from "node:assert/strict";

/** Canonical asset names produced by a full Release for a given version. */
export function canonicalAssetNames(version) {
  const v = String(version ?? "").trim();
  assert.match(v, /^\d+\.\d+\.\d+/, "version must look like X.Y.Z");
  const base = `A.File.Manager_${v}`;
  const names = [
    `${base}_macos-install.sh`,
    `${base}_macos-open-help.txt`,
    "latest.json",
  ];
  for (const arch of ["aarch64", "x64", "x64-lite", "aarch64-lite"]) {
    names.push(`${base}_${arch}.app.zip`, `${base}_${arch}.dmg`);
  }
  for (const arch of ["x64", "x64-lite"]) {
    names.push(
      `${base}_${arch}-setup.exe`,
      `${base}_${arch}.AppImage`,
      `${base}_${arch}.deb`,
    );
  }
  return names;
}

/** @param {Iterable<string>} assetNames @param {string} version */
export function missingCanonicalAssets(assetNames, version) {
  const present = new Set(Array.from(assetNames, String));
  return canonicalAssetNames(version).filter((name) => !present.has(name));
}

function main(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const version = get("--version");
  const raw = get("--assets-json");
  if (!version || !raw) {
    console.error("Usage: node scripts/check-draft-release-assets.mjs --version <v> --assets-json <json array>");
    process.exit(2);
  }
  const assets = JSON.parse(raw);
  if (!Array.isArray(assets)) throw new Error("--assets-json must be a JSON array of asset names");
  const missing = missingCanonicalAssets(assets, version);
  if (missing.length) {
    console.error(`Draft Release ${version} is missing ${missing.length} canonical asset(s):\n  ${missing.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`Draft Release ${version}: all ${canonicalAssetNames(version).length} canonical assets present`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2));
}
