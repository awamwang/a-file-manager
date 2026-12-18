# 扩展 GUI 可用性审计

> **历史快照（审计日期 2026-12-08）**：下表记录当时盘点出的缺口；其中多项已在后续实现中关闭——
> 操作手册入口（四个扩展自有页 + 商店已安装行，通用 Markdown 弹窗；手册唯一来源 `packs/<id>/docs/usage.md`，ADR 0041）、
> knowledge 扩展页内嵌建库作业与只读探测/源 id 派生（ADR 0043）、`contributions.config` 的 `folder` 类型与文件/文件夹选取、
> ditto 单条添加与重启服务、file-gateway Prowlarr 配置。现状以 [external-behavior-baseline-coverage.md](./external-behavior-baseline-coverage.md)
> 与 [ADR 0041](./adr/0041-extension-usage-handbook-in-pack-ui.md) / [ADR 0043](./adr/0043-knowledge-source-id-derived-and-build-probe.md) 为准；下表保留作差距台账出处。

验收口径（2026-12-08 grill）：**终端用户在 AFM 扩展界面内完成每个扩展的用户主路径，不要求命令行**；允许依赖真外部 App，但扩展自有常驻服务须由托管依赖启停。权威决策见 [ADR 0040](./adr/0040-extension-gui-zero-cli-and-knowledge-build-job.md)、[ADR 0041](./adr/0041-extension-usage-handbook-in-pack-ui.md)；术语见 [glossary-feature-pack.md](./glossary-feature-pack.md)。

判定：

| 标记 | 含义 |
|------|------|
| 完备 | 扩展页可完成该步 |
| 弱 | 有控件但不完整（如手输路径、无向导） |
| 仅 CLI | 文档/实现要求终端 |
| 外部 App | 本机另装的第三方程序；不算 CLI 缺口 |
| 托管服务 | 扩展 sidecar；须由 AFM 托管启停，**不算**外部 App |

---

## 1. `awam.knowledge`（标杆）

| 旅程步骤 | 判定 | 现状 |
|----------|------|------|
| 安装 / 启用 | 完备 | `/extensions` Packs |
| 启停检索服务 | 完备 | `KnowledgeView` + `managed_dependency_ensure` |
| 索引配置（URL/token/dataRoot/sourceId/vault/preload） | 弱 | 8 字段 `PackConfigForm`；路径为 string，无文件夹选取 |
| 选真源 | 仅 CLI | wizard/entry `--source`；AFM 无控件 |
| 选工作副本（data_root + id） | 仅 CLI / 弱 | 管道侧无 GUI；扩展页 `dataRoot`/`SourceId` 是**索引配置**，非建库向导 |
| 建库作业 dry-run / apply（默认同步即增量） | 仅 CLI | `entry --dry-run` / `--apply` → `km_pipeline` |
| 搜索 / 读文档 / vault | 完备 | 搜索面板 + `KnowledgeDocDialog` |
| 操作手册入口 | 缺 | 有 `upstream/.../docs/usage.md`，扩展页无入口；且须打进安装包（ADR 0041） |

**缺口优先级（实现序建议）**

1. 知识扩展页内嵌**建库作业**区：真源、工作副本、dry-run/apply；调用已融合的 entry/pipeline；非常驻、非 ManagedDependency。
2. `contributions.config` 增加 `folder`（或 path）+ 通用选取；建库路径走向导，索引侧可回填/手输。
3. 操作手册：安装包根 `docs/usage.md` 存在则显示入口，通用 Markdown 弹窗打开（无 vault chip）。

---

## 2. `awam.tool-runtime`

| 旅程步骤 | 判定 | 现状 |
|----------|------|------|
| 安装 / 启用 / 启停 | 完备 | |
| 配 | 完备 | 页内配置；清单无 `contributions.config` |
| 用（列工具 / Schema 调用） | 完备 | |
| 具体工具落地 | 外部 App | winget / Everything 等本机工具 |
| MCP 独立客户端 | 外部 App | 非 AFM 主路径 |
| 操作手册 | 缺 | 同约定，无 UI 入口 |

**最大缺口：** 手册入口；无零 CLI 主路径断裂（排障用终端不算）。

---

## 3. `awam.file-gateway`

| 旅程步骤 | 判定 | 现状 |
|----------|------|------|
| 安装 / 启用 | 完备 | |
| 启停**网关 sidecar** | 完备 / 托管服务 | `FileGatewayView` + managed dependency |
| 配（Prowlarr Key 等） | 弱 | 仅少量 config；多数 adapter 靠 PATH/env |
| Providers / `awam://` | 完备 | |
| rclone / Everything / Prowlarr / qB / Docker / WSL / kopia 等 | 外部 App | Gateway **adapter**，本机另装；**不是** sidecar |
| 操作手册 | 缺 | 同约定 |

**最大缺口：** adapter 可执行路径几乎无 GUI；手册入口。勿把 sidecar 与 adapter 混称「后端」。

---

## 4. `awam.ditto`

| 旅程步骤 | 判定 | 现状 |
|----------|------|------|
| 安装 / 启用 / 启停 | 完备 | |
| `db-path` | 弱 | string 手输，无文件夹选取 |
| 写库 | 完备 + 外部 App | 须本机 Ditto；写库前退出进程（页内可提示） |
| 操作手册 | 缺 | `packs/ditto/docs/usage.md` 已在包侧，仍无 UI 入口 |

**最大缺口：** `folder` 选取 + 手册入口。

---

## 5. 横切缺口

| 项 | 判定 | 说明 |
|----|------|------|
| 配置 `kind: folder` | 缺 | 仅 string/secret/number/boolean/enum |
| 通用 Markdown 文档弹窗 | 缺 | `KnowledgeDocDialog` 只读知识服务索引根 |
| 操作手册打进 feed 包 | 待验 | 约定 `docs/usage.md`；upstream 三包手册在子模块，安装产物须含相对包根副本 |
| 脱敏 = 托管依赖 | 否（保持） | ADR 0020；改的是 GUI 触发面，不是常驻进程 |

---

## 6. 与旧文档的冲突（刻意废止/收窄）

| 旧口径 | 新口径 |
|--------|--------|
| AFM 不感知真源路径（ADR 0016 等检索侧表述） | **检索/定位**仍可不写死索引绝对路径；**建库作业**必须在扩展页配置真源与工作副本 |
| 脱敏仅 CLI / 非产品 GUI | 建库作业须在 knowledge 扩展页可完成 |
| usage.md 仅仓库文档 | 亦为安装包内操作手册，扩展页可打开 |

本文是差距台账，不是实现规格；实现须另带 ADR 0025 基线测试。
