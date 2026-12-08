<!-- SPDX-License-Identifier: MIT -->
# awam 资源网关扩展使用指南（`awam.file-gateway`）

> 本指南讲「把本扩展装进 A File Manager（AFM）并使用」，面向最终用户与集成者。
> 开发文档见上游仓库 README；此处只说明安装产物内的使用方式。

## 1. 扩展定位

在 AFM 内提供**统一资源网关**（MCP 与本地 HTTP）：其它扩展与宿主能力通过该服务访问受控的文件与资源接口。

- 网关服务由扩展包内进程提供，地址在扩展页展示；
- 托管模式下服务 URL 由 feed 声明，扩展页只读；
- 详细 MCP 能力与路由见上游 `awam-file` 项目文档。

## 2. 前置要求

- AFM 已安装本扩展（`awam.file-gateway`）并启用；
- 需要网关侧鉴权或存储根目录时，在扩展页「服务配置」维护。

## 3. 安装与启用（AFM 内）

1. 打开 AFM「扩展」→ Packs，从商店安装 **awam 资源网关**；
2. 安装落盘到本机 `feature-packs/awam.file-gateway`，其中包含本文件（`docs/usage.md`）；
3. 在扩展页点击「连接 / 启动」拉起托管网关。

## 4. 常用操作

| 操作 | 说明 |
| --- | --- |
| 服务状态 | 在线/离线、服务地址 |
| 连接 / 启动 | `managed_dependency_ensure` 托管拉起 sidecar |
| 服务配置 | 扩展页配置表单：地址（托管只读）及其它网关参数 |

## 5. 与操作手册弹窗

扩展页「操作手册」按钮打开的是**本安装包内的** `docs/usage.md`（通用 Markdown 文档弹窗，ADR 0041）。