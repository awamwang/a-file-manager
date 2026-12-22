<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# VS Code 式扩展宿主（Extension Host v2）

AFM 的新一代扩展模型（ADR 0037）：清单声明贡献点、独立进程运行插件代码、宿主 API 经 RPC 代理执行。与旧 Feature Pack（ADR 0012/0022）的关键区别是「插件代码可执行 + UI 可用 Webview + 清单声明版本与权限」。与 [Feature Pack / 工具管理运行时](./glossary-feature-pack.md) 是前后两代关系，术语不得混用。

## Language

**Extension Host v2（扩展宿主）**：
独立进程，承载所有脚本型插件、注入 `afm` API、调用 `activate()`/`deactivate()` 生命周期；插件 API 调用经 RPC 代理回 AFM 主线程执行。故障隔离边界，不是针对恶意插件的完整安全沙箱。
_Avoid_: 把插件代码当在 AFM 主进程内跑、插件系统（泛称）、Sigma 扩展宿主

**脚本型插件（script extension）**：
`extensionKind: script` 的插件；代码在 Extension Host v2 进程内运行，用共享 Python 或平台 Python 执行，不自带服务进程。
_Avoid_: 服务型插件、Feature Pack（旧称）

**服务型插件（service extension）**：
`extensionKind: service` 的插件；业务代码跑在自己的独立进程（HTTP/MCP），Extension Host 只统一拉起与钩子协议。现有三个能力后端（tool-manager / file-gateway / knowledge）在新模型下归此类。
_Avoid_: 脚本型插件、托管依赖（那是 facet 概念）

**纯 UI 插件（ui-only extension）**：
`extensionKind: ui-only` 的插件；只贡献 Webview 页面或设置页，不执行服务代码、不起进程。
_Avoid_: UI 贡献项（旧 Feature Pack 术语）

**afm API**：
宿主注入给每个插件的 API 对象，插件调用经 RPC 代理回主线程执行（UI 操作、文件操作、设置读写）；每个插件一个实例，按清单权限裁剪。
_Avoid_: vscode API（那是 VS Code 的）、直接文件访问、主进程内调用

**激活事件（activation event）**：
声明在清单 `activationEvents` 中的事件；事件发生时宿主才加载插件并调用 `activate()`。例：`onCommand:x`、`onView:x`、`onStartup`。声明不等于执行。
_Avoid_: 安装即运行、钩子（那是订阅端）

**钩子（hook）**：
宿主定义的事件点，插件通过 `contributes.hooks[]` 订阅；第一期覆盖完整生命周期（启动/退出、文件操作前后、项目切换、侧栏/命令调用、UI 按钮点击、页面加载）。插件代码内可经 `afm.hooks.register(name, fn)` 注册自定义钩子供其他插件调用。
_Avoid_: activation event（那是激活时机，不是订阅回调）、任意事件（事件点由宿主定义）

**贡献点（contribution point）**：
清单 `contributes` 中的静态声明（侧栏 / 路由 / 命令 / 配置 / 搜索 / Webview / 钩子）；宿主据此构建 UI 与索引，不执行插件代码。
_Avoid_: 运行时代码、UI 注入（那是 Webview 的行为）

**Webview 隔离页（webview page）**：
插件自带的 HTML/JS/CSS 页面，运行在隔离 Webview 中，经 postMessage 与 Extension Host 通信；必须配 CSP、禁止内联脚本。用于「扩展自己的页面 + 扩展设置页」。
_Avoid_: 主进程 DOM、把 JS 注入 UI 宿主、iframe（实现可能用，但领域动词是 Webview）

**engines（版本适配声明）**：
清单中声明的最低宿主 API 版本（`engines.afm`）与 Python 版本范围（`engines.python`）。`engines.python` 是源码范围；随包原生依赖的 CPython ABI 另按 ADR 0044 匹配。优先用平台 Python 并自检；ABI 不匹配且有 requirements 时本机建 venv；Python 不满足范围则报错，不静默降级。
_Avoid_: 自动降级运行、静默忽略版本、把 engines 当 activation event

**权限声明（permission declaration）**：
清单 `permissions` 中显式声明的能力（`filesystem.read` / `filesystem.write` / `network` / `commands` / `ui.webview` 等），安装时用户确认，宿主据此裁剪 `afm` API 实例。
_Avoid_: 默认全权限、完全信任本地插件、运行时动态提权

**源码分发（source distribution）**：
新模型的包内容形态：`.py` 源码 + 配置 + Webview 资源，经 zip / feed 分发；取代旧 Feature Pack 的 PyInstaller onefile 预构建产物。
_Avoid_: 预构建 exe、二进制再分发、onefile（旧形态）

## Relationships

见 [GLOSSARY-MAP.md](../../GLOSSARY-MAP.md) 的「Extension Host v2 ↔ Feature Pack」「Extension Host v2 ↔ 共享运行时」「Extension Host v2 ↔ 三种旧扩展」条目。

## 本期实现范围（术语 vs 已落地）

术语描述的是**目标模型**；第一期只落了其中一部分，读文档时不要按术语反推已有能力：

| 术语 | 第一期状态 |
|------|-----------|
| 钩子（订阅宿主事件点） | 已落地：清单 `contributes.hooks[]` + `extension_host_invoke_hook`；但**只对 `script` 档生效**，`service` 档显式拒绝 |
| 插件代码内注册自定义钩子（`afm.hooks.register`） | **未落地**：插件进程目前只有 `activate` / `invokeHook` / `deactivate` 三个 RPC 方法 |
| afm API（RPC 代理回主线程） | **未落地**：方法表还没定（ADR 0037 Open questions 第一条） |
| Webview postMessage / CSP | **未落地**：iframe 已隔离加载，双向消息协议待定；页面交互目前靠宿主侧按钮发起 |
| activation event 惰性激活 | **未落地**：字段已解析进 `PackRuntimeMeta`，启用语义仍是「启用即拉起」 |
| engines 自装兜底 | **半落地**：范围解析与平台探测已实现，`ProvisionShared` 分支只报错 |

