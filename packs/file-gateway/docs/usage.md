<!-- SPDX-License-Identifier: MIT -->
# awam 资源网关扩展使用指南（`awam.file-gateway`）

> 本指南讲「把本扩展装进 A File Manager（AFM）并使用」，面向最终用户与集成者。
> 开发文档（MCP 能力、资源路由、二次开发）见上游 `awam-file` 仓库 README；此处只说明安装产物内的使用方式。

## 1. 扩展定位

在 AFM 内提供**统一资源网关**（MCP + 本地 HTTP，默认 `127.0.0.1:18787`）：其它扩展与宿主能力通过该服务访问受控的文件与资源接口。

- 网关服务由扩展包内进程提供，地址在扩展页展示；
- 托管模式下服务 URL 由 feed 声明、在扩展页只读；config-mode（providers/gateway）可附着到用户自跑的实例，二者共用 `127.0.0.1:18787`；
- 详细 MCP 能力与路由见上游 `awam-file` 项目文档。

## 2. 前置要求

- AFM 已安装本扩展（`awam.file-gateway`）并启用；
- 需要 Prowlarr 索引器接入时，在扩展页配置 Prowlarr API Key（保存后重启网关生效）；
- 其余运行参数由 feed / 共享 Python 运行时托管，无需手工安装依赖。

## 3. 安装与启用（AFM 内）

1. 打开 AFM「扩展」→ Packs，从商店安装 **awam 资源网关**（`awam.file-gateway`）；
2. 安装落盘到本机 `feature-packs/awam.file-gateway`，其中包含本文件（`docs/usage.md`）；
3. 在扩展页点击「连接 / 启动」拉起托管网关；服务已在运行时按钮变为「重启」（停掉自启实例再拉起，使改过的配置 / 环境变量生效）。

## 4. 功能与入口

扩展页「资源网关」分区（扩展自带 Webview 页面）：

| 操作 | 说明 |
| --- | --- |
| 网关服务 | 展示在线 / 离线、服务地址，以及是否由 feed 托管（托管时地址只读） |
| 连接 / 启动 | `managed_dependency_ensure` 托管拉起 sidecar；已运行则为「重启」 |
| 刷新 | 重新读取托管健康状态 |
| 本服务配置 | 填写网关地址（托管只读）与 Prowlarr API Key；保存后重启网关生效 |

## 5. 配置

| 配置项 | 设置键 / 环境变量 | 说明 |
| --- | --- | --- |
| file 网关地址 | `power.awamGatewayUrl` | 由托管端口自动生成，托管模式只读 |
| Prowlarr API Key | `AWAM_PROWLARR_API_KEY`（由配置注入） | 网关访问 Prowlarr 索引器所用密钥；留空则 Prowlarr 后端不可用，保存后重启网关生效 |

## 6. 后端服务与端口

| 项 | 值 |
| --- | --- |
| sidecar | `awam-resource-gateway`：`src/awam_resource_gateway/__main__.py http` |
| 默认监听 | `http://127.0.0.1:18787`（`AWAM_GATEWAY_PORT`，被占用时 AFM 侧按托管规则顺延） |
| 运行环境 | 共享 Python 运行时（`PYTHONPATH=src`），源码随 pack 分发 |

## 7. 故障排查

- **页面显示离线**：点「连接 / 启动」；仍失败看托管状态 `lastError`，或终端直跑 `python src/awam_resource_gateway/__main__.py http` 复现（`PYTHONPATH=src`）。
- **Prowlarr 索引不可用**：确认已填写 Prowlarr API Key 并重启网关。
- **端口冲突**：18787 被占用时托管启动会失败或顺延；自定义端口设 `AWAM_GATEWAY_PORT`。

## 8. 操作手册与相关文档

- 扩展页「操作手册」按钮打开的是**本安装包内的** `docs/usage.md`（通用 Markdown 文档弹窗，ADR 0041）。
- AFM 侧：`docs/feature-pack-format.md`（扩展清单与分发格式）、`docs/glossary-extension-host.md`；上游 `awam-file` README（MCP 能力与路由）。
