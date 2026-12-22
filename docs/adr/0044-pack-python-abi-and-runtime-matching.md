# Pack 的 Python ABI 与运行期匹配

官方扩展以源码 + 随包依赖分发。`engines.python` 只声明源码能跑的语言范围；带原生扩展的 wheel（`.pyd` / `.so`）还绑定 CPython ABI。二者必须分开判定，否则会出现「版本范围满足、服务却起不来」。

**Status**: accepted

## Context

- ADR 0022 / 0037 把共享运行时目标定为 **Python 3.12**，pack 清单写 `engines.python: ">=3.12,<4"`。
- 2026-12-20 打包脚本已改为用 3.12 装随包依赖，并在装完后校验 `.pyd` 标签。
- 线上 feed 仍可能残留构建机 Python 3.14 的 `cp314` 原生模块；AFM 实际执行 sidecar 的是 3.12，导入即崩。本机 `packs/*/deps` 必须用 3.12 重建后才与运行时对齐。
- 运行期 sidecar 取的是 `platform::python_command()`，Windows 上就是 PATH 里的裸 `python`，既不按 `engines.python` 筛选，也不核对随包 ABI。
- 扩展会装到其它机器：那台机器可能有 3.12、只有更新的 3.13/3.14、只有过旧的 3.11、或根本没有 Python。

## Decision

1. **官方随包 ABI 钉死 CPython 3.12（`cp312`）。** 有 `requirements*.txt` 的官方包必须用 3.12 生成 `deps/`；构建结束扫描带 `cpXY` 标签的原生模块，混入其它 ABI 即失败。纯 Python 包（knowledge / ditto）无此约束。
2. **`engines.python` 仍是源码范围，不是 ABI。** 官方包继续声明 `>=3.12,<4`，表示 3.12 及以上的 3.x 可以跑扩展源码。
3. **运行期按包匹配解释器，顺序固定：**
   1. 已有 `<pack>/.venv` → 用 venv（本机现装依赖，不再把随包 `deps` 加进 `PYTHONPATH`）。
   2. 否则在平台候选里找**同时满足** `engines.python` **且**匹配随包原生 ABI 的解释器 → 用它 + 随包 `deps`（离线主路径）。
   3. 若存在满足 `engines.python` 的解释器，但 ABI 对不上，且包内有 requirements → 用该解释器建 `.venv` 并 `pip install -r`（其它环境的兜底，首次需要网络）。
   4. ABI 不匹配且没有 requirements → 拒绝启动，错误写明随包 ABI 与当前解释器版本。
   5. 没有任何解释器满足 `engines.python`（过旧、缺失）→ 拒绝启动，说明需要共享运行时。自装 provisioning 仍按 ADR 0037 留白，不静默降级。
4. **带标签的随包原生模块不得与解释器错配。** 宿主不得把 `cp312` 的 `.pyd` 交给 3.14，也不得把 `cp314` 的交给 3.12。

## Consequences

- 本机 / 线上官方包在「目标环境有 3.12」时离线可跑。
- 目标环境只有 3.13+ 时，源码范围满足，但官方随包 wheel 不能直接用；有 requirements 则本机重建 venv，否则明确失败。
- 目标环境 Python 不满足 `engines.python` 时，安装可以完成，启用/拉起必须失败并给出原因。
- 门禁：打包脚本 ABI 校验、本地 `packs/*/deps`（若存在）扫描、线上 feed 抽包扫描原生标签、cargo 覆盖 ABI 探测 / 匹配 / 错配兜底。
