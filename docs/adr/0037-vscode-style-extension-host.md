<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# VS Code 式扩展宿主：脚本型插件 + Webview + 钩子订阅

把 AFM 的「扩展」从单一 Feature Pack 升级为 VS Code 式三段式模型：清单声明贡献点、独立 Extension Host 进程运行插件代码、宿主 API 经 RPC 代理回主线程执行。插件包内是代码 + 配置而非预构建可执行文件；运行时优先平台 Python、不满足时 AFM 自装兜底；插件声明版本与权限，显式适配。

**Status**: accepted（第一期已落并在 master：清单 v2 + 世代判别 + 插件进程/JSON-RPC + 钩子分发 + Webview 宿主 + 三扩展改源码分发；未落地的部分见「实现状态」）

**Supersedes**: ADR 0012「不建进程内任意热加载插件 OS」的前提被本决策替换——本决策引入独立进程 Extension Host（非进程内热加载），但明确仍不把插件代码放进 AFM 主进程。ADR 0022「一个 pack = UI 贡献 + 后端 onefile sidecar」的分发形态对旧 pack 仍有效，新模型下的服务型插件改为源码 + 配置分发。

## Context

现状（截至 ADR 0036）：

- 能力扩展唯一单元是 Feature Pack：`pack.json` 清单 + 可选 sidecar，`apiVersion=feature-pack.1`，由 ExtensionHost 管理安装/启停；贡献点仅 7 类（sideNav / routes / commands / sidecars / config / search / extensionsSections）。
- UI 只能声明式贡献：`entry` 必须是宿主静态表 `builtinEntries` 中的两个内置组件（`builtin:tool-runtime` / `builtin:knowledge`）；不能加载 pack 自带 UI 代码，无 webview / 动态 import。
- 请求路由：`network` 权限未在生产代码生效；pack 无法声明 URL 由 AFM 代发请求；三个能力后端（tool-manager / file-gateway / knowledge）跑在独立进程，经 HTTP/MCP 与 AFM 通信。
- 运行时：`SidecarRuntime::shared(python|node)` 目前取 `platform::python_command()` / `node_command()`——Windows 返回 `"python"`、macOS 返回 `"python3"`，都是走 PATH 的裸字符串，**没有版本自检**。ADR 0022 记录共享 venv 不可 zip 分发（路径写死不可重定位），AFM 自装共享环境尚未接线。

用户目标：

1. 扩展能在特定位置添加 UI（自己的页面 + 扩展设置页），页面用 Webview 隔离实现。
2. 扩展能调用钩子执行代码：宿主定义事件点、插件订阅；按钮点击触发插件代码，插件代码内可注册钩子。
3. 现有的三种扩展（Feature Pack / AI Add-on / Open tools）按新宿主能力重构；**不向后兼容**——AFM 升级后检测旧扩展、引导重装。
4. 分发通道不变（zip / feed），但包内从预构建 exe 变为代码 + 配置。
5. 运行时依然提供共享 Python 环境，反向要求扩展版本适配：优先用平台 Python 并做版本自检，不满足时 AFM 自装兜底。
6. 安全边界：插件在清单中显式声明权限，安装时用户确认。

## VS Code 架构参照（查证来源）

VS Code 官方文档确认的三段式：

- **声明**：扩展清单 `package.json` 的 `contributes`（贡献点）、`activationEvents`（激活时机）、`engines.vscode`（最低 API 版本）。声明不等于执行代码。
- **执行**：Extension Host 是独立 Node.js 进程（本地 / web / remote 三种配置），一对多承载插件；调用扩展的 `activate()`，向插件注入 `vscode` API 对象；插件不能直接操作 DOM。
- **代理**：主线程 / Renderer 真正持有 UI 与文件系统；插件调用 `vscode.*` 经双向 RPC（`$` 前缀方法、MainThread/ExtHost 双向 Shape 接口）代理到主线程执行；每个扩展有独立 API 实例与适当访问控制。
- **稳定性**：官方明确 Extension Host 的目的是阻止扩展影响启动性能、拖慢 UI、直接修改 UI；插件通过激活事件惰性加载。

