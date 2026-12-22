# 扩展清单格式（`pack.json`，`afm-extension.1`）

> ADR 0037 起，AFM 的扩展清单换代为 `afm-extension.1`。旧 `feature-pack.1` **不兼容**：安装后会被标记为
> `legacy-manifest:` 且无法启用，界面提示重装（见文末「旧格式」）。JSON 键一律 camelCase，与
> `src-tauri/src/extension_host/types_v2.rs` 的 `AfmExtensionManifest` 序列化一致；样例见
> `packs/_template/pack.json`。

**分发形态也变了**：扩展包内是**代码 + 配置**，不再预构建可执行文件。业务代码由 AFM 提供的共享
运行时（平台 Python / Node）执行；`main` 与 sidecar 的 `command` 都指向包内相对路径。打包走
`scripts/build_pack_feed.py pack_src`（把上游源码拷进 `packs/<id>/src/` 再打 zip）。

> **平台无关**：pack zip 只含清单 / 源码 / Webview 静态资源，Windows 与 macOS 共用同一份。需要原生产物
> （如 rclone 之类非 Python 依赖）时仍在 feed 侧按 `platform: <os>-<arch>` 分发，客户端精确选择。
> 详见 `docs/feed-operations-runbook.md` §2.5。

## 官方扩展与使用指南

四个官方扩展（全部 `extensionKind: service`）在 AFM 仓库内各有一份**统一格式、统一路径**的使用指南
（`packs/<id>/docs/usage.md`，面向「装进 AFM 使用」；项目本身的开发文档见各自 README）。
该文件亦是安装包内**操作手册**，并且是**唯一来源**：线上 feed、本地 feed、in-place 包三条打包路径都读它；
发布时不会用 upstream 子模块的 `docs/` 覆盖（ADR 0041）。扩展自有页在文件存在时提供入口并用通用 Markdown 文档弹窗打开；Packs 列表（扩展商店）中已安装且包内存在手册的行同样提供入口（未安装包无本地手册文件，不展示）；缺文件则不展示入口：

| 扩展 | pack 目录 | 对应项目 | 使用指南（安装包内操作手册，唯一来源） |
|------|-----------|----------|----------|
| `awam.tool-runtime` | `packs/tool-runtime` | `upstream/awam-tool-manager`（子模块，仅源码） | `packs/tool-runtime/docs/usage.md` |
| `awam.file-gateway` | `packs/file-gateway` | `upstream/awam-file`（子模块，仅源码） | `packs/file-gateway/docs/usage.md` |
| `awam.knowledge` | `packs/knowledge` | `upstream/awam-knowledge`（子模块，仅源码） | `packs/knowledge/docs/usage.md` |
| `awam.ditto` | `packs/ditto` | in-place（`packs/ditto/src`，随本仓） | `packs/ditto/docs/usage.md` |

> upstream 各仓库的 `docs/usage.md` 保留给「独立使用上游项目」的场景，不再是 AFM 手册的来源；改它不影响安装包内容。

## 根字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | string | 是 | 扩展标识，`^[A-Za-z0-9._-]+$`（`.` / `..` 被拒） |
| `name` | string | 是 | 显示名称（规范短名，作为各语言缺省回退） |
| `nameI18n` | object | 否 | 名称的本地化映射，key 为语言码（`zh-CN`/`zh-TW`/`en`/`de`/`fr`/`ja`），缺省语言回退 `name`。名称的**唯一声明源**，见 ADR-0042 |
| `version` | string | 是 | 扩展版本（semver 字符串） |
| `apiVersion` | string | 是 | 固定 `afm-extension.1`；其它值安装即拒 |
| `description` | string | 否 | 技术说明（长文），默认空 |
| `summary` | string | 否 | 面向用户的简短简介（仪表盘卡片副标题 / 列表描述），与 `description` 分离 |
| `summaryI18n` | object | 否 | `summary` 的本地化映射，语言码同 `nameI18n` |
| `extensionKind` | enum | 否 | `script`（默认）/ `service` / `uiOnly`，见下 |
| `engines` | object | 否 | `afm`（宿主 API 版本）+ `python`（Python 版本范围） |
| `permissions` | string[] | 否 | 显式权限声明，安装时展示，见「权限」 |
| `activationEvents` | string[] | 否 | 激活事件，如 `onStartup` / `onCommand:<id>` / `onView:<id>` / `*`；决定「按需加载」开启时哪些事件唤醒包，见下 |
| `main` | string | script/service 必填 | 代码入口（相对包根，如 `src/server.py`） |
| `contributions` | object | 是 | 见下表 |
| `gatewayCompat` | object | 否 | `minVersion` / `maxVersion`：被连接方（网关）的版本兼容区间。这是 versionCompat 的**唯一实现**——每次网关 MCP 调用前由 `tool_runtime`（`semver_compat::check_gateway_compat`）用实例上报版本比对；版本未知或非 `x.y.z` 三元组时**降级跳过**（不阻断）。 |

