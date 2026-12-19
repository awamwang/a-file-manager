# 扩展操作手册：包内 `docs/usage.md` + 扩展页/商店通用 Markdown 弹窗

各扩展面向「装进 AFM 使用」的操作手册约定为安装包根相对路径 `docs/usage.md`（与 `feature-pack-format.md` 已有路径一致）。手册须打进扩展安装产物；宿主只探测已安装扩展目录，不回退仓库 upstream 子模块路径。扩展自有注入页在文件存在时展示「操作手册」入口，用与知识文档同阅读体验的**通用 Markdown 文档弹窗**打开；不存在则不展示入口。Packs 列表（扩展商店）对**已安装且包内存在手册**的行同样展示「操作手册」入口（未安装包没有本地手册文件，不展示），复用同一通用 Markdown 文档弹窗。手册纯渲染，不走知识 vault chip / 解锁通道。不把手册塞进 `KnowledgeDocDialog` / `openKnowledgeDoc`（那条链路绑定知识服务索引根）。

**Status**: accepted

## Considered Options

- 复用 `KnowledgeDocDialog` 硬读手册：语义污染（索引相对路径 vs 包内文件），否决。
- 另起视觉无关的帮助窗：违背「同款阅读体验」，否决。
- 抽出通用 Markdown 弹窗（知识走服务读，手册走包内文件读）：采纳。

## Consequences

- feed / `pack_src` 打包须保证 `docs/usage.md` 进入 zip。
- **唯一来源（2026-12-18 收敛）**：安装包手册的权威副本是 `packs/<id>/docs/usage.md`，线上 `publish_feed`、本地 `local-feed`、ditto in-place 三条路径都读它。`PACK_UPSTREAM.include` 刻意不含 `docs`——`pack_src` 会整目录覆盖 include 列出的目录，一旦带上上游 `docs/`，包内手册就会被 upstream 那份替换，造成线上 / 本地双份漂移。upstream 子模块内的 `docs/usage.md` 只服务上游项目独立使用，改动不影响 AFM 手册。
- upstream `docs/` 中的其它开发文档（RUNBOOK / 架构评审等）不随 AFM 安装包分发。
- 商店入口（2026-12-18）：`Packs` 列表行仅 `row.installed` 且 `extension_host_pack_usage_handbook_available` 为真时展示「操作手册」按钮；未安装（`available`）行没有本地手册文件，不展示入口。
- 扩展页标题栏入口（2026-12-19）：扩展各分区在 `ExtensionsView` 面板标题栏（`ext-panel-head`）展示「操作手册」按钮；按当前激活分区 / webview 归属的 `packId` 探测 `docs/usage.md`，存在才展示，经同一通用 Markdown 弹窗打开。静态分区（仪表盘 / Packs / 提供程序）无归属扩展，不展示入口。嵌入 iframe 的扩展页自身标题栏隐藏（`embedded`），由宿主标题栏统一承担该入口。
- `_template` 可无手册；无文件即无入口，合法。