关键澄清：插件「跑在宿主环境里」是**插件作者视角**——宿主注入 API，调用经 RPC 代理；插件代码实际运行在独立进程，**不在** UI 主进程内执行。

参考：`https://code.visualstudio.com/api/get-started/extension-anatomy`、`https://code.visualstudio.com/api/advanced-topics/extension-host`。

## Decision

### 1. 进程与执行模型（VS Code 模式）

- **不把插件代码放进 AFM 主进程**。引入一个独立的 **Extension Host 进程**，用共享 Python 运行时启动，承载所有脚本型插件。
- 宿主向插件注入 `afm` API 对象；插件调用经 RPC 代理回 AFM 主线程执行（UI 操作、文件操作、设置读写）。每个插件一个 API 实例。
- 插件通过 `activate()` / `deactivate()` 生命周期函数接入；由激活事件惰性加载。
- **服务型插件**（现有三个：tool-manager / file-gateway / knowledge）继续跑自己的独立服务进程（HTTP/MCP），不在 Extension Host 内执行。它们由「服务型」清单档位声明，Extension Host 负责统一拉起/钩子协议，但业务代码在独立进程。
- 于是进程模型是**混合制**：所有脚本型插件共享一个 Extension Host；服务型插件各自独立进程；纯 UI 插件不额外起进程。

### 2. 扩展清单（声明）

新清单扩展现有 `pack.json`，新增字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `apiVersion` | string | 升到 `afm-extension.1` |
| `extensionKind` | `script` \| `service` \| `ui-only` | 执行位置档位：脚本型进 Extension Host；服务型另起进程；纯 UI 型无进程 |
| `engines` | object | `afm`（最低宿主 API 版本）、`python`（所需 Python 版本范围） |
| `permissions` | string[] | 显式声明：`filesystem.read` / `filesystem.write` / `network` / `commands` / `ui.webview` 等；安装时用户确认 |
| `contributes` | object | 沿用 7 类，新增 `webviews`、`settings`、`hooks` |
| `activationEvents` | string[] | 如 `onCommand:x`、`onView:x`、`onStartup` |
| `main` | string | 脚本入口（`.py`），仅 script / service 档必填 |

`contributes.webviews[]`：`{ id, title, entry, where }`，`entry` 指向包内 Webview 资源，`where` 限定插入位置——**仅扩展自己的页面 + 扩展设置页**。

`contributes.hooks[]`：`{ event, handler }`，`event` 必须是宿主定义的事件点；第一期开放**完整生命周期**：启动/退出、文件操作前后、项目切换、侧栏/命令调用、UI 按钮点击、页面加载。插件代码内可经 `afm.hooks.register(name, fn)` 注册自定义钩子供其他插件调用（命名空间隔离由宿主维护）。

### 3. UI 模型

- 扩展页面用 **Webview 隔离页**（插件自带 HTML/JS/CSS），通过 `postMessage` 与 Extension Host 通信，再由 Extension Host 经 RPC 调宿主 API。
- Webview 必须配置 CSP，禁止内联脚本；仅宿主白名单来源可加载。
- 扩展设置页可用同一 Webview 机制，也可用宿主 schema 渲染（表单类配置优先后者）。

### 4. 运行时与版本适配

- **优先平台 Python**：按候选列表探测解释器，满足插件 `engines.python` 则可用。随包原生模块的 ABI 匹配见 [ADR 0044](./0044-pack-python-abi-and-runtime-matching.md)：`engines.python` 是源码范围，不是 wheel ABI。
- **扩展依赖装进每扩展独立 venv**（`<pack>/.venv`）：共享解释器只提供「能跑 Python」这一层，
  第三方依赖按包隔离。理由是三个 `service` 包依赖树各不相同，混装一份 3.12 会版本冲突，
  卸载也污染全局；放在 pack 目录内则随升级重建，不留孤儿环境。
