# Glossary Map

## Contexts

- [核心概念（Core Concepts）](./docs/glossary-core-concepts.md)：工作组 / 项目 / AI 功能 / 收藏，以及外接存储的设备 / 卷 / 可移动卷 / 驱动器的权威定义；界面描述、上手提示与帮助文档的共同真相源。
- [AI Add-on（Skills / MCP）](./GLOSSARY.md)：面向 Agent 的公共库与按项目分发；权威源是 AFM 中央仓库。
- [Feature Pack / 工具管理运行时](./docs/glossary-feature-pack.md)：可后装产品附加包，以及 AFM 对本机工具网关的薄客户端面。
- [Ditto 扩展](./docs/glossary-ditto-extension.md)：把 AFM 中央仓库的 Library Skill 路径写入本机 Ditto 剪贴板条目的扩展上下文。
- [VS Code 式扩展宿主（Extension Host v2）](./docs/glossary-extension-host.md)：清单声明 + 独立进程执行插件代码 + 注入 afm API + Webview；脚本型/服务型/纯 UI 三档与版本适配口径。
- [Core 搜索面板（Search Palette）](./docs/glossary-search-palette.md)：Ctrl+Shift+P 的统一检索入口，按搜索源分组并组合范围。
- [语音输入套件（Voice Input Suite）](./docs/glossary-voice-input.md)：全应用「说话转文字」能力：统一语音服务 + 可配置引擎；当前唯一接入点是搜索面板。
- [帮助与导引（Help & Guidance）](./docs/glossary-help-guidance.md)：应用内帮助体系：帮助文档 / 上手提示 / 引导教学三层；共用一份声明式导引定义，供新特性沿用。
- [快捷键引导（Shortcut Guide）](./docs/glossary-shortcut-guide.md)：按住修饰键在已有可见目标上就地叠加数字徽标/键名提示；原地徽标形态、两个数字家族先行、settings 总开关。
- [应用自更新（App Self-Update）](./docs/glossary-app-update.md)：AFM 自身安装包的在线替换；Release Host / 更新清单 / 优选源 / Flavor 与版本通道的口径。
- [任务中心（Task Center）](./docs/glossary-task-center.md)：右下角文件操作状态区；「进行中 / 记录」两个列表与打断语义的权威定义。
- [文件夹拆解与按前缀合并（Folder Flatten & Prefix Merge）](./docs/glossary-folder-flatten-merge.md)：快捷工具入口、拆解（原地拍平 / 深度上限 / 拼原路径）、合并（共同前缀分组 / 前缀剥离 / 可编辑预览）。

## Relationships

- **AI Add-on ↔ 工具管理运行时**：互不吞对方权威源。AI 只管配置分发到 Agent Target；工具管理运行时只做本机列举与调用。
- **Feature Pack → 两上下文**：AI Pack 与工具管理 Pack 都是 Feature Pack；安装/启停/权限由 ExtensionHost（Pack 壳）承担，不叫商店。
- **Core → Feature Pack**：Core 提供贡献点（侧栏/路由、命令、权限声明、sidecar 启停）；Pack 未安装时精简版不打包对应能力。
- **工具管理运行时 → 工具管理网关**：运行时是薄客户端；网关可附着已有进程或由 Pack 拉起 sidecar。
- **Open tool ↔ 工具管理运行时**：长期并存；IDE 预设不迁入网关目录。
- **ExtensionHost ↔ 工具管理运行时**：前者管 Pack 安装启停；后者是使用面（独立侧栏）。
- **Core 搜索面板 → 工具管理运行时**：面板只列工具/能力并跳转预选；能力执行与破坏性确认留在工具运行时页面。
- **Core 搜索面板 → Feature Pack**：Pack 可声明静态条目，统一进「扩展」搜索源；面板不调用 Pack 运行时查询。
- **Core 搜索面板 → 语音输入套件**：面板是套件当前唯一接入点（语音搜索配置、麦克风按钮、快捷键），经语音服务调用；识别文本回填面板输入框，检索仍走面板既有链路，不旁路。
- **核心概念 → 帮助与导引 / 界面文案 / i18n**：工作组、项目、AI 功能、收藏的定义以核心概念术语表为真相；上手提示、界面描述与帮助文档「它是什么」统一措辞，六语对齐。
- **核心概念「项目」→ AI Add-on「Project Workspace」**：前者是使用者视角的概念升级（升级自工作组、创建工作目录并建立 AI 开发基础结构）；后者是 AI Add-on 上下文中承载 MCP/Skills 部署落点的工作区目录，两者不互相吞并。
- **应用自更新 ↔ Feature Pack / 托管依赖**：三条升级线互不代劳；自更新只替换 AFM 本体，不动已装 Pack 与其 sidecar。
- **应用自更新 → 版本通道**：通道决定「哪些版本算升级」；Flavor 决定「朝哪个包升」，两者不得互相替代。
- **任务中心 ↔ 核心概念「项目」**：任务中心管文件操作（进行中 / 记录），项目任务只存在于项目目录的 `tasks.json`；两者是不同概念，不得混称「任务列表」。
- **Ditto 扩展 → AI Add-on**：条目来源是中央仓库的 Library Skill 路径；扩展不改动 Skills 库本身。
- **Ditto 扩展 → Feature Pack / 工具管理运行时**：Ditto 扩展是 `afm-extension.1` 的 service 型扩展，安装/启停归 ExtensionHost，不新增宿主命令。
- **Extension Host v2 ↔ Feature Pack**：前者是后者的下一代（ADR 0037）；Feature Pack 的「UI + onefile sidecar」形态在 v2 下拆为脚本型 / 服务型 / 纯 UI 三档。安装/启停仍归 ExtensionHost，但代码执行归 Extension Host v2 独立进程，不进 AFM 主进程。
- **Extension Host v2 ↔ 共享运行时**：脚本型插件优先用平台 Python（含版本自检），不满足才 AFM 自装固定版本；服务型插件继续沿用 `runtime: self`/`shared` 档（ADR 0022）。共享运行时是版本适配的载体。
- **Extension Host v2 ↔ 三种旧扩展**：不向后兼容——AFM 升级后检测旧扩展并引导重装；Feature Pack → 三档之一，AI Add-on（Skills/MCP）→ 新宿主下配置分发，Open tools → 声明式贡献点。
- **Extension Host v2 ↔ Webview / 钩子**：页面用 Webview 隔离实现（仅扩展自己的页面 + 扩展设置页），经 postMessage → Extension Host → RPC → 宿主 API；钩子是宿主定义的事件点、插件订阅，与「激活事件」不是同一概念。
- **Feature Pack ↔ 建库作业**：知识扩展页可触发建库作业（真源→工作副本）；作业不是托管依赖。检索仍走搜索面板知识内容源，只消费工作副本。
- **Feature Pack ↔ 操作手册**：安装包根 `docs/usage.md` 为操作手册；扩展自有页可开通用 Markdown 文档弹窗。与帮助与导引上下文、知识库语料文档分开。
- **file-gateway 网关 sidecar ↔ Gateway adapter**：前者托管启停；后者（rclone 等）是真外部 App，不进托管 feed。
