// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 把发布资产推到阿里云 OSS 的国内镜像（ADR 0035）。
 *
 * 为什么不调 ossutil：CI 里装一个版本会漂移的二进制，比 60 行签名代码更容易坏，
 * 而且签名算法能在这里被单测钉死。这里用 OSS V1 签名（PUT/HEAD/DELETE 共用）。
 *
 * 对象键：`releases/{productId}/{version}/{fileName}`——与站点 `upload-release.mjs`
 * 以及 download-api 的 `/updates/{productId}/url?key=` 前缀校验保持一致，三方共用一个目录约定。
 *
 * Usage:
 *   node scripts/publish-oss-release.mjs --version 0.4.0 --dir dist/release
 *   node scripts/publish-oss-release.mjs --version 0.4.0 --files a.exe --dry-run
 *
 * 环境变量：OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_BUCKET / OSS_ENDPOINT
 * （已在进程环境里的优先；缺的自动从仓库根 `.env.local`（gitignored）补齐，模板见 `.env.example`）
 */
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { request } from "node:https";
import { pathToFileURL } from "node:url";
import { repoRoot, releaseDistDir } from "./release-assets.mjs";

export const PRODUCT_ID = "a-file-manager";
export const OSS_PATH_PREFIX = "releases";

/** 与 download-api 的 isAllowedPackageKey 同形：同一份目录约定，两处不能漂。 */
export function objectKeyFor(productId, version, fileName) {
  return `${OSS_PATH_PREFIX}/${productId}/${version}/${fileName}`;
}

/**
 * OSS V1 签名的待签字符串：`VERB\nContent-MD5\nContent-Type\nDate\nCanonicalizedResource`
 * 无 x-oss-* 头时 CanonicalizedOSSHeaders 为空，直接接资源路径。
 */
export function stringToSign({ method, bucket, key, date, contentType = "", contentMd5 = "" }) {
  return [method.toUpperCase(), contentMd5, contentType, date, `/${bucket}/${key}`].join("\n");
}

export function ossAuthorization({
  method,
  bucket,
  key,
  date,
  contentType = "",
  contentMd5 = "",
  accessKeyId,
  accessKeySecret,
}) {
  const signature = createHmac("sha1", accessKeySecret)
    .update(stringToSign({ method, bucket, key, date, contentType, contentMd5 }))
    .digest("base64");
  return `OSS ${accessKeyId}:${signature}`;
}