- **不满足则 AFM 自装**：版本不符或平台无 Python 时，AFM 按 ADR 0022 的 provisioning 路径装一份固定版本的可重定位 Python（embeddable-python + wheels），Extension Host 用它启动。
- 插件声明 `engines.afm` / `engines.python`：不兼容时——未安装则**拒绝安装**；已安装则**提示升级插件版本**，升级后仍不兼容则**报错**并禁用。
- 与现有 `SidecarRuntime` 的 `self`/`shared` 档兼容：服务型插件可继续用自带运行时或共享运行时。

### 5. 分发

- 分发通道不变：本机 zip/目录 + AFM 自有 feed；feed 清单加 `kind` 与 `engines` 元数据。
- 包内从 PyInstaller onefile 改为**源码 + 配置**：脚本型插件是 `.py` + 清单 + Webview 资源；服务型插件是源码 + 依赖声明 + 配置（不再打 exe）。
- 安装/启停/权限校验仍由 ExtensionHost 负责；装后默认 Installed，启用才加载。

### 6. 迁移（不向后兼容）

- AFM 升级后扫描已装旧扩展（feature-pack.1 / AI Add-on / Open tools），标记不兼容。
- 引导用户重装：展示「旧扩展不兼容 → 升级到新版扩展」提示，不给旧扩展静默续命。
- 三种旧扩展按新模型重构：Feature Pack → script/service/ui-only 档；AI Add-on（Skills/MCP）→ 新宿主下的配置分发能力；Open tools → 声明式 contribution。

### 7. 安全

- 插件在清单显式声明权限，安装时用户确认；宿主 API 实例按权限裁剪。
- Webview 隔离 + CSP + postMessage 白名单。
- Extension Host 是故障隔离边界，插件崩溃不影响 UI；但按 VS Code 官方口径，它**不是针对恶意插件的完整安全沙箱**——权限声明是第一道闸，不是绝对隔离。

## Consequences

- ADR 0012 的「不建插件 OS」被部分推翻：引入独立 Extension Host，但坚持不在主进程加载插件代码。
- ADR 0022 的「一个 pack = UI + onefile sidecar」分发形态对服务型插件不再适用；其共享运行时优先级与 feed 机制继续复用。
- 需要新增：Extension Host 进程管理、RPC 协议、`afm` API 注入层、Webview 宿主、清单 v2 迁移、版本自检与自装 provisioning。
- 每个用户-可见行为按 ADR 0025 配 baseline test（cargo 真实执行 + FE 纯单元 + 静态门禁）。
- 旧扩展用户会在升级后遇到一次性重装引导；这是有意的不向后兼容。

## Open questions（实现前需细化）

- `afm` API 的具体方法清单与权限粒度的对应关系。
- 完整生命周期事件点的精确定义与触发顺序（尤其文件操作前后钩子的时机与可取消性）。
- Webview 与 Extension Host 的 postMessage 协议与 CSP 白名单格式。
- 平台 Python 版本自检失败后自装的具体版本来源与缓存位置。
- 三种旧扩展重构为新档位的逐项映射与数据迁移细节。

## 实现状态（第一期）

已落地（已合并 master；原开发分支名 `feat/vscode-style-extension-host`）：

