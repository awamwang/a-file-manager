# 每目录视图记忆（集中映射 + 主动保存）+ 加载系统视图配置

Status: **Accepted — feature 1 landed（记忆覆盖视图模式 / 排序 / 分组 / 图标尺寸 / 详情列 / 类型筛选 / 显示隐藏项目，主动保存 + 重置 + 清除）；feature 2 landed read-only 于两平台（macOS `.DS_Store`；Windows Shell Bags，受 build 门控）** — supersedes the per-folder-hidden-file draft in [../per-directory-view-and-system-view-config-design.md](../per-directory-view-and-system-view-config-design.md). Resolves D1/D2/D4; D3 is **removed** by the move to centralized storage; D5 folded in.

## Implementation status (2026-11-30)

Landed (settings layer + backend store + FE resolution/panel, `vue-tsc` + node gates green):
- Settings v19→20 (types/defaults/migrate + 6 locales + `settingsUi`/`glyphs`/`settingsFields`), additive; `perPathOverridesEnabled` repurposed (default untouched), `navigatorLoadSystemView` added.
- Backend `folder_view` module: `folder-view-memory.json` store (canonical key, atomic, self-version, graceful degrade) + commands `folder_view_save`/`_load`/`_clear`/`_count`/`_read_system`/`_probe_system` + cargo tests. **已验证（2026-11-30）**：宿主 `cargo test` 全量 **598 passed / 0 failed / 15 ignored / 0 告警**（沙箱无 crates 出口，故在宿主跑）。
- FE: `folderViewCore.ts` (pure memory>system>global) + `folderViewMemory.ts` (non-persisting apply) + `navigateTo` apply-on-open hook + `PropertiesPanel.vue` view section (mode + sort + **grouping**) with Save + reused `side-pane-splitter`.
- Gate `check-folder-view.mjs` → `folder-view-checks.ts`, wired into the `npm test` chain; coverage-ledger row added.
- **Feature 2 macOS `.DS_Store` decode (2026-11-28 real Mac)**: `folder_view/system.rs::parse_ds_store` walks BUD1 + the `DSDB` B-tree and reads a minimal binary plist; six Finder-captured fixtures in `src-tauri/src/folder_view/fixtures/*.ds_store` pin `vstl` (icnv/Nlsv/clmv/glyv) → `iconsLarge`/`list`/`details`/`content`, `lsvp`/`icvp` sort keys → `name`/`modified`/`type`/`size`, and `columns[*].ascending` → `asc`/`desc`. `folder_view_read_system` now delegates to `decode_system_view` on macOS; missing/corrupt/unknown records still yield `None`. Read-only: Finder is never written back. `probe.rs::decodersReady` is `true` on macOS. One `#[ignore]` real-FS test is outside the `npm test` chain.

Grouping follow-up (2026-11-29): the panel now edits **grouping** too (field + direction), persisted with the folder's view and restored on open.
- Backend: `FolderView` gains `group_by` / `group_direction` (`Option<String>`, `#[serde(default)]`) → **backward compatible**: an entry written before grouping existed still loads and simply carries no group (the resolution then falls back to the global group).
- FE: `folderViewCore.ts` models `groupBy`/`groupDirection` (`"none"` is a real, explicitly un-grouped value), `applyResolvedView` writes the group refs, the panel binds the same `navigatorGroupBy`/`navigatorGroupDirection` refs the toolbar group menu uses (same-source), and changing the group field resets the direction to that field's Explorer default (mirrors the toolbar).
- Panel a11y/polish: the two direction selects had a shared "Direction" accessible name — replaced by real `<label for>` pairs (`sortFieldId` / `groupFieldId`, `useId()`-scoped) plus distinct `properties.viewSortDirection` / `properties.viewGroupDirection` names; rows wrap instead of squeezing the field select at the minimum panel width; chips cap at `max-width: 100%`.

