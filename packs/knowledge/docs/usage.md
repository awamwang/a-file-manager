<!-- SPDX-License-Identifier: MIT -->
# awam 知识库扩展使用指南（`awam.knowledge`）

> 本指南讲「把本扩展装进 A File Manager（AFM）并使用」，面向最终用户与集成者。
> 开发文档（索引根约定、脱敏管道、召回评测）见上游 `awam-knowledge` 仓库 README；此处只说明安装产物内的使用方式。

## 1. 扩展定位

在 AFM 内提供**工作副本**内容的本地检索后端：搜索面板的知识源经托管服务读取已建库索引，不在 AFM 内直接挂载明文真源目录。

- 检索服务由扩展包内的 Python 回环 HTTP 服务提供（默认 `127.0.0.1:18790`，纯 stdlib，无第三方依赖）；
- 建库作业（真源 → 脱敏工作副本 → 索引）在扩展页以 GUI 提供，与索引配置分区展示（ADR 0040）：先试运行再正式建库，默认增量同步；
- 索引根为「数据根 / 源 id」下的工作副本；源 id 按真源路径末两级自动派生、写回设置，无需手填（ADR 0043）；
- 服务拒绝直接索引真源目录。

## 2. 前置要求

- AFM 已安装本扩展（`awam.knowledge`）并启用；
- 已配置（或即将通过建库作业派生）**工作副本**数据根（`power.awamKnowledgeDataRoot`）与源 id；
- 真源目录与工作副本须是不同的路径；
- 需要掩码密钥交互时，还须配置保险库三项（脚本路径 / 通道口令 / 源 id）。

## 3. 安装与启用（AFM 内）

1. 打开 AFM「扩展」→ Packs，从商店安装 **awam 知识库**（`awam.knowledge`）；
2. 安装即落盘到本机 `feature-packs/awam.knowledge`，其中包含本文件（`docs/usage.md`）；
3. 在扩展页点击「连接 / 启动」拉起托管检索服务；服务已在运行时按钮变为「重启」（停掉自启实例再拉起，使改过的 `KM_*` 配置生效）。

## 4. 功能与入口

扩展页「知识库」分区（扩展自带 Webview 页面），自上而下分四段：

| 操作 | 说明 |
| --- | --- |
| 服务状态 | 展示在线 / 离线、服务地址；索引根 / 保险库是否已配置 |
| 连接 / 启动 | `managed_dependency_ensure` 托管拉起 sidecar；已运行则为「重启」 |
| 建库作业 | 选真源目录 → 自动派生源 id 与工作副本 → 先「试运行（dry-run）」预览，再「正式建库（apply）」；默认增量同步，已建库则按钮为「更新库」。可「保存目录」把真源 / 工作副本 / 源 id 记入设置。派生源 id 与既有库不一致时会给出换源警告 |
| 搜索笔记 | AFM 全局搜索面板选择知识源，Enter 打开单实例知识文档弹窗（索引内 md） |
| 命令面板 | `knowledge.open` 跳转扩展页「知识库」分区 |
| 本服务配置 | 底部配置表单：地址 / 口令（托管只读）、数据根、源 id、保险库字段、预加载开关等 |

> 改过连接参数后服务不会自动重启；页面会提示点「重启服务」使新 `KM_*` 环境变量生效（ADR 0043）。

## 5. 配置

| 配置项 | 设置键 | 说明 |
| --- | --- | --- |
| 知识库服务地址 | `power.awamKnowledgeServiceUrl` | 托管端口自动生成，只读 |
| 知识库服务口令 | `power.awamKnowledgeServiceToken` | 托管注入，只读 |
| 知识库数据根 | `power.awamKnowledgeDataRoot` | `KM_DATA_ROOT`，索引根为「数据根 / 源 id」 |
| 知识库源 id | `power.awamKnowledgeSourceId` | `KM_SOURCE_ID`，按真源自动派生、建库写回，无需手填 |
| 保险库脚本路径 | `power.awamKnowledgeSecretScript` | `KM_SECRET_SCRIPT`，指向脱敏体系 `agent_secret.py` 人机通道 |
| 保险库通道口令 | `power.awamKnowledgeSecretAgentToken` | `KM_SECRET_AGENT_TOKEN` |
| 保险库源 id | `power.awamKnowledgeSecretId` | `KM_SECRET_ID` |
| 预加载知识库 Provider | `power.providerPreloadKnowledge` | 默认开：启动时预加载知识 Provider |
| 建库真源目录 | `power.awamKnowledgeBuildSourcePath` | 建库作业选中的真源，持久化供下次使用 |
| 建库工作副本目录 | `power.awamKnowledgeBuildWorkCopyPath` | 建库作业落点，默认「数据根 / 源 id」 |

## 6. 后端服务与端口

| 项 | 值 |
| --- | --- |
| sidecar | `awam-knowledge-http`：`src/awam_knowledge/__main__.py`（共享 Python 运行时，`PYTHONPATH=src`） |
| 默认监听 | `http://127.0.0.1:18790`（`KM_SERVICE_PORT`，被占用时顺延） |
| 索引根约定 | `KM_DATA_ROOT / KM_SOURCE_ID` 工作副本；拒绝真源 |
| 检索接口 | `POST /search`（命中块做「见保险库 / [REDACTED:]」引用提取）；`POST /doc`（索引内文档全文） |
| 保险库接口 | `POST /vault/status`、`/vault/reveal`、`/vault/unlock`、`/vault/lock` |

## 7. 故障排查

- **服务离线**：点「连接 / 启动」；仍失败看托管状态 `lastError`，或终端直跑 `python src/awam_knowledge/__main__.py` 复现（`PYTHONPATH=src`，并按需设置 `KM_*` 环境变量）。
- **检索无结果 / 索引为 0**：确认数据根 / 源 id 指向脱敏工作副本（真源会被拒绝），且已通过建库作业「正式建库」；刚改过数据根 / 源 id 时点「重启服务」。
- **建库失败**：查看结果行的退出码与输出；真源不能与数据根、工作副本相同；换源时注意旧 token 可能无法还原。
- **保险库引用不可用**：检查脚本路径 / 通道口令 / 源 id 三项；`BW_SESSION` 随进程环境透传（Bitwarden 外部命令密钥源）。
- **Windows 控制台 `UnicodeEncodeError`**：先 `set PYTHONIOENCODING=utf-8` 再直跑服务。

## 8. 操作手册与相关文档

- 扩展页「操作手册」按钮打开的是**本安装包内的** `docs/usage.md`（通用 Markdown 文档弹窗，无 vault chip）；搜索命中的笔记仍走知识服务读文档 API，两者通道分离（ADR 0041）。
- AFM 侧：`docs/adr/0040`（建库作业 GUI）、`docs/adr/0043`（连接参数与环境生效）、`docs/feature-pack-format.md`；上游 `awam-knowledge` README / RUNBOOK。