> **名称 / 简介同源（ADR-0042）**：`name` / `nameI18n` / `summary` / `summaryI18n` 是扩展名称与简介的唯一声明源。四个官方扩展的这三项由 `scripts/gen-extension-catalog.mjs` 生成 `src/components/extensions/officialPacks.ts`，仪表盘卡片、扩展页分区菜单、Webview 标题、扩展包列表都按 `packId` 从这里解析当前语言的名称；改名 / 改简介只改 `pack.json` 并重跑该脚本（`check-extension-catalog.mjs` 保证不漂移）。分区 `labelKey` / Webview `titleKey` 保留为第三方扩展的通用机制，对官方扩展不再是显示来源。

### `extensionKind` 与进程模型

| 档位 | 代码跑在哪 | 有无 `main` | 说明 |
|------|------------|-------------|------|
| `script` | Extension Host 拉起的插件进程（stdio JSON-RPC） | 必填 | 轻量插件；钩子/命令由宿主按需激活 |
| `service` | 扩展自己的常驻进程（HTTP / MCP） | 必填 | 三个自带扩展（tool-runtime / file-gateway / knowledge）都是这一档：宿主只负责拉起、注入配置 env 与端口 |
| `uiOnly` | 不执行代码 | 可省略 | 只贡献 Webview 页面 / 设置页 |

三条硬约束（都由 `PackFs`/`host` 在安装时校验，不满足则拒绝安装）：

- 插件代码**永远不在 AFM 主进程里运行**——这是 ADR 0012/0037 共同保留的前提；
- `script` / `service` 必须有非空 `main`；
- `service` 档自动补 `spawnSidecar` 权限（拉起独立服务进程需要它）。

### `engines`：反向版本适配

共享运行时是宿主提供的，因此**由扩展声明它需要什么版本**，宿主启动前先体检：

```json
"engines": { "afm": "afm-extension.1", "python": ">=3.12,<4" }
```

- `python` 为范围字符串（`X` / `X.Y` / `X.Y.Z`，可逗号组合 `>=`、`>`、`<=`、`<`、`=`）；
- 宿主探测**平台默认解释器**版本：满足就用平台的；不满足（或平台没有 Python）时**当前直接报错**，并说明
  需要共享运行时——自装 provisioning 尚未接线（ADR 0037 Open questions），这里不做静默降级；
- `engines.python` 声明的是「扩展要求宿主提供什么」，方向是扩展→宿主，而不是宿主挑扩展版本。
- `engines.python` 只约束源码能跑的语言范围。带 `.pyd` / `.so` 的随包依赖还绑定 CPython ABI；官方包 ABI 钉在 3.12（`cp312`）。运行期匹配顺序见 [ADR 0044](./adr/0044-pack-python-abi-and-runtime-matching.md)：已有 `.venv` → ABI 匹配的解释器 + 随包 deps → engines 满足但 ABI 不匹配且有 requirements 则本机建 venv → 否则明确失败。Python 过旧或缺失时拒绝启动。

## `contributions`

| 字段 | 类型 | 说明 |
|------|------|------|
| `sideNav` | array | 侧栏项：`id`、`labelKey`、`to`、`order` |
| `routes` | array | 路由：`path`、`name`、`entry`（如 `builtin:tool-runtime`） |
| `commands` | array | 命令：`id`、`labelKey`、可选 `route` |
| `sidecars` | array | sidecar：`id`、`command`、`args`、可选 `workingDirRel`、`runtime`、`env`、`portEnv` |
| `config` | array | 设置项，见下 |
| `search` | array | 搜索面板静态条目（需 `uiCommands` 权限） |
| `extensionsSections` | array | 扩展页动态分区：`id`、`labelKey`、`entry`（`builtinEntries` 内的键）、`order` |
| `webviews` | array | Webview 页面，见下 |
| `hooks` | array | 钩子订阅，见下 |

