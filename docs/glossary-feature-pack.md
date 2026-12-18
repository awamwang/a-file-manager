# Feature Pack / 工具管理运行时

可后装的产品附加能力，以及 AFM 对 awam-tool-manager 网关的薄客户端面。与 AI Add-on 的中央仓库分发无关。

包根目录的 `pack.json` 为安装清单（字段见 [`feature-pack-format.md`](./feature-pack-format.md)，样例见仓库 `packs/_template/pack.json`）。

## Language

**AFM 扩展（afm-extension.1）**：
ADR 0037 后的扩展单元：清单以 `apiVersion: afm-extension.1` 声明 `extensionKind`（script / service / ui-only），可带 Webview 页面与钩子。`feature-pack.1` 是本上下文中的遗留形态；下面标为 Feature Pack 的条目描述的是遗留形态，不再用于新扩展。
_Avoid_: 商店扩展、把新扩展叫 Feature Pack、插件（泛称）

**服务型扩展 / service**：
自带常驻服务进程的 AFM 扩展（file-gateway、knowledge 属此类），页面经 Webview 调用自身接口；不参与脚本钩子（ADR 0037）。
_Avoid_: 脚本型扩展、Feature Pack sidecar

**Webview 只读 AI 命令**：
宿主 Webview 桥向扩展页面开放的一组 AI 目录读取能力（Skills 库、MCP 目录、Agent Target 与项目 AI 概览）；只读，不写配置、不部署、不导入，且扩展仍须在自身清单逐项声明（ADR 0039）。
_Avoid_: AI 管理 API、扩展直读 ai-config.json、写入型 AI 命令

**Feature Pack**：
可后装的产品附加包；**一个 pack = UI 贡献 + 后端 sidecar**，单一版本、单一安装/启停（ADR 0022）。精简版默认不打包对应能力（但扩展中心两版都有，见 ADR 0024）。后端产物由 **AFM 作为集成方从自有依赖仓源码 in-tree 构建**，经 AFM 自有发布 feed 分发；安装来源为白名单商店（现语义 = AFM 自有发布通道）或本机选择 zip/目录（兜底），经 ExtensionHost 校验清单与权限后启用。进程/健康态归托管依赖 facet（与包记录分离，见 ADR 0020）。
_Avoid_: 插件（泛称）、扩展（与 ExtensionHost 条目混淆时）、自由商店、marketplace 包、把后端塞进 AFM 主进程

**ExtensionHost**：
Feature Pack 的安装、启停、白名单商店与权限壳（UI 入口 `/extensions`）；承载「包 / 分发 / 版本」面，不负责任意代码热加载，也不承载依赖进程的运行时启停（那归托管依赖 / Health，见 ADR 0020）。
_Avoid_: 插件系统、依赖运行时控制面、Sigma 扩展宿主

**工具管理运行时**：
AFM 内对 awam-tool-manager 的薄客户端面：按统一模型展现已注册工具并调用其 capability；一级侧栏独立入口。
_Avoid_: 本机工具运行时、ToolPort、工具商店、MCP 目录、中央仓库、Extensions 主场

**工具管理网关**：
本机上的 awam-tool-manager 权威进程（可先附着已有实例，否则由 Pack 拉起 sidecar）；持有注册表、策略与调用路由。
_Avoid_: AFM 内嵌引擎、中央仓库、MCP 目录

**工具（tool_id）**：
工具管理网关注册表中的一条提供方（kind 为 app / mcp / launcher），由网关权威持有。
_Avoid_: MCP 目录条目、Library Skill、Open tool（IDE 预设）、插件

**Capability**：
某工具可调用的一个动作或子工具；UI 上为「工具 → capabilities → 参数表单」，经网关统一调用。破坏性调用由 AFM 确认后再请求网关放行。
_Avoid_: 命令（命令面板）、uiCommand、后端工具（对外叙事）

**Open tool**：
Core 内硬编码的外部程序启动预设（Settings → Open tools），覆盖编辑器/IDE（VS Code、Cursor、Trae、Qoder、QwenWork、Sublime、Windsurf、IntelliJ IDEA、PyCharm、WebStorm）、查看器/浏览器（Notepad++、7-Zip、Chrome、Edge、VLC）与用户自定义条目；可按文件扩展名限定适用范围（空 = 全部，`*` = 任意文件）。与工具管理运行时长期并存、互不迁移为对方。
_Avoid_: 工具、Feature Pack、MCP 服务器、IDE 预设（已不限于 IDE）

