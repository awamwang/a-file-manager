<!-- SPDX-License-Identifier: MIT -->
# awam 工具运行时扩展使用指南（`awam.tool-runtime`）

> 本指南讲「把本扩展装进 A File Manager（AFM）并使用」，面向最终用户与集成者。
> 开发文档（独立运行、二次开发与 MCP 客户端配置）见上游 `awam-tool-manager` 仓库 README；此处只说明安装产物内的使用方式。

## 1. 扩展定位

在 AFM 内连接本机**工具管理网关**，列出已注册工具及其能力，并在扩展页内填写参数、预览并执行调用（读 / 写 / 破坏性能力按风险等级提示）。

- 网关服务由扩展包内 Python 回环 HTTP 提供（默认 `127.0.0.1:18778`），源码随包分发、由共享 Python 运行时执行；
- 托管模式下网关地址由 feed 固定、扩展页只读；非托管时可自行修改网关 URL；
- 全局搜索「工具」源可按工具名 / 能力名检索（描述不参与匹配），选中后带 `?tool=<id>&capability=<id>` 深链进入本页并预选。

## 2. 前置要求

- AFM 已安装本扩展（`awam.tool-runtime`）并启用；
- 工具清单与网关实现由上游 `awam-tool-manager` 提供，打包时源码 `src/`、运行数据 `data/` 与文档 `docs/` 一并进入安装目录（缺 `data/` 会导致工具列表为空）；
- 其余运行参数由 feed / 共享 Python 运行时托管，无需手工安装依赖。

## 3. 安装与启用（AFM 内）

1. 打开 AFM「扩展」→ Packs，从商店安装 **awam 工具运行时**（`awam.tool-runtime`）；
2. 安装落盘到本机 `feature-packs/awam.tool-runtime`，其中包含本文件（`docs/usage.md`）；
3. 在扩展页点击「连接 / 启动」：未运行时拉起网关，已有实例则附着；服务已在运行时按钮变为「重启」（停掉自启实例再拉起，使改过的配置生效）。

## 4. 功能与入口

扩展页「工具运行时」分区（扩展自带 Webview 页面）：

| 操作 | 说明 |
| --- | --- |
| 网关状态 | 展示是否可达、版本号及不可达原因 |
| 连接 / 启动 | 托管拉起或附着 sidecar；已运行则为「重启」 |
| 工具列表 | 按名称 / id / kind / 描述筛选；选中工具后查看其能力 |
| 能力 | 每项能力带风险标签（只读 / 写入 / 破坏性）与描述 |
| 调用能力 | 按 JSON Schema 渲染参数表单（可切到 JSON 编辑）；先「预览」再「执行」，破坏性能力执行前需确认 |
| 本服务配置 | 网关地址（托管只读，非托管可改并保存重连） |
| 命令面板 / 深链 | `tool-runtime.open` 跳转本页；搜索深链 `?tool=…&capability=…` 预选工具与能力 |

## 5. 配置

本扩展没有清单级配置项；网关自身的运行配置在「工具运行时」页内读写（宿主命令 `tool_runtime_get_config` / `tool_runtime_set_config`），持久化在 `%LOCALAPPDATA%\.awam-tool-manager\`（可用 `AWAM_RUNTIME_DIR` 覆盖）。

| 项 | 说明 |
| --- | --- |
| 网关地址 | 非托管时可改并「保存并重连」；托管模式由 feed 固定、只读 |

## 6. 后端服务与端口

| 项 | 值 |
| --- | --- |
| sidecar | `awam-tool-manager`：`src/server.py --transport http` |
| 默认监听 | `http://127.0.0.1:18778`（`AWAM_HTTP_PORT`，被占用时 AFM 侧按托管规则顺延） |
| 探活 | `GET /health`（免鉴权） |
| MCP | 同端口 `/mcp`（Streamable HTTP，Bearer token 由托管注入）；stdio 模式见上游 README |

## 7. 故障排查

- **页面离线 / 工具列表为空**：点「连接 / 启动」；仍失败看托管状态 `lastError`，或终端直跑 `python src/server.py --transport http` 复现。确认 `data/` 已随包带上。
- **端口冲突**：18778 被占用时托管启动失败或顺延；自定义端口设 `AWAM_HTTP_PORT`。
- **能力调用被拒**：破坏性操作需在执行前确认；只读能力可直接执行。
- **MCP 客户端连不上**：stdio / HTTP 配置样例见上游 README。

## 8. 操作手册与相关文档

- 扩展页「操作手册」按钮打开的是**本安装包内的** `docs/usage.md`（通用 Markdown 文档弹窗）；与工具执行、搜索深链无关（ADR 0041）。
- AFM 侧：`docs/feature-pack-format.md`、`docs/glossary-extension-host.md`；上游 `awam-tool-manager` README（已登记工具 / MCP 客户端配置）。