`entry` 仅允许宿主内置组件别名，不热加载任意 Rust 或远程模块。

## `contributions.config`

设置页字段由扩展声明，宿主自动渲染（`title`/`description` 可用 `titleKey`/`descriptionKey` 覆盖为 i18n key）：

```json
{
  "id": "gateway-url",
  "title": "file 网关地址",
  "titleKey": "settings.fields.power.awamGatewayUrl.title",
  "kind": "string",
  "settingKey": "power.awamGatewayUrl",
  "managedReadonly": true,
  "order": 0
}
```

- `kind`：`string` / `secret` / `number` / `boolean` / `enum`（`enumValues` 配合）；
- `env`：托管进程启动时把值注入该环境变量；也可在清单里写 `${afm:settings:<key>}` 占位符，
  由宿主在 spawn 时替换（密钥值只落用户 settings，绝不进 `pack.json`）；
- `managedReadonly`：AFM 托管产物时该字段只读（值由宿主写入），config 模式可编辑。

## `contributions.webviews`

ADR 0037 允许的插入位置只有两处：**扩展自己的页面**与**扩展设置页**。

```json
"webviews": [
  {
    "id": "main",
    "title": "Providers",
    "titleKey": "extensions.sections.providers",
    "entry": "ui/index.html",
    "place": "extensionPage",
    "order": 10,
    "permissions": ["managed_dependency_list", "settings_set"],
    "events": ["managed-dependency:health-changed"]
  }
]
```

- `entry` 指向**构建产物**：`npm run build:pack-ui` 把 `src/packs/<id>/webview/main.ts` 打成
  `packs/<id>/ui/assets/main.js`（IIFE，单文件）+ `style.css`，并把页面 HTML 拷到
  `packs/<id>/ui/index.html`。`packs/<id>/ui/` 是构建产物（已 gitignore），打包时随 zip 分发；
  `npm run package:feature-packs` 发现「声明了 webviews 却没有产物」会**直接报错**，避免发出
  一个点开是空白的包（CI 里记得先 `npm run build:pack-ui`）。
- 页面 HTML 由宿主命令 `extension_host_read_webview_html` 从已安装 pack 内读取原文（入口必须是纯
  相对路径，绝对路径 / 盘符 / `..` 被拒），宿主再往 `<head>` 起始处注入
  `<meta http-equiv="Content-Security-Policy">` 与 `<base href>`（指向该 pack 的 asset URL 来源）
  后经沙箱 iframe 的 `srcdoc` 装载（`sandbox="allow-scripts allow-forms"`，opaque origin，无 Tauri IPC）。
- 自动注入的 CSP（`src/webview/hostBridge.ts::buildWebviewCsp`）：`default-src 'none'`；
  `script-src` / `style-src` / `img-src` / `font-src` / `base-uri` 只允许 asset 来源
  （`script-src` 不含 `'unsafe-inline'`，页面不能写内联脚本；`style-src` 允许 `'unsafe-inline'`）；
  `connect-src` 只放开 `http://127.0.0.1:*` 与 `http://localhost:*`（供页面访问本机回环服务），
  外链资源与外网请求一律拦掉。`assetProtocol.scope` 仍限定在已安装 pack 目录。
- 页面**没有 Tauri IPC**：宿主在 `afm:init` 里下发语言词典、`--fluent-*` 变量、配置声明、
  选中项与允许的命令/事件；页面通过 `afm.invoke(...)` / `afm.events.on(...)` /
  `afm.toast(...)` / `afm.confirm(...)` 与宿主往返（协议见 `src/webview/protocol.ts`）。
- 高度默认由宿主跟随窗口给（页面自己滚动即可）；页面高度完全由内容决定时，用
  `afm.resize(height)` 上报，宿主就不再改它。
- `permissions` / `events` 必须是宿主白名单（`src-tauri/src/extension_host/webview_api.rs`）的
  子集，否则**安装即被拒**；调用时宿主还会按清单**再校验一次**（页面可以伪造 postMessage）。
- `titleKey` 优先于 `title`；都没有时前端回退到 `id`。
- `place: "settingsPage"` 的页面挂在扩展设置页；声明 `webviews` 必须申请 `uiCommands`
  （或更明确的 `ui.webview`）权限，否则安装被拒。