| 决策段 | 落点 | 说明 |
|--------|------|------|
| 清单 v2 | `extension_host/types_v2.rs` | `AfmExtensionManifest` / `ExtensionKind` / `Engines` / `WebviewContribution` / `HookContribution`；`validate()` 校验版本、id、`main` 与贡献项一致性 |
| 世代判别 | `pack_fs.rs::read_manifest_any` + `host.rs` | 按 `apiVersion` 分派 `AnyManifest`；旧清单归一化后强制 `Disabled` 并打 `legacy-manifest:` 标记，启用被拒 |
| 进程模型 | `runtime.rs::PluginSession` | NDJSON 上的 JSON-RPC 2.0（`activate` / `invokeHook` / `deactivate`）；`Drop` 必杀子进程。**不做常驻会话缓存**（第一期每次调用一个短生命周期会话） |
| 钩子分发 | `commands.rs::extension_host_invoke_hook` | 界面按钮 → 该命令 → 进程 → 插件代码；`uiOnly` 与 `service` 显式拒绝 |
| 运行时适配 | `engines.rs` | `engines.python` 范围解析 + 平台解释器探测 + `UsePlatform / ProvisionShared` 判定 |
| Webview 宿主 | `ExtensionWebview.vue` + `ExtensionsView.vue` + `tauri.conf.json` + `extension_host/webview_doc.rs` | 沙箱 iframe 经 `extension_host_read_webview_html` 读 pack 内 HTML 原文，前端注入 `<meta http-equiv="Content-Security-Policy">` 与 `<base href>` 后经 `srcdoc` 装入（2026-12-19 起不再直接 `:src` asset URL）；`place` 只允许「扩展自己的页面」与「扩展设置页」 |
| **按需加载（`activationEvents` 惰性激活）** | `extension_host/activation.rs` + `host.rs` + `pack_fs.rs` + `managed_dependency/commands.rs` | 默认**不**按需（缺省 eager = 旧语义：启用即由启动 reconcile / 后台 supervisor 拉起 sidecar）。逐包开关存 `state.json` 的 `lazy` map（`InstalledPackRecord.lazy_activation`，默认 false），插件管理页 Packs 行的「按需加载」checkbox 经 `extension_host_set_pack_lazy` 切换。lazy 包推迟 `onStartup` 启动：`reconcile_managed_on_startup` / `supervisor_tick` / `schedule_retry_ensure` / install job / dev_link ensure 全经 `pack_auto_start_allowed` 门控（未激活即跳过）；唤醒事件命中则记入会话内 `activated` 集合并 `ensure_record_full`：显式 ensure / upgrade 以 `onDemand` 永远命中、`extension_host_activate_pack(packId, event)`（打开 Webview 页发 `onView:<webviewId>`）、`extension_host_invoke_hook` 以 `onCommand:<event>`；声明含 `onStartup` 或 `*` 的包任一 `onView:`/`onCommand:` 均唤醒（兼容自带 4 个 `onStartup` service 包）。激活态不落盘（重启后重新按需）。 |
| 动作按钮 | `ExtensionActionsPanel.vue` | 把 `contributions.hooks` 渲染成按钮（已安装列表 + 服务配置页两处），返回值直接展示 |
| 分发改造 | 三个 `packs/*/pack.json` + `build_pack_feed.py pack_src` | 三扩展改为 `service` 档源码分发；打包侧从「PyInstaller onefile」增补「源码 + 依赖声明」通道 |
| 依赖落点 | `extension_host/deps.rs` + `sidecar.rs::spawn_sidecar_process` | **随包优先**：`pack-deps` 用 `pip install --target <pack>/deps` 把依赖做成 pack 内容，`spawn_env` 追加进 `PYTHONPATH`，目录存在即在任何 pip 之前短路（安装后零网络）。**本机 venv 降为兜底**（`<pack>/.venv`，stamp 去重、失败写 err stamp） |
| `afm` 桥 | `src/webview/{protocol,sdk,bootstrap}.ts` + `ExtensionWebview.vue` | postMessage 协议 v1：`init` / `invoke` / `event` / `toast` / `confirm` / `navigate` / `theme`。宿主下发词典与 `--fluent-*` 变量；命令与事件按清单 `permissions`/`events` 双向校验（页面伪造消息也拦得住） |
| 三扩展 UI 迁移 | 三个 `packs/*/pack.json` + `src/packs/<id>/webview/*` + `vite.webview.config.ts` | 分区入口改为 `webview:<packId>/main`；页面与宿主同源码、独立构建（IIFE + CSS → `packs/<id>/ui/`），装包即带页面。`invoke` / `vue-router` / `toast` / `confirm` / `selection` / `extensionConfig` 在页面构建里换成 shim |
| 安装即更新 | `host.rs::install_from_pack_directory` + `types.rs::PackInstallResult` | 同一个 id 再装一次就是 update：先停 sidecar（Windows 文件锁）→ 就地替换目录 → 保留启用状态 → 作废旧进程记录，结果带 `updated` / `previousVersion`。界面只有一个安装/更新入口（总览的「安装」统一跳商店页并自动开始），不存在「先卸载再安装」的第二条用户流程 |
| 安装即启用 | `host.rs::enable_after_install` + `types.rs::InstallablePack.enabled` + `extension_host/feed_e2e.rs` | 新装直接落 `Enabled` 并写 `state.json`，装完立刻可寻址；只有启用失败（旧清单无有效 manifest）才停在 `Installed` 并保留显式开关。商店行区分「已安装 / 已启用」。本地 feed 端到端由 `feed_e2e` 钉住：真 HTTP（随机端口）+ 真 zip + 真 SHA-256 → 安装 → 启用 → 页面落盘 → 贡献可寻址 → 再装即 update；摘要篡改必须拒绝且不留痕 |

