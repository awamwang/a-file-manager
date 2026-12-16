# 建库源 id 由真源推导、表单统一主输入、只读探测区分新建/更新

托管知识服务的搜索根**只认** `<KM_DATA_ROOT>/<KM_SOURCE_ID>`：sidecar 经 `${afm:settings:power.awamKnowledgeDataRoot}` / `power.awamKnowledgeSourceId` 注入这两个环境变量（`packs/knowledge/pack.json` 的 `KM_DATA_ROOT` / `KM_SOURCE_ID`），服务不注入 `AWAM_INDEX_ROOT`，于是 `http_service.py` 回退到 `index_root.resolve_default_root()` = `KM_DATA_ROOT/KM_SOURCE_ID`。脱敏可逆映射又按源 id 分叉（`km_paths.secret_dir = <secrets_root>/<id>`）。故成立**派生恒等式**：

```
工作副本 == 数据根 / 源id        （源id == suggest_id(真源)）
```

一旦工作副本与该式分叉，托管搜索会**静默读到空目录**、且旧 token 映射失配、还原断裂（实测反馈的上一轮错配即源于此）。

据此定稿：

1. **源 id 是派生量，不是用户知识。** `wizard.py` 缺省已 `sid = args.id or km_config.suggest_id(src)`；`suggest_id = 真源路径末两级 slug`（`km_config.py`）。AFM 侧 `defaultWorkCopyPath = 数据根/<id>` 与之同构。→ 建库表单**不再手填源 id**：选真源即推导；新建库自动得到 id，无需生成器。**禁止随机/UUID 源 id**（破坏恒等式与映射分叉）。
2. **统一主输入 = 真源 + 数据根。** 源 id、工作副本一律由恒等式派生、只读、置于表单末尾（「源 id 放最后」）。**不提供与工作副本分叉的覆盖**（收敛掉 `--work-dir` override 入口），否则搜索读错目录。换库位置只通过改数据根实现。
3. **服务连接项由建库流写回派生值。** `power.awamKnowledgeSourceId` / `power.awamKnowledgeDataRoot` 仍「索引配置维护一份」（沿用 ADR 0040），建库时按派生 id / 所选数据根回填，确保托管服务索引根与建库落点一致。
4. **新建/更新 = 只读探测。** 新增 `knowledge_source_probe` 命令：读 `sources/<源id>.yaml`（必要时读工作副本 `workspace.json` 的 `source`/`mirror`），返回 `{已存在, 同真源, 同工作副本, 是否被别的源id脱敏过}`。用途：更新时回填数据根、显示「新建 / 更新」徽标、错配时**黄色警告**。探测纯只读、不写盘；错配为 **advisory，不硬拦 apply**（交用户定夺）。
5. **门禁沿用 ADR 0025/0040：** `check-knowledge-build-job.mjs` 仍禁可编辑 `build-source-id` / `build-data-root`（派生只读文本允许）；新增探测命令须扩 webview 白名单 + pack 权限 + 静态针。

**Status**: proposed

## Considered Options

- 维持「源 id 手填且必填、放表单前部」（现状）：提示写「使用服务默认」却实为必填、口径冲突，且可错配 → 否决。
- 随机/UUID 自动生成源 id：破坏 `数据根/id` 索引根与 `<secrets_root>/<id>` 映射三角 → 否决。
- 新建/更新各一套主输入字段：与「统一主输入 + 恒等式」相比更复杂且仍可能分叉 → 否决。
- 保留工作副本 override 并自动注入 `AWAM_INDEX_ROOT` 指向真实副本：可恢复 override 正确性，但触及上游 env 注入，本版不采，列为后续可选逃生口。
- 错配硬拦截（禁 apply）：用户选定降级为 advisory 警告。

## Consequences

- **与 ADR 0040 Amendment 的冲突（须收敛）：** ADR 0040「Amendment（2026-12-10）建库路径持久化」称真源/工作副本为 overlay-only 配置；随后提交 `8845a16` 又把二者提升为内置 settings schema 键（v21→v22）以修复「重启即丢」竞态。本 ADR 使工作副本退化为派生只读量：建议**数据根 + 真源仍需持久**（内置 schema 键，承 `8845a16`），而**工作副本不再独立持久**（恒等派生，避免再次引入分叉）。该定位变更须回写 ADR 0040 Amendment，并相应调整 `defaults.rs` / `migrate.rs`（视实现决定是否移除 `power.awamKnowledgeBuildWorkCopyPath` 的内置持久化）。
- **新增一项只读宿主能力：** 探测命令 = Rust `#[tauri::command]`（包 `km_config.list_source_ids()/load_source()` 或直接读 `sources/*.yaml`）+ webview_api 白名单 + pack.json permissions + 门禁针，沿用 ADR 0039「Webview 只读命令」口径。
- **i18n：** 源 id 说明改「按真源自动推导」；新增「新建 / 更新」徽标与错配警告文案，六语（zh-CN/zh-TW/en/de/fr/ja）对齐。
- **术语：** 见 `docs/glossary-feature-pack.md`「知识建库与扩展手册」节新增「源 id（派生）」「派生恒等式」「源探测」「新建/更新判定」。