## 托管依赖词汇（ADR 0019 / 0020）

**托管依赖 / ManagedDependency**：
awam-file、awam-tool-manager、awam-knowledge 三个**常驻服务**依赖的统一 Core 抽象；一条记录声明两种模式、连接参数与 credential 来源，并持有进程/健康态（与 `InstalledPackRecord` 分离，且与其 1:1）。运行时启停归 Health/deps_probe，包/商店/版本归 ExtensionHost。建库作业不属此列（无常驻进程）。
_Avoid_: 依赖项（仅指 deps_probe 只读行时）、sidecar（仅指 spawn 贡献项时）、Provider、插件、建库作业、脱敏 pipeline（批处理，非依赖服务）

## 知识建库与扩展手册（ADR 0040 / 0041）

**真源**：
知识建库时只读的原始笔记/语料目录；由建库作业配置，不经检索服务改写。
_Avoid_: 源目录（易与 SourceId / 索引配置混淆）、索引根

**工作副本**：
对真源做同步与脱敏后、可供检索服务索引的目录；建库表单中恒等于 `数据根/<源id>`（见「派生恒等式」），不再是可自由分叉的独立选取项。
_Avoid_: 目标目录、索引根（检索侧用语）、真源、override 工作副本

**建库作业**：
在知识扩展页触发的批处理：选真源与工作副本，经 sync→sanitize→materials→index（默认同步即增量；可 dry-run / apply）；不是托管依赖、不是常驻 sidecar。
_Avoid_: 脱敏服务、托管依赖、CLI 管道（触发面已迁 GUI）、索引配置

**索引配置**：
指向**已有**工作副本与检索服务的连接项（如 dataRoot、SourceId、URL、token、vault 路径）；不含选真源与跑脱敏。
_Avoid_: 建库作业、真源、源目录

**源 id（派生）**：
标识「哪一个真源 / 哪份工作副本与脱敏映射」的键，等于 `suggest_id(真源)`（真源路径末两级 slug，`km_config.suggest_id`）。建库流自动派生、UI 只读置于末尾，并写回服务连接项 `power.awamKnowledgeSourceId`；托管服务据此解析搜索根与 `<secrets_root>/<id>` 映射目录。新建库无需手填即得到 id。
_Avoid_: 随机 id、UUID、手填源 id、把源 id 当用户输入

**派生恒等式**：
`工作副本 == 数据根 / 源id`（且 `源id == suggest_id(真源)`）。托管服务只按 `数据根/源id` 解析索引根（不注入 `AWAM_INDEX_ROOT`），脱敏映射又按源 id 分叉，故工作副本不得与该式分叉；分叉会使搜索静默读空目录、旧 token 还原断裂。
_Avoid_: 自由选工作副本、工作副本 override、AWAM_INDEX_ROOT 兜底

**源探测 / probe**：
只读宿主能力（`knowledge_source_probe`）：读 `sources/<源id>.yaml`（必要时工作副本 `workspace.json`），判定目标库是否已存在、是否同真源/同工作副本、是否被别的源 id 脱敏过；用于回填、新建/更新徽标与错配警告。纯只读、不写盘、不触发建库；错配为 advisory 不硬拦 apply。
_Avoid_: 建库作业、写配置、硬拦截、list_sources 全量返回

**新建/更新判定**：
源探测结果驱动的建库语境：目标 id 的源配置不存在 = 新建（自动得派生 id），存在 = 更新（增量同步、可回填数据根）。两者填的字段相同（真源 + 数据根），差异仅在回填、徽标与错配警告，不构成两套表单。
_Avoid_: 两套独立主输入、随机新建 id

**操作手册**：
扩展安装包根下约定路径 `docs/usage.md`；面向「装进 AFM 使用」。存在则扩展自有页与 Packs 列表（已安装行）展示入口并用通用 Markdown 文档弹窗打开；不存在则不展示入口。
_Avoid_: RUNBOOK、开发 README、帮助中心文章（应用内帮助是另一上下文）、知识库文档（索引语料）

**通用 Markdown 文档弹窗**：
与知识文档弹窗同阅读体验的宿主 UI；可打开扩展操作手册等本机/包内 md。手册场景纯渲染，不走 vault chip / 解锁。
_Avoid_: KnowledgeDocDialog（仅知识服务索引根）、外置浏览器

**网关 sidecar**：
file-gateway 扩展由托管依赖拉起或附着的 `awam-resource-gateway` 常驻进程。
_Avoid_: 后端（歧义）、Gateway adapter、外部 App