Show-hidden in view settings + toolbar view group (2027-01-01):
- **显示隐藏项目并入视图设置且可保存**：工具栏独立的眼睛按钮移除，改为属性面板「视图」段里的开关（与其它视图字段同源，改的是 live ref `showHiddenItems`，不写全局 `core.showHidden`）。`FolderView` 新增可选 `show_hidden`（Rust `show_hidden: Option<bool>` / FE `showHidden`），`saveCurrentFolderView` 捕获当前值，开目录时随 `applyResolvedView` 恢复（记忆 > 系统 > 全局 `core.showHidden`），`reset` 省略该字段回落全局默认；`NavigatorView` 侦听 `showHiddenItems` 变化后刷新主/副窗格与目录搜索。
- **操作栏视图设置分组**：工具栏的「视图方式 → 排序 → 分组 → 筛选 → 视图设置」包进统一的 `navigator-view-group`（`role="group"`，aria-label=视图设置）；面板字段顺序同步为 视图模式 → 排序 → 分组 → 筛选 → 显示隐藏项目 → 图标大小 → 详情列，和工具栏簇一致。
- **eyeOff 图标**：Segoe `U+E894` 实际渲染为叉号（X），不是眼睛；`eyeOff` 改为 `svgOnly` 的带斜线眼睛 SVG（Windows 也强制 SVG），关闭态不再显示叉号。

Toolbar entry + reset (2026-11-29):
- **工具栏「视图设置」按钮**（`AppShell.vue`，视图切换下拉之后）：打开当前目录的属性面板并**滚动定位到视图配置段**。跨组件请求走 `src/state/propertiesRequest.ts`（沿用 `folderContextMenu.ts` 的 `ref` + `seq` 范式）：shell 调 `requestProperties(path, "view")` → `NavigatorView` watch 后 `openProperties(path, section)` → 面板收到 `section`/`revealSeq` 后 `scrollIntoView` + 聚焦视图段标题。虚拟路径（provider / 指南 / 回收站）没有目录视图，按钮置灰。
- **面板「重置」按钮**：按产品决定——**排序回落到全局默认**、**无分组**、**显示模式回落到全局默认**。语义是"清掉该目录自己的模式/排序覆盖"：后端 `FolderView.view_mode` 随之改为 `Option<String>`（`#[serde(default)]`），重置条目**只写分组标记** `{ groupBy: "none", groupDirection: "asc" }`，模式/排序字段省略 → 该目录继续**动态跟随**全局默认（而不是把重置那一刻的全局值快照下来）。重置**立即生效并落盘**（写该目录记忆 + toast），不需要再点「保存」。
- 纯逻辑放在 `folderViewCore.ts::folderViewReset`（无 vue/tauri 依赖），门禁 `folder-view-checks.ts` 覆盖「重置后解析回到全局默认 + 分组为 none」。
- **三个下拉都加了「保存当前文件夹视图」入口**（视图切换 / 排序 / 分组，`role="menuitem"` 命令项，与面板保存**同源**）：共用 `folderViewMemory.saveCurrentFolderViewNow(path, message)` 这一个动作，因此捕获的是同一份 live refs（视图模式 + 排序 + 分组），不会各写各的；保存成功后收起下拉并 toast。虚拟路径下入口禁用。

Landed — 扩展字段与 feature 2 各平台解码（以下条目**均已完成**，早期标题写作 "Deferred" 已纠正）:
- **列 / 图标尺寸已并入 `FolderView`（2026-11-29）** — 模型新增 `icon_size` / `columns` / `column_widths`（都可选；缺省 = 跟随视图模式 / 默认列）。
  - **Windows 解码**：`IconSize`（DWORD）→ 图标尺寸；`ColInfo` → **列布局**（`[16B 零][flags][4B][8B 零][u32 列数][u32 条目宽=24][(16B FMTID | u32 PID | u32 列宽)]*`，FMTID/PID 与 `Sort` 同一套映射，列表即 Explorer 显示的列，按顺序）。实测样本：4 列默认（name 272 / modified 144 / type 120 / size 80）、3 列（name 160 / type 120 / size 80）、1 列（name 240）。
  - **macOS 解码**：`lsvp` plist 的 `columns` 映射（dict 键或 array 的 `identifier`）→ 列集合 + 列宽（`width`）。
  - **列的顺序不镜像**：AFM 的详情网格按自己的固定顺序（name/type/size/modified）布局，所以列集合会被规范化到该顺序，只镜像「可见集合 + 每列宽度」。
  - **应用**：图标尺寸是独立 ref（`navigatorIconSize`，可空 = 跟随模式）；可见列与列宽驱动详情网格的 `grid-template-columns` 与列的显隐（隐藏列时后续列自动前移，网格列号由 `detailsColumnGridIndex` 计算）。
  - **面板**：图标大小用档位滑杆（16…256 px）加「跟随视图模式」开关；详情列仍是一组开关；「重置」一并清回默认。
