// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pack requirements 文件编码门禁（ADR 0025 baseline）。
 *
 * pip 读 requirements 时（`pip/_internal/utils/encoding.py::auto_decode`）：
 * 无 BOM 且前两行无 PEP 263 `coding[:=]` 声明的文件按**系统区域**解码 ——
 * 中文 Windows 上是 cp936/GBK，含 UTF-8 注释的 requirements 直接
 * `UnicodeDecodeError: 'gbk' codec can't decode ...`，venv 供给失败
 * （`extension_host::deps` 已同时给 pip 子进程注入 `PYTHONUTF8=1` 兜底）。
 *
 * 本门禁静态钉住包内容的自描述性：非 ASCII 的 requirements* 必须带
 * BOM 或 PEP 263 声明，使任意区域设置上的 pip（含旧版 App）都能解码。
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BOMS = [
  [Buffer.from([0xef, 0xbb, 0xbf]), "utf-8"],
  [Buffer.from([0xff, 0xfe]), "utf-16-le"],
  [Buffer.from([0xfe, 0xff]), "utf-16-be"],
  [Buffer.from([0xff, 0xfe, 0x00, 0x00]), "utf-32-le"],
  [Buffer.from([0x00, 0x00, 0xfe, 0xff]), "utf-32-be"],
];

const packDirs = readdirSync(join(root, "packs"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
const upstreamDirs = readdirSync(join(root, "upstream"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
const candidates = [
  // pack 目录里的依赖声明（pack-src 打包中间态，gitignore，本地/打包期存在）
  ...packDirs.flatMap((pack) =>
    ["requirements.txt", "requirements.lock"].map((name) => join(root, "packs", pack, name)),
  ),
  // 上游子模块里的依赖声明（pack_src 的 copy 来源，线上包的真正源头；CI 递归检出）
  ...upstreamDirs.flatMap((repo) =>
    ["requirements.txt", "requirements.lock"].map((name) => join(root, "upstream", repo, name)),
  ),
];
const files = candidates.filter((p) => existsSync(p));
assert.ok(
  files.length > 0,
  `no requirements* found under packs/ or upstream/ — gate lost its targets (submodules checked out?)`,
);

for (const file of files) {
  const raw = readFileSync(file);
  const isAsciiOnly = raw.every((b) => b <= 0x7f);
  if (isAsciiOnly) {
    continue;
  }
  const hasBom = BOMS.some(([bom]) => raw.subarray(0, bom.length).equals(bom));
  const firstTwoLines = raw.toString("latin1").split(/\r?\n/).slice(0, 2);
  const hasCodingCookie = firstTwoLines.some(
    (line) => line.startsWith("#") && /coding[:=]\s*[-\w.]+/.test(line),
  );
  assert.ok(
    hasBom || hasCodingCookie,
    `${file} contains non-ASCII bytes but no BOM / PEP 263 coding cookie in the first two lines — pip on a cp936 locale (zh-CN Windows) will fail with UnicodeDecodeError; add "# -*- coding: utf-8 -*-" as line 1 or strip to ASCII`,
  );
}

console.log(
  `check-pack-requirements-encoding: ok (${files.length} files across ${packDirs.length} packs + ${upstreamDirs.length} upstream repos)`,
);
