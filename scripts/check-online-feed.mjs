// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 扩展 feed 发版门禁（联网校验「线上」那一份 manifest，而非本地 dogfood）。
 *
 * 为什么只在发版时跑、不进 npm test：这是网络检查。本地开发把 AppData 的
 * managed-dependency-feed.json 指到 127.0.0.1:8078 是刻意且合法的 dogfood 态；
 * 把联网检查塞进 npm test 只会让本地 / CI 变 flaky，且抓不到真正要防的东西——
 * 线上发布的清单里混进了本地主机、pack 漏传、sha 缺失。所以本脚本只在发版链
 * （release.yml 的 verify-online-feed job）里作为放行闸门运行。
 *
 * 校验项（对齐 Rust store.rs 的运行时不变量）：
 *   1) 线上 manifest 可达（跟随 302 到 OSS 签名直链）；
 *   2) schema 版本正确；
 *   3) entries[] / packs[] 必填字段齐全、sha256 为 64 位十六进制；
 *   4) allow-list 不变量：manifestUrl 与每条 assetUrl / installUrl（含回落）的 host
 *      都必须在 allowHosts 内；
 *   5) 禁本地：以上任何 URL 的 host 不得是 127.0.0.1 / localhost / ::1 等回环地址；
 *   6) 预期 pack 全部可安装（每个 expectedPackId 至少有一条 packs[]）；
 *   7) 抽包扫描原生模块 ABI：带 `cpXY` / `cpython-XY` 标签的 `.pyd` / `.so` 必须是 3.12。
 *
 * 用法：node scripts/check-online-feed.mjs
 *   覆盖目标（dry-run / 校验别的源）：AFM_ONLINE_FEED_URL=<url> 可临时替换 manifestUrl。
 *   调重试 / 超时：AFM_ONLINE_FEED_RETRIES=<n>，AFM_ONLINE_FEED_TIMEOUT_MS=<ms>。
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  ONLINE_FEED,
  hostOf,
  isHostAllowed,
  isLocalHost,
} from "./online-feed-config.mjs";

const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
const OFFICIAL_ABI = "3.12";

function nativeAbiTag(fileName) {
  const unix = fileName.match(/cpython-(\d)(\d+)/);
  if (unix) return `${unix[1]}.${unix[2]}`;
  const win = fileName.match(/cp(\d)(\d+)/);
  if (win) return `${win[1]}.${win[2]}`;
  return null;
}

/**
 * 读取 zip central directory 列出全部条目名（纯 Node，无外部命令依赖）。
 * 之所以不用 `tar -tf`：GNU tar 只对 tar 归档有效，对 pack.zip 必然报
 * "This does not look like a tar archive"，会把合法 feed 误判为失败。
 */
export function zipEntryNames(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error("非 zip 文件：内容过短");
  }
  const searchStart = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("非 zip 文件：找不到 End of Central Directory");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let offset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || offset === 0xffffffff) {
    throw new Error("暂不支持 zip64 格式的 pack zip");
  }
  if (offset + cdSize > buf.length) throw new Error("zip central directory 越界");
  const names = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("zip central directory 条目损坏");
    }
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    if (nameStart + nameLen + extraLen + commentLen > buf.length) {
      throw new Error("zip central directory 条目越界");
    }
    names.push(buf.toString("utf8", nameStart, nameStart + nameLen));
    offset = nameStart + nameLen + extraLen + commentLen;
  }
  return names;
}

export async function checkPackNativeAbi(pack, timeoutMs, out, fetchImpl = fetch) {
  const packId = pack?.packId ?? "?";
  const url = pack?.installUrl;
  if (typeof url !== "string" || url.trim() === "") return;
  let buf;
  try {
    const res = await fetchImpl(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(Math.max(timeoutMs, 60000)),
      headers: { "user-agent": "afm-release-gate/1" },
    });
    if (!res.ok) {
      out.add(`${packId} 安装包不可下载: HTTP ${res.status}`);
      return;
    }
    buf = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    out.add(`${packId} 安装包下载失败: ${err.message}`);
    return;
  }
  if (pack.sha256 && SHA256_HEX.test(pack.sha256)) {
    const sha = createHash("sha256").update(buf).digest("hex");
    if (sha !== pack.sha256.toLowerCase()) {
      out.add(`${packId} zip sha256 与清单不符`);
    }
  }
  try {
    for (const entry of zipEntryNames(buf)) {
      const base = entry.replace(/\\/g, "/").split("/").pop() ?? "";
      if (!base.endsWith(".pyd") && !base.endsWith(".so")) continue;
      const tag = nativeAbiTag(base);
      if (tag && tag !== OFFICIAL_ABI) {
        out.add(`${packId} 随包原生模块 ABI 不是 ${OFFICIAL_ABI}: ${base}`);
      }
    }
  } catch (err) {
    out.add(`${packId} 无法扫描 zip 原生 ABI: ${err.message}`);
  }
}

function collectFailures() {
  const failures = [];
  return {
    add(msg) {
      failures.push(msg);
    },
    get list() {
      return failures;
    },
  };
}

/** 校验单一 URL：host 必须在 allow-list、且禁止回环本地。命中即记录到 out。 */
function checkUrl(label, url, allowHosts, out) {
  if (typeof url !== "string" || url.trim() === "") return; // 回落字段可缺省，由必填校验另行处理
  let host;
  try {
    host = hostOf(url);
  } catch (err) {
    out.add(`${label}: ${err.message}`);
    return;
  }
  if (isLocalHost(url)) {
    out.add(`${label} 指向本地/回环主机 (${host})：线上清单禁止，否则用户装不到：${url}`);
    return;
  }
  if (!isHostAllowed(url, allowHosts)) {
    out.add(`${label} 主机不在 allow-list (${host})：${url}`);
  }
}

