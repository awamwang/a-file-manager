# A File Manager

[English](./README_EN.md) | 简体中文

[![license](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)](#下载与安装)
[![version](https://img.shields.io/github/v/release/awamwang/a-file-manager)](https://github.com/awamwang/a-file-manager/releases/latest)
[![stars](https://img.shields.io/github/stars/awamwang/a-file-manager?style=social)](https://github.com/awamwang/a-file-manager/stargazers)
[![downloads](https://img.shields.io/github/downloads/awamwang/a-file-manager/total)](https://github.com/awamwang/a-file-manager/releases)

为 AI 智能体打造的现代桌面文件管理器，基于 **Tauri 2 + Vue 3**，采用 Fluent 原生界面。它把双栏浏览、标签页、全局搜索，以及「工作组 / 项目」这类工作现场管理整合到一起 —— 让常用的一批位置可以一键切换、随时回到你正在处理的上下文。

快速上手三个理由：

- **双栏现场** —— 左右对照 + 多标签，一个窗口装下整个工作流；
- **工作组 / 项目** —— 一键切回你正在处理的一切，工作现场持久保留，不用来回找文件夹；
- **rclone 虚拟盘 + AI** —— 原生挂载虚拟文件系统，AI 技能 / MCP 一键部署到 Cursor、Claude Code 等客户端。

## 界面预览

<img src="docs/screenshots/demo.gif" alt="A File Manager 演示：文件浏览、工作组切换、项目结构与全局搜索" width="100%">

<details>
<summary>静态截图版（动图加载不出来时展开）</summary>

![资源管理器](docs/screenshots/explorer.png)

</details>

其他界面：

| 工作组 | 项目 |
|---|---|
| ![工作组](docs/screenshots/work-groups.png) | ![项目](docs/screenshots/projects.png) |

| AI 技能与 MCP | 扩展 |
|---|---|
| ![AI](docs/screenshots/ai.png) | ![扩展](docs/screenshots/extensions.png) |

## 开发日记（视频）

AFM 是边写边讲做出来的：从第一个文件浏览器原型，到打包、签名与分发，整个过程录成 B 站「工具开发日记」系列，共 8 集。想看重构思路、踩过的坑和每个功能为什么这么定，按顺序看即可。

| 集数 | 这一集做了什么 | 时长 |
|---|---|---|
| [Part 8](https://www.bilibili.com/video/BV19v1LzYEjr/) | 分发（主线 / Mac / 扩展）、knowledge 管理、语音输入、视图加强 | 10:01 |
| [Part 7](https://www.bilibili.com/video/BV1yGsK6REmw/) | 命令面板可搜文件与工具，快捷键全部可配；macOS 适配 | 3:06 |
| [Day 6](https://www.bilibili.com/video/BV1BuWZ6RERW/) | 文件系统 provider 全量接入，插件系统再推进一步 | 8:09 |
| [Day 5](https://www.bilibili.com/video/BV1WVW36iEf5/) | 重命名等细节打磨、性能基线、AI 组件分发 | 5:26 |
| [Day 4](https://www.bilibili.com/video/BV1d4W86zEun/) | 模块化重构、拆出 Lite 版、AI Provider 与 Skills 管理 | 4:42 |
| [Day 3](https://www.bilibili.com/video/BV1m14E6BEQ3/) | 对接系统能力，按 Windows 资源管理器基线补齐特性 | 2:00 |
| [Day 2](https://www.bilibili.com/video/BV1yT4q67Et7/) | 导航、路径栏、标签页、右键菜单；定清工作组与项目 | 5:41 |
| [Day 1](https://www.bilibili.com/video/BV1Xf4h67ED9/) | 从 Q-dir / Directory Opus 到自研：为什么要做 AFM | 7:16 |

完整合集：[B 站 · 工具开发日记 · 文件管理器](https://space.bilibili.com/3546575922006215/lists/5190308?type=series)

## 为什么选 AFM

> 基于公开资料、截至 v0.4.0；如有出入欢迎 PR 修正。

| 维度 | A File Manager | Windows 资源管理器 | Total Commander | Directory Opus |
|---|---|---|---|---|
| 双栏浏览 | ✅ | ❌ | ✅ | ✅ |
| 多标签页 | ✅ | 有限 | ✅ | ✅ |
| 工作组 / 项目现场持久化 | ✅ 独有 | ❌ | ❌ | 部分（靠配置） |
| 全局搜索 Discovery | ✅ | 基础 | 插件 | ✅ |
| rclone / 虚拟文件系统 | ✅ 原生挂载 | ❌ | 插件 | 插件 |
| 可选 AI / MCP 一键部署 | ✅ | ❌ | ❌ | ❌ |
| Fluent 原生界面 + 深浅主题 | ✅ | ✅ | 传统界面 | 可定制 |
| 多语言（中 / 英 / 日 / 德 / 法） | ✅ | 系统语言 | 语言包 | 语言包 |
| 许可证 / 价格 | GPL-3.0，免费开源 | 系统自带 | 共享软件 | 商业付费 |

## 主要功能

- **浏览与操作**：列表 / 图标视图、双栏对照、多标签页、面包屑与侧栏（驱动器、常用位置、收藏夹）；复制 / 剪切 / 粘贴、拖放、重命名、删除到回收站并可还原，支持撤销（Ctrl+Z）。
- **工作组（Work Groups）**：把一组常用文件夹存成一个「现场」，切换工作组即恢复对应的标签页；适合按客户 / 任务来回切换。
- **项目（Projects）**：从工作组创建，在磁盘上落地为真实目录，包含公共文档、工作区成员链接与 AI 技能 / MCP 配置，便于围绕一个项目持续工作。
- **全局搜索（Discovery）**：跨多个位置查找文件与应用。
- **虚拟来源与扩展**：接入 rclone、awam-file 网关等虚拟文件系统；通过 Feature Pack 注入可选的工具运行时。
- **可选 AI 能力**：AI 技能与 MCP 作为可选附加组件（另有精简版不含该部分）。
- **外观与本地化**：Fluent 设计语言、深 / 浅色主题；内置中（简/繁）、英、日、德、法多语言。

> Windows 与 macOS 双平台持续构建（见下载）；AI 技能与 MCP 为可选附加组件。

## 下载与安装

**macOS 一行安装（推荐）：**

```sh
brew install --cask awamwang/tap/a-file-manager
# 升级：brew upgrade --cask a-file-manager
```

自建 tap 不受官方 homebrew/cask 对未公证包的限制；装完自动清隔离，macOS 15+ 可直接双击打开。

**Windows（winget，审核中）：**

```sh
winget install --id Awam.AFileManager -e
```

> winget 清单 PR 仍在 Microsoft 审核中，命令暂时不可用。审核通过后本卡即激活；在此之前请从下方 Release 下载安装包。

每个 GitHub Release（由 `v*` 标签发布）都提供安装包：

| 想要的版本 | 下载 |
|---|---|
| **最新版（推荐）** | [releases/latest](https://github.com/awamwang/a-file-manager/releases/latest) |
| **全部版本 / 进化日志** | [Releases](https://github.com/awamwang/a-file-manager/releases) |

在 Release 页面下载 `*-setup.exe` 安装即可运行。同一版本通常提供两类：

- **主线版 Mainline**（默认含 AI 技能，普通正式版，建议首选）；
- **精简版 Lite**（不含 AI 附加组件，`-lite` 后缀，可选次级）；
- **Feature Pack**（虚拟文件系统等扩展玩法，按需取用）。

macOS 也可下载对应的 `.dmg` / `.app.zip`（Apple Silicon / Intel），或 Release 里的 `macos-install.sh` 一键安装脚本。签名相关说明见文末 FAQ。若你的电脑还没有 WebView2 运行环境，安装过程会自动为你补齐，无需手动处理。

## 运行环境

- **系统**：Windows 10 / 11 · macOS（见 Releases）。
- **WebView2 Runtime**：运行必需，安装程序会自动处理；也可在「设置 → 健康」里体检。
- **可选依赖**：rclone、awam-file 网关、QuickLook / PowerToys Peek、本机 IDE 等按需安装；缺什么、怎么补，「设置 → 健康」会逐项提示。

## 许可证

[GPL-3.0-or-later](./LICENSE)。个人 / 私有使用没有任何限制；再分发或商用须遵循 GPL（包括提供对应源代码）。

## 开发 / 本地运行 / 参与贡献

- 本地运行、构建、测试门禁与发版流程：[docs/development.md](./docs/development.md)
- 贡献指南与 PR 规范：[CONTRIBUTING.md](./CONTRIBUTING.md)
- 架构与功能地图：[docs/a-file-manager-feature-map.md](./docs/a-file-manager-feature-map.md)

## 常见问题

**Q：macOS 提示「无法打开，因为来自身份不明的开发者」？**

当前 macOS 包为 ad-hoc 签名（无 Developer ID / 公证）。用上面的 Homebrew 命令安装会自动清除隔离属性，装完可直接双击打开；若手动下载 `.dmg`，请按包内《打开帮助.txt》操作。

## 支持项目

A File Manager 由独立开发者维护，保持高频迭代（0.2 → 0.4）。如果它帮你省了时间：

- 在 GitHub [点个 Star](https://github.com/awamwang/a-file-manager/stargazers) 或 Watch 仓库，就是最大的动力；
- 遇到问题、想要功能，欢迎 [开 Issue](https://github.com/awamwang/a-file-manager/issues) 或提交 PR —— 见 [CONTRIBUTING.md](./CONTRIBUTING.md)。