- **Feature 2 Windows 已落地（只读）** — `folder_view/shell_bags.rs`：从 `HKCU\...\Shell\BagMRU` 解析「路径 → bag id」（每个 MRU 节点值的**末 4 字节**即 bag id；段名是该值末尾 NUL 之前的 UTF-16 串，比较用「后缀匹配」吸收前一个二进制字段残留的 1–2 个字符），再从 `Shell\Bags\{id}\Shell\{vid}` 解 `Mode`+`IconSize`→视图模式、`Sort` REG_BINARY→排序列+方向（`Sort` = `[16B 零头][u32 条数][(16B FMTID | u32 PID | u32 方向)]*`，FMTID/PID 取 Windows SDK 的 `PKEY_ItemNameDisplay`/`ItemTypeText`/`Size`/`DateModified`/`ItemType`，方向 `1`=升序、`0xFFFFFFFF`=降序；**只认第一项**＝主排序，主项不可映射时不顺延到次级项）。
  - **只认 `Shell` 族**（Explorer 视图）；`ComDlg` 族是「打开/保存对话框」的视图，不是 Explorer 的，不参与。实测：771 个 bag 有 Shell 视图、192 个只有 ComDlg（= 用户没改过该目录视图 → 系统层返回 None，回落全局，不猜）。
  - 保守规则：命中链至少两级（父+叶）且唯一；命中多个不同 bag 则返回 None。MRU 根节点是**盘符**（其 shell item 不含目录名），故比较前先去掉盘符分量。
  - **真机验证**：`C:\Windows` → bag 22 → `iconsLarge` + 名称升序 ✓；未改过视图的目录（`C:\Windows\System32`、`G:\Projects\Tools\a-file-manager`）→ bag 24/20 → 无 Shell 视图 → `None` ✓。
- **Feature 2 macOS 已实现**（BUD1 + DSDB B-tree + 最小 binary plist，6 份真机 fixture）。

记忆清除入口（2026-11-30）：面板视图段在「重置 / 保存」之下新增一行**记忆**操作，与「重置」语义严格区分——重置**保留**条目（只写分组标记），清除**删除**条目。
- **「忘记此文件夹」**（`props-view-clear-one`）：仅当该目录**确实有**记忆条目时可点（`hasStoredView` 由 `loadFolderViewMemory(path)` 在 stat 落地后刷新）。走 `folderViewMemory.clearFolderViewForPath(path)` = `clearFolderView(path)` + **立即重新解析**（`applyFolderViewOnOpen`），所以效果当场可见，不会把一份已经不代表任何记忆的视图留在屏幕上。
- **「清除全部（N）」**（`props-view-clear-all`）：破坏性动作，先过仓库既有的 `openConfirmDialog({ danger: true })`，确认文案里带**条目数**（`{count}` 插值，6 locale 都保留占位符，门禁断言）。计数来自**新命令 `folder_view_count`**（`read_all_count`，store 缺失记为 0 而非报错）。无条目时按钮禁用。
- 后端 `folder_view_clear` 的两种语义有 cargo 用例 `read_all_count_tracks_entries_and_missing_store` 钉住（写 2 → 删 1 → 清全部 → 恒为 0）。

Windows build 门控（2026-11-30，收掉原「版本门控仍延后」）：Shell Bags 是私有布局，跨版本可能把 A 目录的视图安到 B 上，因此读取前先过闸门。
- `SHELL_BAGS_MIN_BUILD = 17763`（Win10 1809，已确认该 `Sort`/`ColInfo` 布局成立的下限）、`SHELL_BAGS_VERIFIED_BUILD = 26200`（fixture 采集主机，仅作归因用）。
- `shell_bags_decode_allowed(build)` 是**纯函数**：`None`（读不到版本）→ 不解码；低于下限 → 不解码；**高于 verified build 仍解码**——门控是地板不是天花板，否则每次 Windows 功能更新都会把功能关掉（布局本身有结构性校验兜底）。
- build 取自 `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\CurrentBuildNumber`（REG_SZ，防御性也接受 REG_DWORD）。
- **真机验证**：本机读到 `CurrentBuildNumber = 26200` → 门控放行 → `C:\Windows` 仍解出 bag 22（`iconsLarge` / name asc / 96px / 4 列 + 列宽）✓。
- `probe.rs` 现在报告**实时门控状态**（`decoders_ready` 不再硬编码 macOS-only，改为 macOS 或 Windows 门控通过）。

两个**互相独立**、围绕"某目录打开时用哪个视图"的 Power 设置：