async function fetchManifest(url, { retries, timeoutMs, fetchImpl }) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": "afm-release-gate/1" },
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} ${res.statusText}`);
      } else {
        const text = await res.text();
        return { text, status: res.status, finalUrl: res.url };
      }
    } catch (err) {
      lastErr = err;
    }
    if (attempt < retries) {
      const backoff = attempt * 2000;
      console.log(`  第 ${attempt} 次失败（${lastErr.message}），${backoff}ms 后重试…`);
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw lastErr ?? new Error("fetch failed");
}

export async function runCheck({
  manifestUrl = ONLINE_FEED.manifestUrl,
  allowHosts = ONLINE_FEED.allowHosts,
  expectedPackIds = ONLINE_FEED.expectedPackIds,
  schema = ONLINE_FEED.schema,
  retries = Number(process.env.AFM_ONLINE_FEED_RETRIES ?? 5),
  timeoutMs = Number(process.env.AFM_ONLINE_FEED_TIMEOUT_MS ?? 20000),
  fetchImpl = fetch,
} = {}) {
  const out = collectFailures();

  // 0) 常量自身的自洽：URL 主机须在 allow-list 且非本地。
  if (!isHostAllowed(manifestUrl, allowHosts)) {
    out.add(`常量 manifestUrl 主机不在 allow-list：${manifestUrl}`);
  }
  if (isLocalHost(manifestUrl)) {
    out.add(`常量 manifestUrl 指向本地，发版门禁目标本身配错：${manifestUrl}`);
  }

  console.log("=== 扩展 feed 线上发版门禁 ===");
  console.log(`目标: ${manifestUrl}`);
  console.log(`allowHosts: ${allowHosts.join(", ")}`);

  // 1) 拉取。
  let fetched;
  try {
    fetched = await fetchManifest(manifestUrl, { retries, timeoutMs, fetchImpl });
  } catch (err) {
    out.add(`线上 manifest 不可达: ${err.message}`);
    return { ok: false, failures: out.list };
  }
  let reachedHost = "";
  try {
    reachedHost = hostOf(fetched.finalUrl);
  } catch {
    reachedHost = "(unparsed)";
  }
  console.log(`可达: HTTP ${fetched.status} → ${reachedHost}`);

  // 2) 解析。
  let manifest;
  try {
    manifest = JSON.parse(fetched.text);
  } catch (err) {
    out.add(`线上 manifest 非合法 JSON: ${err.message}`);
    return { ok: false, failures: out.list };
  }
  if (manifest.schema !== schema) {
    out.add(`schema=${manifest.schema}，期望 ${schema}`);
  }
  const entries = Array.isArray(manifest.entries) ? manifest.entries : [];
  const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
  if (packs.length === 0) out.add("packs[] 为空：线上商店无包可装");

  // 3) entries 必填字段 + sha。
  for (const [i, e] of entries.entries()) {
    const tag = `entries[${i}] (${e?.packId ?? "?"})`;
    if (!e || typeof e !== "object") {
      out.add(`${tag} 非对象`);
      continue;
    }
    for (const f of ["packId", "assetUrl", "sha256", "artifactVersion"]) {
      if (!String(e[f] ?? "").trim()) out.add(`${tag} 缺必填字段 ${f}`);
    }
    if (e.sha256 && !SHA256_HEX.test(e.sha256)) out.add(`${tag} sha256 非 64 位十六进制`);
    // 4/5) allow-list + 禁本地。
    checkUrl(`${tag}.assetUrl`, e.assetUrl, allowHosts, out);
    checkUrl(`${tag}.assetFallbackUrl`, e.assetFallbackUrl, allowHosts, out);
  }

  // 3) packs 必填字段 + sha。
  for (const [i, p] of packs.entries()) {
    const tag = `packs[${i}] (${p?.packId ?? "?"})`;
    if (!p || typeof p !== "object") {
      out.add(`${tag} 非对象`);
      continue;
    }
    for (const f of ["packId", "name", "version", "installUrl", "sha256"]) {
      if (!String(p[f] ?? "").trim()) out.add(`${tag} 缺必填字段 ${f}`);
    }
    if (p.sha256 && !SHA256_HEX.test(p.sha256)) out.add(`${tag} sha256 非 64 位十六进制`);
    checkUrl(`${tag}.installUrl`, p.installUrl, allowHosts, out);
    checkUrl(`${tag}.installFallbackUrl`, p.installFallbackUrl, allowHosts, out);
  }

  // 6) 预期 pack 齐全。
  const presentPackIds = new Set(packs.map((p) => p?.packId));
  for (const id of expectedPackIds) {
    if (!presentPackIds.has(id)) out.add(`线上 feed 缺预期 pack：${id}`);
  }

  // 7) 抽包扫描原生 ABI。结构项已失败时仍扫描，方便一次看全。
  for (const p of packs) {
    if (p && typeof p === "object") await checkPackNativeAbi(p, timeoutMs, out, fetchImpl);
  }

  return { ok: out.list.length === 0, failures: out.list, entries, packs };
}

// 仅在直接运行时执行（被 import 时不跑，便于单测/复用）。
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const manifestUrl = process.env.AFM_ONLINE_FEED_URL || ONLINE_FEED.manifestUrl;
  const result = await runCheck({ manifestUrl });
  console.log("");
  if (result.ok) {
    console.log(
      `PASS: 线上 feed 结构/allow-list/禁本地/原生 ABI 全部通过（entries=${result.entries.length}, packs=${result.packs.length}）`,
    );
    process.exit(0);
  }
  console.error(`FAIL: 线上 feed 校验未通过（${result.failures.length} 项）：`);
  for (const f of result.failures) console.error(`  - ${f}`);
  process.exit(1);
}