本期未落地（有意留白，且都不静默降级）：

- **`service` 档的钩子**：其 `main` 是常驻 HTTP 服务，按 stdio RPC 拉起会读不到响应而挂住，故显式拒绝；
  service hook 传输（走扩展自身接口）待定。
- **共享运行时自装 provisioning**：`decide` 能判定「平台不满足」，但 `resolve_python` 在该分支只报错。
- **`afm` API 注入层（插件进程侧）**：插件进程目前只有 `activate` / `invokeHook` / `deactivate` 三个方法，
  尚无 `afm.fs.*` / `afm.ui.*` 之类方法表。注意这与 Webview 页面的 `afm` 桥是两回事：页面已经能用
  `afm.invoke` 走宿主代理，插件进程还不行——对应上面 Open questions 第一条。

> **2026-12-19 复核（对照 master）**：原 5 项中 3 项仍属**未实现**（不是文档过期）——
> `service` 档钩子仍显式拒绝（`extension_host/hook_dispatch.rs`）；`ProvisionShared` 生产未接线
> （`extension_host/engines.rs` 注释与 `resolve_python` 只报错）；插件进程仅 `activate` / `invokeHook` /
> `deactivate`（`extension_host/runtime.rs`）。
>
> **2026-12-19 追加落地**：原另 2 项已按用户要求实现——
> - **Webview CSP**：`ExtensionWebview.vue` 改走 `extension_host_read_webview_html`（`webview_doc.rs` 只接受
>   pack 内纯相对入口，拒绝绝对路径 / 盘符 / `..`）读 HTML 原文，前端 `hostBridge.ts` 的
>   `buildWebviewCsp` / `buildWebviewDocument` 在 `<head>` 起始处注入 `<meta http-equiv="Content-Security-Policy">`
>   与 `<base href>`（解析到 asset URL 来源）后经 iframe `srcdoc` 装载。策略：`default-src 'none'`；
>   `script-src` / `style-src` / `img-src` / `font-src` / `base-uri` 限 asset 来源（`script-src` 不给
>   `'unsafe-inline'`；`style-src` 保留 `'unsafe-inline'` 以兼容页面自带 `<style>` 与 Vue 动态 style）；
>   `connect-src` 只放开 `http://127.0.0.1:*` / `http://localhost:*`（Ditto 页直接 fetch 自己的回环服务），
>   外链一律拦掉。dev 热重载改由 `<!-- afm-reload:<nonce> -->` 注释触发重读重装；`tauri.conf.json` 主窗口
>   CSP 不变（仍是 `null`）。
> - **activationEvents 按需加载**：见上表「按需加载」行；**默认不惰性激活**（`lazy_activation: false`）。

回归基线：`scripts/check-extension-host-v2.mjs`（STATIC，已入 `npm test`）+ `extension_host::` 126 个
cargo 测试（含真 Python 的 RPC 往返、钩子端到端、**三个真包的安装→归一化→启用→贡献聚合→webview 分区→
sidecar 解析全链路**、**本地模拟 feed 的端到端安装（真 HTTP + 真 zip + 真摘要校验）**、随包依赖短路、
webview 权限白名单、**按需加载激活语义与 Webview DOM/CSP 文档构建**）+ `managed_dependency::` 80 个（含源码包离线兜底路径解析与 shared 档跳过产物下载）。
台账见 `docs/external-behavior-baseline-coverage.md` §「Extension host v2」。