- 分区入口写成 `extensionsSections[].entry = "webview:<packId>/<webviewId>"`。只有 `builtin:`
  前缀才走 AFM 内置组件（历史能力，新扩展不应再用）。

## `contributions.hooks`

钩子 = 「宿主定义事件点，扩展订阅」。`event` 必须是宿主发布的事件名，`handler` 是扩展入口里的函数名：

```json
"hooks": [
  { "event": "onStartup", "handler": "on_startup" },
  { "event": "onButtonClicked:gateway.refresh", "handler": "refresh" }
]
```

调用链：界面按钮 → `extension_host_invoke_hook` → 扩展宿主拉起插件进程 → `activate` → `invokeHook` →
`deactivate`。协议是 **NDJSON 上的 JSON-RPC 2.0**（stdin/stdout 各一行，`id` 对齐请求/响应）。

当前限制（第一期，明确不做静默降级）：

- 钩子只在 `script` 档生效；`service` 档的 `main` 是常驻 HTTP 服务，按 stdio RPC 拉起会读不到响应而挂住，
  宿主因此**显式拒绝**并返回原因；
- `uiOnly` 档没有可执行代码，同样显式拒绝；
- 每次调用是一个短生命周期会话（不做常驻会话缓存）。

## 权限

| 权限 | 含义 |
|------|------|
| `uiCommands`（亦接受 `ui_commands` / `commands` / `ui.webview`） | 贡献命令、搜索条目、Webview 页面 |
| `network` | 允许访问网络 |
| `spawnSidecar` | 允许拉起 sidecar / 服务进程（`service` 档自动补齐） |
| `fsProvider` | 注册文件系统提供程序钩子 |

未列出的权限字符串在安装时被拒绝；声明了搜索/WEBVIEW 却没有 UI 权限同样被拒。

## 安装位置与状态

- 安装到 `<app_data_dir>/feature-packs/<id>/`（zip 或目录均可，zip 解压后按同一规则落盘）；
- **安装即启用**：新装的包直接落 `Enabled` 并写入 `state.json`，装完立刻解析贡献、可寻址；
  声明了 sidecar 的包随后由 `managed_dependency_ensure` 按 feed 准备后台产物。安装与启用
  不再是两个用户动作——装完停在「已安装待启用」等于让用户再找一次开关；
- **同一个 id 再装一次 = update**：宿主内部停进程 → 就地替换目录 → 保留启用状态，
  不会拆成「先卸载再安装」，也不会因为目录被占用而装不上；
- `Installed` 只剩两种情况：安装时启用失败（旧清单没有有效 manifest），或从缺
  `state.json` 记录的旧版本升上来；两者在「已安装」列表里都有显式启用开关；
- 扩展页「已安装」列表会把声明的 `hooks` 渲染成动作按钮（禁用态扩展不可点），
  「服务配置」页在同一张配置卡片下方给出同一行——**点一下就能看到扩展自己代码的返回值**。

### 按需加载（`activationEvents` 惰性激活，默认关闭）

插件管理页（扩展 → 已安装 Packs 行）每个已启用/已安装的包都有一个「按需加载」checkbox，
开关持久化在 `<app_data_dir>/feature-packs/state.json` 的 `lazy` map（按 pack id，缺省 `false`）。

- **默认（关）= 旧语义**：启用即由启动 reconcile / 后台守护 supervisor 拉起 sidecar（若该包由
  托管依赖驱动）。
- **开启（按需）**：推迟自动拉起（`onStartup` 不自动 ensure）。首次命中以下任一事件时唤醒并拉起，
  之后本会话内保持正常守护：
  - 打开该包的 Webview 页 → 前端发 `onView:<webviewId>`（`extension_host_activate_pack`）；
  - 触发该包声明的钩子 → `extension_host_invoke_hook` 以 `onCommand:<event>` 唤醒；
  - 显式 `managed_dependency_ensure` / 升级 → 以 `onDemand` 永远命中。
- 事件匹配规则（`extension_host/activation.rs`）：`onDemand` 永远命中；清单 `activationEvents`
  为空或含 `*` 命中；精确匹配命中；声明含 `onStartup` 时任一 `onView:` / `onCommand:` 均唤醒
  （兼容只声明 `["onStartup"]` 的自带 4 个 service 包，避免按需开启后永远点不醒）。