export function endpointHost(endpoint) {
  return String(endpoint).replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function objectUrl({ bucket, endpoint, key }) {
  return `https://${bucket}.${endpointHost(endpoint)}/${key
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")}`;
}

export function contentTypeFor(fileName) {
  if (fileName.endsWith(".json")) return "application/json; charset=utf-8";
  if (fileName.endsWith(".minisig")) return "text/plain; charset=utf-8";
  if (fileName.endsWith(".zip")) return "application/zip";
  if (fileName.endsWith(".exe")) return "application/octet-stream";
  if (fileName.endsWith(".dmg")) return "application/x-apple-diskimage";
  return "application/octet-stream";
}

function httpRequest({ method, url, headers, body, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("timeout", () => req.destroy(new Error("OSS 请求超时")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 解析 KEY=VALUE 形式的 .env 文本（忽略空行/注释，支持 export 前缀与成对引号；值可含空格）。 */
export function parseEnvFile(content) {
  const out = {};
  for (const rawLine of String(content ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

/** 用仓库根 `.env.local`（gitignored）补齐尚未设置的环境变量；返回实际载入的键名。 */
export function loadLocalEnvFile(filePath = join(repoRoot(), ".env.local")) {
  if (!existsSync(filePath)) return [];
  const parsed = parseEnvFile(readFileSync(filePath, "utf8"));
  const loaded = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (!value) continue;
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}

export function readCreds() {
  const creds = {
    accessKeyId: process.env.OSS_ACCESS_KEY_ID?.trim() || "",
    accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET?.trim() || "",
    bucket: process.env.OSS_BUCKET?.trim() || "",
    endpoint: process.env.OSS_ENDPOINT?.trim() || "",
  };
  const missing = Object.entries(creds)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(`缺少 OSS 环境变量: ${missing.join(", ")}（见 ADR 0035 的凭据说明）`);
  }
  return creds;
}

/** 直传一个文件对象；返回 { key, url, status }。 */
export async function putObject({ creds, key, filePath, dryRun = false, timeoutMs = 60_000 }) {
  const body = readFileSync(filePath);
  const contentType = contentTypeFor(key);
  const date = new Date().toUTCString();
  const url = objectUrl({ bucket: creds.bucket, endpoint: creds.endpoint, key });
  const headers = {
    Date: date,
    "Content-Type": contentType,
    "Content-Length": String(body.length),
    Authorization: ossAuthorization({
      method: "PUT",
      bucket: creds.bucket,
      key,
      date,
      contentType,
      accessKeyId: creds.accessKeyId,
      accessKeySecret: creds.accessKeySecret,
    }),
  };
  if (dryRun) return { key, url, status: 0, dryRun: true };

  const res = await httpRequest({ method: "PUT", url, headers, body, timeoutMs });
  if (res.status !== 200) {
    throw new Error(`PUT ${key} 失败: ${res.status} ${res.body.slice(0, 300)}`);
  }
  return { key, url, status: res.status };
}

/** HEAD 校验：拿到对象长度即证明「已落地且可被签名路由读到」。 */
export async function headObject({ creds, key }) {
  const date = new Date().toUTCString();
  const url = objectUrl({ bucket: creds.bucket, endpoint: creds.endpoint, key });
  const res = await httpRequest({
    method: "HEAD",
    url,
    headers: {
      Date: date,
      Authorization: ossAuthorization({
        method: "HEAD",
        bucket: creds.bucket,
        key,
        date,
        accessKeyId: creds.accessKeyId,
        accessKeySecret: creds.accessKeySecret,
      }),
    },
  });
  return {
    status: res.status,
    size: Number(res.headers["content-length"] ?? 0),
    etag: String(res.headers.etag ?? "").replace(/"/g, ""),
  };
}

/** 删除一个对象（回归测试/回收用）。 */
export async function deleteObject({ creds, key }) {
  const date = new Date().toUTCString();
  const url = objectUrl({ bucket: creds.bucket, endpoint: creds.endpoint, key });
  const res = await httpRequest({
    method: "DELETE",
    url,
    headers: {
      Date: date,
      Authorization: ossAuthorization({
        method: "DELETE",
        bucket: creds.bucket,
        key,
        date,
        accessKeyId: creds.accessKeyId,
        accessKeySecret: creds.accessKeySecret,
      }),
    },
  });
  return { status: res.status, body: res.body };
}

/** 本地哈希，用来和 HEAD 回来的 ETag 对齐（单段上传的 ETag = MD5）。 */
export function md5Of(filePath) {
  return createHash("md5").update(readFileSync(filePath)).digest("hex");
}

function parseArgs(argv) {
  const out = { version: null, dir: null, files: [], dryRun: false, verify: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--no-verify") out.verify = false;
    else if (a === "--version" || a === "-v") out.version = argv[++i];
    else if (a === "--dir") out.dir = argv[++i];
    else if (a === "--file") out.files.push(argv[++i]);
    else if (!a.startsWith("-") && !out.version) out.version = a;
    else if (a.startsWith("-")) throw new Error(`未知参数: ${a}`);
  }
  return out;
}

async function main() {
  const envLoaded = loadLocalEnvFile();
  if (envLoaded.length) {
    console.log(`[env] 已从 .env.local 补齐 ${envLoaded.length} 个环境变量`);
  }
  const opts = parseArgs(process.argv.slice(2));
  const version = String(opts.version || "").replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`--version 需要 x.y.z（或带预发布后缀），收到: ${opts.version}`);
  }
  const dir = opts.dir ? opts.dir : releaseDistDir();
  const filePaths = (opts.files.length > 0 ? opts.files : [
    join(dir, `A.File.Manager_${version}_x64-setup.exe`),
    join(dir, `A.File.Manager_${version}_x64-lite-setup.exe`),
    join(dir, "latest.json"),
    join(dir, "latest.json.minisig"),
  ]).map((p) => (opts.files.length > 0 ? p : p));

  const existing = filePaths.filter((p) => existsSync(p));
  const missing = filePaths.filter((p) => !existsSync(p));
  if (existing.length === 0) {
    throw new Error(`没有任何可上传的资产（目录 ${dir}），先跑 npm run build:release-artifacts`);
  }
  if (missing.length > 0) {
    console.warn(`[oss] 跳过不存在的资产: ${missing.map((p) => basename(p)).join(", ")}`);
  }

  const creds = readCreds();
  console.log(`[oss] bucket=${creds.bucket} endpoint=${endpointHost(creds.endpoint)} prefix=releases/${PRODUCT_ID}/${version}/`);

  for (const filePath of existing) {
    const name = basename(filePath);
    // 清单要写两份：版本目录下留一份存档，另外覆盖一份**不带版本号**的别名键。
    // 客户端问的是「最新」，它不可能先知道版本号；`download-api` 读的就是别名键。
    const keys = [objectKeyFor(PRODUCT_ID, version, name)];
    const aliasKey = aliasKeyFor(name);
    if (aliasKey) keys.push(aliasKey);

    for (const key of keys) {
      const result = await putObject({ creds, key, filePath, dryRun: opts.dryRun });
      if (opts.dryRun) {
        console.log(`[dry-run] PUT ${result.url}`);
        continue;
      }
      console.log(`↑ ${name} → ${key}`);
      if (opts.verify) await verifyUpload(creds, key, filePath);
    }
  }
  console.log("[oss] 完成");
}

/** 清单类资产的不带版本号别名键（`releases/{product}/latest.json`），其余资产无别名。 */
export function aliasKeyFor(fileName) {
  return /^latest(-beta)?\.json(\.minisig)?$/.test(fileName)
    ? `${OSS_PATH_PREFIX}/${PRODUCT_ID}/${fileName}`
    : null;
}

export function verifyUpload(creds, key, filePath) {
  return headObject({ creds, key }).then((head) => {
    const localMd5 = md5Of(filePath);
    if (head.status !== 200) throw new Error(`${key} 上传后 HEAD 返回 ${head.status}`);
    if (head.size !== statSync(filePath).size) {
      throw new Error(`${key} 大小不一致: 远端 ${head.size} / 本地 ${statSync(filePath).size}`);
    }
    // ETag 是 MD5 的十六进制；远端可能返回分段上传形态，仅在不符时提示不阻断
    if (head.etag && !head.etag.includes("-") && head.etag.toLowerCase() !== localMd5) {
      throw new Error(`${key} MD5 不一致: 远端 ${head.etag} / 本地 ${localMd5}`);
    }
    console.log(`  ✓ 校验通过 (${head.size} bytes)`);
  });
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