1. **每目录视图记忆**（feature 1）——复用既有休眠键 `power.perPathOverridesEnabled`（此前无消费者）。开启后，AFM 打开目录时**应用**已记忆的每目录视图；用户在**视图配置面板**里点**保存**才把该目录当前视图写入一份**集中路径映射**（不再往目录里写隐藏文件）。
2. **加载系统视图配置**（feature 2）——新键 `power.navigatorLoadSystemView`。开启后，打开目录时**只读**取回系统资源管理器/Finder 已存的可读视图（视图模式 + 排序）并直接生效。

核心是**优先级模型**与**"当前目录视图"这一份可观察状态**，不是文件格式。

## 决策

- **D1（复用接线）**：feature 1 接管 `power.perPathOverridesEnabled`，不另造平行键。**默认值不动（保持 `true`）**，仅改 title/description 语义。原因见"迁移"：改主动保存后映射初始为空，存量 `true` 也不会触发任何写盘或改变行为，无需特殊处理。
- **D2（优先级）**：`记忆层 > 系统层 > 全局默认`。
- **D4（首版范围）**：feature 1 保存/应用与 feature 2 读取，**首版只覆盖"视图模式 + 排序（字段+方向）"**。`FolderView` 预留 group/columns/icon-size/bounds 字段位，v1 不写不读。**（2026-11-29 追加：分组字段+方向随产品跟进并入 v1；同日**图标尺寸 / 详情列集合 / 列宽**与**类型筛选**亦已并入，见「Implementation status」。仅窗口 bounds 与手动图标坐标仍按 D5 不记录。）**
- **D3（取消）**：不再写目录内隐藏文件，非 Windows 属性隐藏问题（`attrs.rs:67-76` 恒 `false`）随集中存储消失，无需点号名约定或列表过滤。
- **D5**：v1 不记录手动图标坐标 / 窗口 bounds，只记视图模式与排序（由 D4 界定）。
- **触发方式**：**主动保存**，非自动记录。去掉了"每次变更去抖写盘 / 污染每个浏览过目录"的整块风险。

## 存储模型：集中路径映射

- 位置：AppData / config 目录下**独立文件** `folder-view-memory.json`，**自带小版本号**，独立于 `SETTINGS_SCHEMA_VERSION`。
- **为什么不塞 `settings.json`**：`sanitize.rs` 按 `definitions` 逐 key 校验，动态路径 key 不在声明内会被丢弃；且会把大 map 混进 flat 设置，污染备份/导出/迁移阶梯。→ 独立文件 = AFM 的第二个持久化存储，但干净。
- 结构：
  ```
  { "version": 1,
    "entries": {
      "<canonical-abs-path>": { "viewMode": "...", "sortColumn": "...", "sortDirection": "..." }
    } }
  ```
- key 用**规范化绝对路径**：复用现有 `assert_os_path` 口径统一大小写、尾分隔符、盘符、UNC、符号链接/junction 解析，避免同目录多 key。
- **性能**：载入内存成 `HashMap`，查表 O(1)、开目录零额外 IO；比每目录隐藏文件更快。主动保存是低频显式动作，全量原子重写（临时名→改名，复用 `safe_io`）在几千条内毫秒级；超量再评估 SQLite/KV。**真正的取舍是路径身份**（目录改名/移动→条目失效），非性能。
- 容量：提供"清除全部记忆"；孤儿条目（目录已删）自然失效、可随清除回收。

## 领域模型：一份"当前目录视图"状态

`FolderView`（v1 只前 3 字段有值）：

```
FolderView {
  view_mode:      NavigatorViewMode
  sort_column:    SortColumn
  sort_direction: SortDirection
  group_by:       NavigatorGroupField   // 追加：2026-11-29，"none" 表示显式不分组
  group_direction: GroupDirection
  // 预留：details_columns / icon_size / bounds
  source:         Default | System | Memory
}
```

目录 `P` 打开时的解析（设置决定哪些层参与，顺序固定）：

```
1. 全局默认            core.navigator*（恒在）
2. 系统层（feature 2 开且平台可读）  Windows Shell Bags + desktop.ini；macOS .DS_Store
3. 记忆层（feature 1 开且映射命中）  folder-view-memory.json[P]（最高）
```

解析结果写入**当前目录视图**这一份 reactive 状态（现有 `navigatorViewMode.ts:58`、`navigatorSort.ts:84-96` 的模块级 ref，改为每次导航被解析结果覆盖）。**导航栏视图菜单 / 排序下拉 / 视图配置面板都双向绑定同一份状态**——任一改动即时反映到其余两处；只有"保存"落盘到映射。这把"单例改按路径"的重构收敛为：单例继续作为"当前视图"存在，只是变为路径感知 + 可观察。