- 激活态只记在内存（`ExtensionHost.activated`），不落盘：应用重启后重新按需；关闭开关或禁用 /
  卸载包会清除激活态。

## 运行时依赖（随包分发优先，本机 venv 兜底）

源码分发之后 `python src/server.py` 用的是共享解释器，第三方依赖必须由扩展自己带。
ADR 0037 定的是**两条路，随包优先**：

### 1. 随包分发（发布包的主路径，安装后零网络）

打包时把依赖装进 pack 目录：

```bash
python scripts/build_pack_feed.py pack-deps --pack-dir packs/tool-runtime
# 或与源码打包一起：pack-src ... --with-deps
```

- 产物是 `<pack>/deps/`（`pip install --target`），**不是 venv**：venv 的 `pyvenv.cfg` 与
  `Scripts/*.exe` 会写死构建机绝对路径，挪到别的目录/机器就失效；`--target` 的
  site-packages 目录天然可重定位。
- 运行时 `spawn_sidecar_process` 把 `<pack>/deps` 追加进 `PYTHONPATH`（扩展自己的 `src` 在前，
  依赖在后，避免同名模块遮蔽源码）；`script` 档钩子走同一份依赖（`spawn_with_env`）。
- `pack-deps` 会删掉 `--target` 生成的 `bin/`、`Scripts/`（shebang 指向构建机解释器，AFM
  一律用 `python <entry>` 启动）与 `__pycache__`。
- 交叉打包用 `--platform win_amd64 --python-version 3.12`（只认 wheel）。
- 目录存在即视为就绪：`deps.rs` 在**任何 pip 调用之前**短路返回，安装后不会联网。

### 2. 本机现装（没有 `deps/` 时的兜底）

- **位置**：`<pack>/.venv`（扩展安装目录内）。升级会整体替换 pack 目录，环境跟着重建，
  不会留下指向旧版本源码的孤儿 venv；代价是升级后首次启动要重装依赖。
- **触发**：`service` 档 sidecar 拉起前与 `script` 档钩子解析解释器时。没有
  `requirements.txt` / `requirements.lock` 的包直接跳过，用共享解释器。
- **依赖声明**：`build_pack_feed.py pack_src` 会把 `requirements.txt` / `requirements.lock` /
  `pyproject.toml` / `uv.lock` 一起拷进 zip；只有前两种会被 `pip install -r` 消费
  （`pyproject.toml` 需要 `pip install .`，语义不同，本期不处理）。
- **幂等**：`<pack>/.afm-deps` 记录 `ok|<requirements sha>|<interpreter>`；命中且 venv 解释器
  在就不再跑 pip。改了 requirements → 摘要变 → 自动重装。
- **失败不静默降级**：pip 失败会返回带 stderr 尾部的错误，并把 `err|<sha>|<interpreter>`
  写进 stamp——健康轮询每 20s 重试，但不会每次都重跑几分钟的 pip。

### 其它

- `service` 进程的 stdout/stderr 仍是 `Stdio::null()`：依赖装失败的错误只出现在
  `spawn_sidecar_process` 的返回值里（托管状态会带 `lastError`），直接 `python src/xxx.py`
  复现最快。
- 托管通道（`managed_dependency`）里 `entries` 是「下载一个产物文件」的旧语义。源码分发的
  `service` 包一律跳过该分支（`prepare_contrib_for_spawn`：`runtime.shared` 直接按包内路径解析），
  因此 feed 不必再为这三个包包 exe entry；但 `PackEntry` 尚未解析 `apiVersion` / `kind` /
  `engines`，**装前无法预检兼容性**，只能等下载后由安装器拒绝。

## 旧格式（`feature-pack.1`）

旧清单不再被支持，但**不会被静默丢弃**：

- 安装/加载时按 `apiVersion` 判别世代（`detect_generation`），旧清单归一化为 `Disabled` 并把
  `lastError` 置为 `legacy-manifest: legacy feature-pack.1 manifest, reinstall required`；
- 界面上该扩展显示该错误、启用开关被拒（`has no valid manifest and cannot be enabled`）；
- 迁移方式就是「卸载 → 用新包重装」，不提供自动改写清单——旧包里是预编译产物，改写清单也跑不起来。