**Gateway adapter**：
资源网关内发现的数据源实现（如 rclone、Prowlarr、Docker）；多数依赖本机另装的外部 App，不进托管依赖 feed。
_Avoid_: 网关 sidecar、托管服务、file-gateway 后端（单称）

**config-mode / 连接模式**：
托管依赖的一种模式：连接远程或本机已有实例、不拉起进程。默认入口，现有能力保留；Settings→高级 退化为此模式的「连已有实例」。其远程地址**不受 allow-list 限制**（有意不对称：allow-list 只约束 managed-mode 产物来源）。
_Avoid_: 托管、离线、远程商店

**managed-mode / 托管模式**：
托管依赖的一种模式：由 AFM 拉起/守护本机自带的产物（由 AFM 集成方自构建；knowledge 内置、file/tool-manager 首启用从自有 feed 拉取，见 ADR 0022）。**运行时按 per-artifact 声明解析（shared-first + 自带优先）**：产物 `runtime: self` 用它自带的解释器，否则用 AFM 的共享运行时。停止/重启只作用于 AFM 自己 spawn 且记录 pid 的进程。自构建产物**跳过 versionCompat 内部门**（构建时锁定版本）。
_Avoid_: 附着、远程连接、守护全部实例、下载第三方 GitHub release 资产、把 spawned_pid/health 并入 InstalledPackRecord

**自带产物 / runtime: self（隔离档）**：
`SidecarContribution` 的一种运行时来源声明：该产物自带解释器与依赖的隔离包（PyInstaller onefile / 含 `.venv` 的 zip / wheel+launcher），spawn 时用它自带的，不碰共享环境。原 R3「每依赖一律自带隔离产物」的默认地位已降为**可选档**——跨仓「统一 Python+mcp 版本」落地后，默认走共享运行时，自带只用于个别无法/不愿对齐版本的产物（逃生口）。仍是 AFM 集成方自构建、登记摘要。
_Avoid_: 系统 Python 直跑源码、预打包单一 exe（措辞不准确）、自由运行时、上游仓各自产 release

**共享运行时 / Shared Runtime**：
由 AFM 统一提供、多个同类产物共用的解释器环境：一套共享 Python 环境（承载 file + tool-manager，前提是二者 Python 与 `mcp` 版本已对齐）+ 一套共享 Node 运行时（若 knowledge 回退到 Node 服务时使用）。Python 与 Node 不能合成一个，故至多两种运行时。注：**现状下 knowledge 与 file/tool 一样以 `runtime: self` PyInstaller onefile 分发，并非 Node 特例**（见 ADR 0024）；Node 共享运行时为后续演进项。`runtime: shared(python|node)` 的产物只含 wheel/源码薄产物，由共享解释器执行。**precedence 规则：自带则用自带，否则用共享。** 前置成本 = mcp 跨大版本迁移 + 共享 venv 的可重定位打包（不能直接 zip 分发）。
_Avoid_: 单一全局运行时（不存在，至少 Python+Node 两套）、把 venv 当可重定位 zip 直接发、用共享 env 跑自带 onefile


**attach-or-spawn / 先附着否则拉起**：
依赖解析优先级：先探 config-mode 实例，健康即附着；不健康或未配置才走 managed-mode 拉起。是带 fallback 的偏好，非互斥开关（沿用 ADR 0013）。
_Avoid_: 二选一模式、互斥开关

**白名单商店 / Store allow-list**：
非自由商店：现语义收窄为 **AFM 自有发布通道**——AFM 作为集成方自构建产物并发布，仅 AFM 受批准来源；不再开放第三方 GitHub 仓库/直链、不再依赖上游 release job（ADR 0022 取代 0019 下载条款）。`config-mode` 不在此约束内。保留本机 zip/目录兜底。
_Avoid_: 自由商店、marketplace 投稿、任意远程拉取、约束 config-mode 地址、下载第三方 GitHub 产物

**集成方构建 / Integrator Build**：
AFM 承担 integrator 角色：用 per-OS CI agent 从各依赖仓源码（submodule 锁 tag/SHA）in-tree 构建产物、维护共享运行时、登记摘要、打进对应 Feature Pack 的 sidecar、经自有 feed 发布；把「协调上游产 release 的跨仓成本」换成「AFM 扛多语言×多 OS 构建矩阵 + CVE 重 pin 重建 + 一次 mcp 跨大版本迁移」。
_Avoid_: 二进制再分发、上游自产 release、AFM 内联跑 Python/Node 源码（指在 AFM 主进程内）

