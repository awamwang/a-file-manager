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

## 根字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | string | 是 | 扩展标识，`^[A-Za-z0-9._-]+$`（`.` / `..` 被拒） |
| `name` | string | 是 | 显示名称 |
| `version` | string | 是 | 扩展版本（semver 字符串） |
| `apiVersion` | string | 是 | 固定 `afm-extension.1`；其它值安装即拒 |
| `description` | string | 否 | 简介，默认空 |
| `extensionKind` | enum | 否 | `script`（默认）/ `service` / `uiOnly`，见下 |
| `engines` | object | 否 | `afm`（宿主 API 版本）+ `python`（Python 版本范围） |
| `permissions` | string[] | 否 | 显式权限声明，安装时展示，见「权限」 |
| `activationEvents` | string[] | 否 | 激活事件，如 `onStartup` / `onCommand:<id>` / `onView:<id>` |
| `main` | string | script/service 必填 | 代码入口（相对包根，如 `src/server.py`） |
| `contributions` | object | 是 | 见下表 |
| `gatewayCompat` | object | 否 | `minVersion` / `maxVersion`：被连接方（网关）的版本兼容区间。这是 versionCompat 的**唯一实现**——每次网关 MCP 调用前由 `tool_runtime`（`semver_compat::check_gateway_compat`）用实例上报版本比对；版本未知或非 `x.y.z` 三元组时**降级跳过**（不阻断）。 |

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
    "id": "status",
    "title": "网关状态",
    "entry": "webview/status.html",
    "place": "extensionPage",
    "order": 10
  }
]
```

- `entry` 为包内 HTML，经 Tauri asset 协议加载到**沙箱 iframe**（`sandbox="allow-scripts allow-forms"`，
  `assetProtocol.scope` 限定在已安装 pack 目录）；
- `titleKey` 优先于 `title`；都没有时前端回退到 `id`；
- `place: "settingsPage"` 的页面挂在扩展设置页；声明 `webviews` 必须申请 `uiCommands`
  （或更明确的 `ui.webview`）权限，否则安装被拒。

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
- 「安装」与「启用」分离：启用时才解析贡献、拉起 sidecar、注入 `config` env；
- 扩展页「已安装」列表会把声明的 `hooks` 渲染成动作按钮（禁用态扩展不可点），
  「服务配置」页在同一张配置卡片下方给出同一组按钮——**点一下就能看到扩展自己代码的返回值**。

## 运行时依赖（每扩展独立 venv）

源码分发之后，`python src/server.py` 用的是**共享解释器**，包里声明的第三方依赖不在 zip 里。
ADR 0037 的落点是**每个扩展一个 venv**：

- **位置**：`<pack>/.venv`（扩展安装目录内）。放在这里是因为升级会整体替换 pack 目录，
  环境跟着重建，不会留下指向旧版本源码的孤儿 venv；代价是升级后首次启动要重装依赖。
- **触发**：`service` 档 sidecar 拉起前（`spawn_sidecar_process`）与 `script` 档钩子
  解析解释器时。没有 `requirements.txt` / `requirements.lock` 的包直接跳过，用共享解释器。
- **依赖声明**：`build_pack_feed.py pack_src` 会把 `requirements.txt` / `requirements.lock` /
  `pyproject.toml` / `uv.lock` 一起拷进 zip；只有前两种会被 `pip install -r` 消费
  （`pyproject.toml` 需要 `pip install .`，语义不同，本期不处理）。
- **幂等**：`<pack>/.afm-deps` 记录 `ok|<requirements sha>|<interpreter>`；命中且 venv 解释器
  在就不再跑 pip。改了 requirements → 摘要变 → 自动重装。
- **失败不静默降级**：pip 失败会返回带 stderr 尾部的错误，并把 `err|<sha>|<interpreter>`
  写进 stamp——健康轮询每 20s 重试，但不会每次都重跑几分钟的 pip。修好依赖或删掉
  requirements 文件后才会重新尝试。
- `service` 进程的 stdout/stderr 仍是 `Stdio::null()`：venv 装失败的错误只出现在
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
