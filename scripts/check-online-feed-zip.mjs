// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regression baseline for `scripts/check-online-feed.mjs` native-ABI zip scanning.
 *
 * 2026-12-23: the release gate used `tar -tf` on a `.pack.zip`, so every valid
 * online feed failed with "This does not look like a tar archive" once arm64
 * stopped blocking the release chain. This gate executes runCheck() offline with
 * an injected fetch seam and real stored-zip bytes, pinning:
 *   - zip central directory listing (no external `tar` dependency);
 *   - cp312 native modules pass, cp313 modules are rejected;
 *   - malformed / non-zip payloads fail with an explicit scan error;
 *   - sha256 mismatch is still detected.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";
import { ONLINE_FEED } from "./online-feed-config.mjs";
import { runCheck, zipEntryNames } from "./check-online-feed.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const script = readFileSync(join(root, "scripts/check-online-feed.mjs"), "utf8");
assert.ok(isGateWired(pkg, "test:online-feed-zip"), "test:online-feed-zip must run under npm test");
assert.ok(!script.includes("execFileSync"), "online feed gate must not shell out");
assert.ok(!script.includes('"tar"'), "online feed gate must not use tar on a zip");
assert.ok(script.includes("zipEntryNames(buf)"), "online feed gate must parse zip central directory");

/** Build a minimal stored (uncompressed) zip with the given entry names. */
function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const name of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

const goodZip = makeZip([
  "README.txt",
  "deps/_cffi_backend.cpython-312-darwin.so",
  "deps/win.cp312-win_amd64.pyd",
]);
const badZip = makeZip([
  "deps/_cffi_backend.cpython-312-darwin.so",
  "deps/stale.cp313-win_amd64.pyd",
]);
assert.deepEqual(zipEntryNames(goodZip), [
  "README.txt",
  "deps/_cffi_backend.cpython-312-darwin.so",
  "deps/win.cp312-win_amd64.pyd",
]);
assert.throws(() => zipEntryNames(Buffer.from("this is not a zip")), /非 zip 文件/);

const BASE = "https://feed.example.test";
const manifestUrl = `${BASE}/manifest.json`;
const allowHosts = ["feed.example.test"];
const expectedPackIds = ["test-pack"];
const sha256Of = (buf) => createHash("sha256").update(buf).digest("hex");

function fakeFetch(payloads) {
  return async (url) => {
    const target = String(url);
    const body = payloads[target];
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      url: target,
      text: async () => (Buffer.isBuffer(body) ? body.toString("utf8") : JSON.stringify(body)),
      arrayBuffer: async () => body,
    };
  };
}

async function checkZip(zipBuf, sha256 = sha256Of(zipBuf)) {
  const manifest = {
    schema: ONLINE_FEED.schema,
    entries: [],
    packs: [
      {
        packId: "test-pack",
        name: "Test Pack",
        version: "0.6.0",
        installUrl: `${BASE}/pack.zip`,
        sha256,
      },
    ],
  };
  return runCheck({
    manifestUrl,
    allowHosts,
    expectedPackIds,
    retries: 1,
    fetchImpl: fakeFetch({ [manifestUrl]: manifest, [`${BASE}/pack.zip`]: zipBuf }),
  });
}

const good = await checkZip(goodZip);
assert.deepEqual(good.failures, [], `valid cp312 zip must pass: ${good.failures.join("; ")}`);

const bad = await checkZip(badZip);
assert.equal(bad.ok, false, "cp313 native module must be rejected");
assert.ok(
  bad.failures.some((f) => f.includes("随包原生模块 ABI 不是 3.12") && f.includes("stale.cp313-win_amd64.pyd")),
  `expected ABI failure, got: ${bad.failures.join("; ")}`,
);

const broken = await checkZip(Buffer.from("not a zip at all"));
assert.equal(broken.ok, false, "non-zip payload must be rejected");
assert.ok(
  broken.failures.some((f) => f.includes("无法扫描 zip 原生 ABI")),
  `expected zip scan failure, got: ${broken.failures.join("; ")}`,
);

const wrongSha = await checkZip(goodZip, "0".repeat(64));
assert.ok(
  wrongSha.failures.includes("test-pack zip sha256 与清单不符"),
  "sha256 mismatch must still fail",
);

console.log("online-feed-zip checks OK (zip central directory, cp312/cp313 ABI, malformed zip, sha256).");
