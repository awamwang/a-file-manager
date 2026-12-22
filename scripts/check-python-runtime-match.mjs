// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 主程序共享 Python 与官方扩展随包 ABI 的匹配检查（ADR 0044）。
 *
 * 权威钉在 `scripts/python-runtime-pin.json`。升级 Python 时必须同一变更里改：
 * 钉文件、打包脚本、宿主候选、各官方 pack 的 engines.python、线上 ABI 门禁，
 * 并重建 packs 下的随包 deps。本脚本只比对，不改文件。
 *
 * 用法：node scripts/check-python-runtime-match.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

export function loadPythonRuntimePin(base = root) {
  const pin = JSON.parse(readFileSync(join(base, "scripts/python-runtime-pin.json"), "utf8"));
  assert.match(String(pin.sharedPython ?? ""), /^\d+\.\d+$/, "sharedPython 须为 major.minor");
  assert.equal(
    pin.enginesPython,
    `>=${pin.sharedPython},<4`,
    "enginesPython 必须与 sharedPython 同升：>=<shared>,<4",
  );
  return pin;
}

export function abiTagFromFileName(fileName) {
  const unix = fileName.match(/cpython-(\d)(\d+)/);
  if (unix) return `${unix[1]}.${unix[2]}`;
  const win = fileName.match(/cp(\d)(\d+)/);
  if (win) return `${win[1]}.${win[2]}`;
  return null;
}

function walkFiles(dir, out) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkFiles(path, out);
    else out.push(path);
  }
}

function fail(msg) {
  assert.fail(msg);
}

export function checkPythonRuntimeMatch({ base = root, scanLocalDeps = true } = {}) {
  const pin = loadPythonRuntimePin(base);
  const shared = pin.sharedPython;
  const abi = `cp${shared.replace(".", "")}`;
  const [major, minor] = shared.split(".");

  const builder = readFileSync(join(base, "scripts/build_pack_feed.py"), "utf8");
  const builderPin = builder.match(/AFM_DEPS_PYTHON\s*=\s*"(\d+\.\d+)"/);
  if (!builderPin) fail("build_pack_feed.py 缺少 AFM_DEPS_PYTHON");
  if (builderPin[1] !== shared) {
    fail(`打包脚本 AFM_DEPS_PYTHON=${builderPin[1]}，与钉 ${shared} 不一致`);
  }

  const windows = readFileSync(join(base, "src-tauri/src/platform/windows.rs"), "utf8");
  if (!windows.includes(`["python", "find", "${shared}"]`)) {
    fail(`windows.rs 未按钉版本查找 uv Python ${shared}`);
  }
  if (!windows.includes(`cpython-${shared}-`)) {
    fail(`windows.rs 未扫描 uv 安装目录 cpython-${shared}-`);
  }

  const online = readFileSync(join(base, "scripts/check-online-feed.mjs"), "utf8");
  const onlinePin = online.match(/const OFFICIAL_ABI = "(\d+\.\d+)"/);
  if (!onlinePin) fail("check-online-feed.mjs 缺少 OFFICIAL_ABI");
  if (onlinePin[1] !== shared) {
    fail(`线上 ABI 门禁 OFFICIAL_ABI=${onlinePin[1]}，与钉 ${shared} 不一致`);
  }

  const adr = readFileSync(join(base, "docs/adr/0044-pack-python-abi-and-runtime-matching.md"), "utf8");
  if (!adr.includes(abi) || !adr.includes(shared)) {
    fail(`ADR 0044 未同时写明共享版本 ${shared} 与 ABI ${abi}`);
  }

  const agents = readFileSync(join(base, "AGENTS.md"), "utf8");
  if (!agents.includes("scripts/python-runtime-pin.json") || !agents.includes("check-python-runtime-match.mjs")) {
    fail("AGENTS.md 必须指向 Python 钉文件与匹配检查脚本");
  }

  for (const dir of ["file-gateway", "knowledge", "tool-runtime", "ditto"]) {
    const pack = JSON.parse(readFileSync(join(base, "packs", dir, "pack.json"), "utf8"));
    if (pack.engines?.python !== pin.enginesPython) {
      fail(`packs/${dir}/pack.json engines.python=${pack.engines?.python}，期望 ${pin.enginesPython}`);
    }
  }

  if (scanLocalDeps) {
    for (const dir of ["file-gateway", "knowledge", "tool-runtime", "ditto"]) {
      const depsDir = join(base, "packs", dir, "deps");
      if (!existsSync(depsDir)) continue;
      const files = [];
      walkFiles(depsDir, files);
      for (const file of files) {
        if (!file.endsWith(".pyd") && !file.endsWith(".so")) continue;
        const tag = abiTagFromFileName(file.split(/[/\\]/).pop());
        if (tag && tag !== shared) {
          fail(`packs/${dir}/deps 原生模块 ABI 是 ${tag}，钉版本是 ${shared}: ${file}`);
        }
      }
    }
  }

  return { sharedPython: shared, enginesPython: pin.enginesPython, abi, major, minor };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const result = checkPythonRuntimeMatch();
  console.log(
    `python-runtime-match OK (shared=${result.sharedPython}, engines=${result.enginesPython}, abi=${result.abi})`,
  );
}
