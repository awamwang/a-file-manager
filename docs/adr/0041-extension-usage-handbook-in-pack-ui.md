# 扩展操作手册：包内 `docs/usage.md` + 扩展页通用 Markdown 弹窗

各扩展面向「装进 AFM 使用」的操作手册约定为安装包根相对路径 `docs/usage.md`（与 `feature-pack-format.md` 已有路径一致）。手册须打进扩展安装产物；宿主只探测已安装扩展目录，不回退仓库 upstream 子模块路径。扩展自有注入页在文件存在时展示「操作手册」入口，用与知识文档同阅读体验的**通用 Markdown 文档弹窗**打开；不存在则不展示入口。不在 Packs 列表行放入口（避免未启用包的歧义）。手册纯渲染，不走知识 vault chip / 解锁通道。不把手册塞进 `KnowledgeDocDialog` / `openKnowledgeDoc`（那条链路绑定知识服务索引根）。

**Status**: accepted

## Considered Options

- 复用 `KnowledgeDocDialog` 硬读手册：语义污染（索引相对路径 vs 包内文件），否决。
- 另起视觉无关的帮助窗：违背「同款阅读体验」，否决。
- 抽出通用 Markdown 弹窗（知识走服务读，手册走包内文件读）：采纳。

## Consequences

- feed / `pack_src` 打包须保证 `docs/usage.md` 进入 zip（upstream 三包尤其要拷贝或生成到 pack 根）。
- `_template` 可无手册；无文件即无入口，合法。
