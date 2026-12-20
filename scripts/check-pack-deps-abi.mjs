// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 随包依赖 ABI 回归门禁：Python sidecar 由 AFM 共享 Python 3.12 执行，
 * pack/deps 里的 .pyd 必须同版本；构建脚本不得回退到 sys.executable/pip。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const builder = read("scripts/build_pack_feed.py");
for (const needle of [
  'AFM_DEPS_PYTHON = "3.12"',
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
assert.equal(pack.engines.python, ">=3.12,<4", "tool-runtime pack 声明的 Python 版本");
