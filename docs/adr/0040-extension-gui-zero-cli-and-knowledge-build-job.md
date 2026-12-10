# 扩展主路径零 CLI，知识建库作业进扩展页

终端用户须在 AFM 扩展界面完成每个扩展的用户主路径，不得以 `python -m …` 等命令行为必经步骤。允许依赖真外部 App（如本机 Ditto、rclone、Prowlarr）；扩展自有常驻进程（含 file-gateway 的**网关 sidecar**）必须由托管依赖启停，不得与 Gateway adapter 混称「外部后端」。知识能力上，选真源、选工作副本、dry-run/apply 建库作业（默认同步即增量）落在知识扩展页内嵌区；建库作业仍是批处理、**不是** ManagedDependency（ADR 0020 边界保留），仅触发面从 CLI 迁到 GUI。索引配置（dataRoot/SourceId/URL/token/vault）与建库作业分区展示，但 **dataRoot / SourceId 只在索引配置维护一份**，建库区只读复用，不得再出现第二套可编辑副本。`contributions.config` 增加 `folder`（或等价）供通用路径选取；建库真源路径以向导为准，避免与索引配置两套真源打架。差距台账见 [`extension-gui-availability-audit.md`](../extension-gui-availability-audit.md)。

**Status**: accepted

## Considered Options

- 维持「AFM 永不感知真源、脱敏仅 CLI」：与「扩展内用完」验收冲突，否决。
- 把脱敏升为常驻 ManagedDependency：无常驻进程可 attach/spawn，违背 ADR 0020，否决。
- 建库丢进任务中心：任务中心是文件操作面，不宜吞领域作业，否决。
- 扩展页内嵌建库区 + 批处理调用已融合 entry/pipeline：采纳。

## Consequences

- ADR 0016 / 0029 等「检索侧不写死路径」仍成立；**建库作业**显式配置真源与工作副本，废止「产品面永不出现真源」的绝对读法。
- 实现须带 ADR 0025 基线（命令/UI 门禁），本 ADR 不代替实现。

## Amendment（2026-12-10）：建库路径持久化

实测反馈：建库作业区的「真源 / 工作副本」原为局部内存值，重进页面即丢，且与本卡片顶部的索引配置「保存」按钮归属混淆，用户误以为已保存。

修订：这两个路径提升为 knowledge pack 的两个 `folder` 配置声明（`power.awamKnowledgeBuildSourcePath` / `power.awamKnowledgeBuildWorkCopyPath`），走 `contributions.config` + 动态 overlay 持久化（与 ditto `db-path` 同一机制，不进入内置 settings schema 版本迁移）。建库区初值改为从 settings 回填，并新增独立的「保存目录」动作写回该两项配置。

边界保留：`dataRoot / SourceId` 仍只在索引配置维护一份；工作副本回填「已存非空优先，否则按 `data-root/<source-id>` 派生」，因此改了索引配置不会静默覆盖用户显式保存的工作副本，反之亦然。dry-run/apply 仍为批处理、非 ManagedDependency。