## Feature 1 —— 视图配置面板 + 主动保存

- **面板**：在 `src/components/navigator/PropertiesPanel.vue` 现有属性区**下方**新增"视图配置"段（复用其 `path`/`open`/`saving` 契约）。v1 项：视图模式、排序字段、排序方向；2026-11-29 追加**分组字段 + 分组方向**（与导航栏分组菜单同源）。
- **入口**：导航栏加按钮 → 打开该属性面板（带视图配置）。
- **保存（同源两处）**：① 面板内"保存"；② 导航栏视图菜单里"保存当前文件夹视图"。两者调用同一后端 action，把当前 `FolderView` 按 `canonicalPath` 写入 `folder-view-memory.json`。
  - **落地为四处同源**：属性面板按钮 + **视图切换 / 排序 / 分组三个下拉**各一个入口，全部走 `folderViewMemory.saveCurrentFolderViewNow(path, message)`，因此捕获同一份 live refs（视图模式 + 排序 + 分组）。下拉项是命令项（`role="menuitem"`），不是单选项。
- **响应式布局**：`PropertiesPanel.vue` 采用既有 `side-pane-splitter` 配方（见 `PreviewPane.vue:100-131`、`DetailsPane.vue:222-330`）——左边缘拖拽加宽（`resizeStartX` + pointer capture）、`SIDE_PANE_MIN_WIDTH` clamp、`onSplitterKey` 键盘可调、宽度持久化。面板本在右侧，右边界天然固定。

## Feature 2 —— 加载系统视图配置（只读）

读稳写脆 → **只读、开目录一次性生效、不回写系统**。

- Windows：`HKCU\...\Shell\Bags`（+ 镜像）经 `BagMRU` 路径→bag，解 `Mode`/`LogicalViewMode`/`IconSize` → 视图模式，`Sort`(REG_BINARY) → 排序字段+方向；`desktop.ini [ViewState]` 存在时按目录自身意图优先。私有二进制、best-effort，解不出即忽略回退。依赖 `Win32_UI_Shell`/`_System_Registry`（Cargo 已开）。
- macOS：解析 `.DS_Store`（view style + sortKey + 方向）。需**新增** `.DS_Store`/B-tree plist 解析。best-effort，未知记录忽略。
- 门控：新增 `PlatformCapabilities.system_view_config_readable`（遵循"不散落 `#[cfg]`"）。失败/锁定/缺 bag/非 NTFS/网络路径 → 静默回退，绝不阻塞导航。

## Settings 变更（v19 → v20，纯加性）

1. `types.rs:7`：`SETTINGS_SCHEMA_VERSION` `19` → `20`。
2. `defaults.rs`：
   - `power.perPathOverridesEnabled`（626-634）：**默认 `true` 不动**，仅改 title/description 为"每目录视图记忆"语义。
   - 新增 `power.navigatorLoadSystemView`（Power / Boolean / 默认 `false`）。
3. `migrate.rs`：新增 `(19, 20)` 分支——**只 `or_insert` 补齐新键默认**，无强制翻转（历史值不特殊处理）。

## 迁移代码

`migrate.rs` `migrate_step` 内新增（紧邻 `(18, 19)` 之后）：

```rust
(19, 20) => {
    // ADR 0033：加性。复用既有 power.perPathOverridesEnabled（值不动）作为
    // "每目录视图记忆"应用开关；新增 feature 2 的 navigatorLoadSystemView。
    // 无历史值特殊处理——主动保存使映射初始为空，存量 true 也不触发任何写盘。
    for (key, value) in default_document().values {
        values.entry(key).or_insert(value);
    }
    notes.push("Added power.navigatorLoadSystemView (schema v20)".to_string());
    Ok(())
}
```

`defaults.rs` 两处：

```rust
// 复用：默认与 tier 不动，只改文案（语义从"休眠占位"变为"应用已记忆的每目录视图"）
def(
    "power.perPathOverridesEnabled",
    SettingsTier::Power,
    "Per-folder view memory",
    "Apply each folder's saved view (mode + sort) when opening it; save via the view panel in folder properties",
    SettingValueKind::Boolean,
    None,
    json!(true),
),
// 新增
def(
    "power.navigatorLoadSystemView",
    SettingsTier::Power,
    "Load system view config",
    "When opening a folder, read the system file manager's stored view (mode + sort) and apply it (Windows Shell Bags / desktop.ini, macOS .DS_Store)",
    SettingValueKind::Boolean,
    None,
    json!(false),
),
```

