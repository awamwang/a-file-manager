// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 随包依赖 ABI 回归门禁：Python sidecar 由 AFM 共享 Python 3.12 执行，
 * pack/deps 里的 .pyd 必须同版本；构建脚本不得回退到 sys.executable/pip。
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPythonRuntimeMatch, loadPythonRuntimePin } from "./check-python-runtime-match.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const pin = loadPythonRuntimePin(root);

const builder = read("scripts/build_pack_feed.py");
for (const needle of [
  `AFM_DEPS_PYTHON = "${pin.sharedPython}"`,
  "def resolve_deps_python(",
  "def verify_deps_abi(",
  '"uv", "pip", "install"',
  '"--target", str(deps)',
  "UV_PLATFORM_FOR_PIP_TAG",
]) {
  assert.ok(builder.includes(needle), `build_pack_feed.py 缺少 ${needle}`);
}

// 不能再用当前解释器作为默认依赖解释器：构建机常是 3.14，会产出 cp314 的 pyd。
assert.ok(
  !/--deps-python", default="",\s*\n\s*help="[^"]*current python/.test(builder),
  "deps-python 不得默认 sys.executable（构建机 ABI 会污染 pack）",
);
assert.ok(
  !/install_deps_into\([\s\S]{0,200}getattr\(args, "deps_python", ""\) or sys\.executable/.test(builder),
  "pack-src --with-deps 不得回退到 sys.executable",
);

// 发布入口没有显式 --deps-python 时也必须由 builder 自己解析到 3.12。
const publish = read("scripts/publish-online-feed.mjs");
assert.ok(
  !publish.includes('"--deps-python"'),
  "publish-online-feed.mjs 不需要自己指定解释器：builder 统一解析 3.12",
);

// 运行期的 shared python 也必须是 3.12；两侧版本漂移同样会崩。
const pack = JSON.parse(read("packs/tool-runtime/pack.json"));
assert.equal(pack.engines.python, pin.enginesPython, "tool-runtime pack 声明的 Python 版本");

const depsRs = read("src-tauri/src/extension_host/deps.rs");
for (const needle of [
  "fn parse_native_abi_tag",
  "fn bundled_native_abi",
  "fn resolve_pack_python",
  "bundled deps require CPython",
]) {
  assert.ok(depsRs.includes(needle), `deps.rs 缺少 ${needle}（ADR 0044 运行期 ABI 匹配）`);
}

assert.ok(
  read("src-tauri/src/tool_runtime/sidecar.rs").includes("resolve_pack_python"),
  "sidecar 必须按包解析解释器，不能只退回 platform::python_command",
);
assert.ok(
  read("src-tauri/src/platform/windows.rs").includes("fn python_commands"),
  "Windows 必须提供 python_commands，才能在 PATH python=3.14 时找到 3.12",
);
assert.ok(
  read("docs/adr/0044-pack-python-abi-and-runtime-matching.md").includes("cp312"),
  "ADR 0044 必须锁定官方随包 ABI",
);

/** 本地已生成的随包依赖（gitignore）：有则必须是 cp312，没有则跳过（CI 无 deps）。 */
function walkFiles(dir, out) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkFiles(path, out);
    else out.push(path);
  }
}

function abiTag(fileName) {
  const unix = fileName.match(/cpython-(\d)(\d+)/);
  if (unix) return `${unix[1]}.${unix[2]}`;
  const win = fileName.match(/cp(\d)(\d+)/);
  if (win) return `${win[1]}.${win[2]}`;
  return null;
}

for (const packId of ["tool-runtime", "file-gateway", "knowledge", "ditto"]) {
  const depsDir = join(root, "packs", packId, "deps");
  if (!existsSync(depsDir)) continue;
  const files = [];
  walkFiles(depsDir, files);
  const natives = files.filter((p) => p.endsWith(".pyd") || p.endsWith(".so"));
  for (const file of natives) {
    const tag = abiTag(file.split(/[/\\]/).pop());
    if (tag && tag !== pin.sharedPython) {
      assert.fail(`${packId} 随包原生模块 ABI 不是 ${pin.sharedPython}: ${file} (cp${tag.replace(".", "")})`);
    }
  }
}

assert.ok(
  read("scripts/check-online-feed.mjs").includes("checkPackNativeAbi"),
  "发版门禁必须抽包扫描线上 zip 的原生 ABI",
);

checkPythonRuntimeMatch({ base: root });
