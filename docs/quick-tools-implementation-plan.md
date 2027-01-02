# 快捷工具实施计划（拆解文件夹 / 合并文件到文件夹）

对应设计：[ADR 0046](./adr/0046-folder-flatten-and-prefix-merge.md) · 术语：[术语表](./glossary-folder-flatten-merge.md)

## 1. 后端（`src-tauri/src/file_ops/arrange.rs`，由 `file_ops/mod.rs` 引入，`lib.rs` 注册）

| 命令 | 职责 | 关键返回 |
| --- | --- | --- |
| `file_ops_flatten_scan(folders, depthLimit)` | 递归扫描（不跟随符号链接/联接点）：候选文件（相对深度 1..=N；文件在根层 depth=0 不参与）、`parentName`、相对深度；按深度优先算出「全部子树条目都能被提走后会变空的目录」候选 `removableDirs`（自底向上、仅含有候选文件的目录） | `{ folders: [{folder,fileCount,dirCount}], items: [{folder,source,name,parentName,depth}], removableDirs }` |
| `file_ops_flatten_apply(ops, removableDirs)` | 按前端已定好的 `ops: [{source,dest,replace}]` 顺序移动（`safe_move_entry` 同卷 rename/跨卷安全移动）；失败即停并返回已提交 `changes`；成功后对 `removableDirs` 逐个 `remove_dir`（非空失败忽略），记录真正删除的 `removedDirs` | `{ ok, paths, changes, removedDirs, error }` |
| `file_ops_arrange_undo(moves, createdDirs, removedDirs)` | 撤销：逆序把 `current → original` 移回（`move_to_vacant_path`，自动补建缺的父目录）；全部成功后重建 `removedDirs`、按由深到浅删除仍为空的 `createdDirs` | `{ ok, changes, error }`（部分成功时 `changes` 只含已还原项） |

## 2. 设置（schema v23，additive）

- `core.flattenWithParentPrefix`（Boolean，默认 `false`）= 拆解「拼原路径」
- `core.mergeStripPrefix`（Boolean，默认 `true`）= 合并「剥离前缀」
- `core.flattenDepthLimit`（Number，默认 `0`；0 = 不限，1..5）= 拆解「深度上限」
- `defaults.rs` 增三键；`types.rs` `SETTINGS_SCHEMA_VERSION = 23`；`migrate.rs` `(22,23)` 回填默认值 + 测试。

## 3. 前端纯逻辑（`src/state/quickTools/`）

- `prefixMerge.ts`：`firstDelimiterPrefix`（`_ - 空格 .` 首个分隔符之前，含点号；空前缀不算）、`detectPrefixGroups`（区分大小写，≥2 成组，多组）、`stripCommonPrefix`（剥前缀+分隔符；结果为空则保留原名）、`uniqueCopyName`（复刻 `unique_dest_path`：`stem - Copy.ext` / `stem - Copy (2).ext`）、`validateFolderName`（非法字符/空名校验）。
- `flatten.ts`：`parentPrefixedName(parentName, name)`（`父目录_原名`）、`flattenKeepName(parentName, name, taken)`（先拼父目录名，被占则 `uniqueCopyName`）、`joinFsPath`（复用 `fsPath.ts`）、`isLocalOsPath`、`clampFlattenDepth`（0..5）。
- `dialogs.ts`：Promise 式对话框状态：`openFlattenDialog` / `resolveFlattenDialog`（含 `preview` 数据、拼原路径、深度上限、确认/取消）；`openMergeDialog` / `resolveMergeDialog`（分组列表、可编辑文件夹名、可取消组、剥离前缀、目标目录、并入提示）。
- `prefs.ts`：三个偏好的 ref + `hydrate`（跟随 `settingsHydrate`）+ `setXxx` 写 `settings_set`。
- `operations.ts`：`flattenSelectedFolders()`、`mergeSelectedEntries()` 全流程：读取选中项 → 扫描/检测 → 弹框 → 冲突预检（`file_ops_name_conflict_info` + `resolveNameConflictChoice`，本批 `resetNameConflictBatch`）→ 执行 → 写 `arrange` 撤销记录（含指纹）→ `afterFileMutation` 刷新 → toast。
- `actions.ts`：供操作栏 / 右键 / 命令面板共用的入口：`canFlattenSelection`、`canMergeSelection`、`openQuickToolsDrill()` 等（由 Navigator/Toolbar 调用）。

## 4. 撤销

- `fileUndo/stack.ts`：`UndoRecord` 新增 `arrange`（`moves: TransferChange[]`（from=原始，to=当前）、`createdDirs`、`removedDirs`、`fingerprints?`）；`dirsAffectedByUndo` 覆盖。
- `fileUndo/index.ts`：`recordArrangeUndo`、`undoTop` 分支（污染检测 → `file_ops_arrange_undo` → 部分失败时把未还原的 moves 留在记录里重压栈）。

## 5. UI

- `AppShell.vue`：`#navigator-drill-menu` 容器保留（门禁锚点），按钮改为「快捷工具」+ 面板内先穿透块（滑块/关闭/档位原样内联）再两条「拆解文件夹…」「合并文件到文件夹…」；挂载 `FlattenDialogHost.vue`、`MergeDialogHost.vue`。
- `contextMenuModel.ts`：新增 `快捷工具 ▸` 二级子菜单（穿透 / 拆解文件夹… / 合并文件到文件夹…，按选中项动态 enabled）；`NavigatorContextMenu.vue` 接线。
- 命令面板：`CommandGroup` 新增 `QuickTools`，registry 增加三条命令；`search/sources/commands.ts` 与 `fuzzyFilter.ts` 补组名与排序；i18n `commands.groups.quickTools`。
- 弹出层：`FlattenDialogHost.vue`（计数预览、拼原路径、深度上限、确认/取消，深度变化重新扫描）、`MergeDialogHost.vue`（分组列表、文件夹名输入、取消组、剥离前缀、并入提示、空态）。

## 6. 测试 / 门禁

- Cargo：`arrange.rs` 覆盖 scan（深度限制、根层不改名候选、空目录候选、不跟随链接）、apply（replace/conflict 失败即停、空目录删除）、undo（还原原名/目录、删新建空夹、部分失败保留现场）。
- FE 单测：`scripts/quick-tools-checks.ts`（前缀切分/分组/剥离/uniqueCopyName/拼父目录名/深度钳制/对话框状态）；`scripts/check-quick-tools.mjs` 静态断言入口、i18n、命令名奇偶 + spawn 单测；`package.json` 增 `test:quick-tools`；刷覆盖台账。
- 验证：`cargo check --tests` → `npm run test:rust`（或定向 cargo test）→ `npm run build` → 相关 `node scripts/check-*.mjs`（quick-tools / ipc-parity / i18n / navigator-drill / type-filter / folder-view / icon-split / sort-group）→ 本地提交。

## 落地备注（2026-01-02）

- 合并的「剥离前缀」/ 改名需要**边移动边改名**：`file_ops_move` 只能保持原名，实际实现改为合并与拆解共用 `file_ops_flatten_apply` 作为移动内核（新建组文件夹仍用 `file_ops_create_dir`）。
- webdemo mock（`webdemo/mocks/vfs.ts`）补齐三条新命令 + `QuickToolsDemo` 固定数据；`settings_set` mock 改为真实扁平 patch 语义。
- E2E：`e2e/quick-tools.spec.ts`（5 用例，用户批准后新增），全量 E2E 16 通过 / 1 跳过。
