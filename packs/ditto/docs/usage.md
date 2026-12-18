<!-- SPDX-License-Identifier: MIT -->
# awam Ditto 扩展使用指南（`awam.ditto`）

> 本指南讲「把本扩展装进 A File Manager（AFM）并使用」，面向最终用户与集成者。
> 本扩展为 **in-place 扩展**：源码随 AFM 仓库维护在 `packs/ditto/src`，无独立上游仓库。
> 四个 AFM 官方扩展的使用指南统一放在各自项目的 `docs/usage.md`。

## 1. 扩展定位

把 AFM 中央仓库（AI Library Skill）的 Skill 路径写成**本机 Ditto 剪贴板条目**，并用 Ditto
原生的「禁止自动删除」属性保护；写库前自动备份 Ditto 数据库，备份可在扩展页管理清除。
设计决策见 ADR 0038（直写 Ditto SQLite）与 ADR 0039（页面经宿主 Webview 桥只读 AI 目录，
写库由扩展自身服务完成）。

- 条目身份独立于路径文本（`afm:ditto:` 标记）：Skill 路径变化后点「更新」仍能定位并刷新
  同一批条目，而不是重复添加；
- 只写扩展自己管理的条目，不接管 Ditto 自身的剪贴板捕获。

## 2. 前置要求

- 本机已安装 [Ditto](https://ditto-cp.sourceforge.io/)；
- 数据库路径默认读注册表 `HKCU\Software\Ditto\DBPath3`（可在配置里显式指定）；
- **写库（添加 / 更新）时 Ditto 必须完全退出**——运行中会拒绝并提示（错误码 `ditto-running`）；
  只读状态（`/status`）不受限制。

## 3. 安装与启用（AFM 内）

1. 打开 AFM「扩展」页，进入商店，安装 **awam Ditto 剪贴板桥**（`awam.ditto`）；
2. **安装即启用**：装完直接落 `Enabled`；同一个 id 再装一次就是更新。

## 4. 功能与入口

扩展页「Ditto」分区（扩展自带 Webview 页面）：

| 操作 | 说明 |
| --- | --- |
| 启动 / 重启服务 | 拉起扩展自身回环服务（`managed_dependency_ensure`）；服务已在运行时按钮变为「重启」（停掉自启实例再拉起，使改过的配置生效）。页面同时显示在线状态、服务地址、当前数据库路径与受管条目数 |
| 刷新连接 | 重新读取托管健康状态与 `/status`（含 Ditto 是否在运行、备份列表） |
| 添加 / 更新（全量） | 把下方技能清单全部写入 Ditto：首次为「添加」，已有受管条目时为「更新」；返回 added / updated 计数，写库前自动生成 `.bak-<时间戳>` 备份 |
| 单条添加 | 技能清单每行右侧可单独写入该 Skill 路径（幂等，已存在则为更新），同样先备份；全量与单条都走 `POST /sync` |
| 技能清单 | 来自 AFM 中央仓库的 Library Skill（经宿主 AI 只读命令 `ai_skills_library_get` 读取，ADR 0039）；中央仓库还没有 Library Skill 时显示空状态提示 |
| 备份管理 | 默认折叠列表展示写库前备份（名称 / 大小 / 时间），支持单项或全部清除；清除经确认后**移入回收站**（可恢复），且只影响本扩展生成的备份 |

## 5. 配置

| 配置项 | 设置键 | 说明 |
| --- | --- | --- |
| Ditto 服务地址 | `power.awamDittoServiceUrl` | 随托管端口回退生成，只读 |
| Ditto 服务口令 | `power.awamDittoServiceToken` | 本机回环调用的可选口令，留空则不校验 |
| Ditto 数据库路径 | `power.awamDittoDbPath` | 留空则读注册表 `HKCU\Software\Ditto\DBPath3` |

## 6. 后端服务与端口

| 项 | 值 |
| --- | --- |
| sidecar | `awam-ditto-http`：`src/awam_ditto/__main__.py`（stdlib 零依赖） |
| 默认监听 | `http://127.0.0.1:18793`（`AWAM_DITTO_PORT`，冲突时宿主顺延） |
| 鉴权 | 可选 `X-AFM-Token` 头（`hmac.compare_digest` 校验） |
| 端点 | `GET /health`、`GET /status`、`POST /sync`、`POST /backups/clear` |

## 7. 故障排查

- **页面显示离线**：点「启动服务」；仍失败看托管状态 `lastError`，或终端直跑
  `python -m awam_ditto` 复现（`PYTHONPATH=src`）。
- **提示「Ditto 正在运行」**：完全退出 Ditto（含托盘）后再点「添加 / 更新」。
- **找不到数据库**：确认 Ditto 已在本机运行过至少一次；或显式配置「Ditto 数据库路径」。
- **服务口令 403**：页面读取的口令与 `power.awamDittoServiceToken` 不一致时重新保存配置。

## 8. 相关文档

- AFM 侧：`docs/glossary-ditto-extension.md`（领域词汇）、`docs/adr/0038`、`docs/adr/0039`、
  `docs/feature-pack-format.md`（扩展清单与分发格式）