## Consequences

- **撤销了上一版的"强制 `true→false`"非加性动作**：改主动保存 + 空映射后，存量 `true` 不再导致升级即写盘，符合"历史开关值不特殊处理"。
- **集中映射的固有取舍 = 路径身份**：目录移动/重命名后条目失效；靠统一 `canonicalize` 降低 key 分裂。若日后要"跟随目录移动"，需引入 file-id/journal ref 方案，另议。
- **第二个持久化存储**：`folder-view-memory.json` 独立版本、独立原子写，**不进 `migrate.rs`**（与 settings 不同存储）。
- **最大改动在 FE**：`navigatorViewMode.ts`/`navigatorSort.ts`/`applySessionSettings.ts` 从"全局 hydrate 一次"改为路径感知的"当前目录视图"observable，供菜单 + 下拉 + 面板双向绑定。
- **i18n parity**：新键 `power.navigatorLoadSystemView` 必须加到全部 6 locale（en/zh-CN/zh-TW/ja/de/fr），否则 `test:i18n`（key 数×6）挂。改 `perPathOverridesEnabled` title/description 文本不破坏 parity（只增删 key 才破）。
- **gate 针（AGENTS.md gotcha）**：`perPathOverridesEnabled` 被 `settingsFields.ts:39`、`settingsUi.ts:99`（advanced）、`glyphs.ts:600`（flash）引用；新键需登记进这三处。若某 `check-*.mjs` grep 了改动的 title/description 字面串，**同改针**——先 `rg scripts/` 确认。面板新增按钮/保存项的 class 名若被 fluent 门禁断言，同步补。
- **feature 2 依赖**：`.DS_Store` 解析器已新增（纯 Rust，无新 crate；真机 fixture 单测锁定）；Windows Shell Bags 同样已落地（纯 `windows` crate 注册表 API，无新依赖），并因私有布局的跨版本风险加了 **build 门控**（见「Implementation status」）——低于 `SHELL_BAGS_MIN_BUILD` 或版本读不到时**保持静默**、回落全局，绝不在未验证的布局上猜。
- **行为基线（ADR 0025）**：cargo 覆盖 (a) `folder-view-memory.json` 写读回环 + canonicalize 归一；(b) 记忆>系统>全局在开关各 on/off 下解析；(c) 目录已删/空映射的读取回退全局；(d) 19→20 迁移带出新键默认 `false` 且不动 `perPathOverridesEnabled`。Windows 用离线捕获的 `Sort`/`Mode` 字节确定性断言，真实注册表 `#[ignore]`；macOS 用 `.DS_Store` fixture。实际落地的命令是 `folder_view_save` / `_load` / `_clear` / `_count` / `_read_system` / `_probe_system`，FE↔BE 名一致由 `check-ipc-parity.mjs` + `check-folder-view.mjs` 双重静态门禁覆盖（早期草稿里的 `save_folder_view` 等命名已废弃）。无 e2e。

## 未决 / 后续

已完成的旧未决项（列/图标尺寸、清除记忆入口、版本门控）已移入「Implementation status」，此处只留**仍然开放**的：

- **feature 2 细粒度开关**：目前"读系统视图"是一个总开关，没有"只取视图模式 / 只取排序"的分项选择。
- **Windows 门控只在 build 26200 上真机验证过**：`17763 ≤ build < 26200` 区间按同一布局放行，但**没有该区间的 fixture**。若日后拿到旧版 Windows 的采集样本，应补 fixture 单测而不是继续推断。
- **macOS 端到端未跑**：`.DS_Store` 解码由 6 份真机 fixture 锁定，但 `real_mac_directory_decodes_live_store`（`#[ignore]`）还没在 Mac 上实跑过——本仓库开发机是 Windows。
- **路径身份**（固有取舍，非 bug）：目录移动/重命名后条目成孤儿；记忆文件**只增不清**，目前没有"删除已不存在目录的条目"的回收动作。若要做，需要一次后台 prune（对照文件系统）或 file-id 方案。
- **列顺序不镜像**（有意取舍）：只镜像「可见集合 + 每列宽度」，列序仍按 AFM 详情网格的固定顺序；要镜像 Explorer 顺序需改网格布局。
- **D5 不记录**窗口 bounds 与手动图标坐标。
- **视觉/交互未经渲染验证**：本轮所有面板改动（视图段、记忆操作行、图标尺寸/列控件、窄面板换行、de/fr 宽度）只过了 `vue-tsc` 与静态门禁，没有截图确认。
