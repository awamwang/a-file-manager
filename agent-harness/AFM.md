# AFM CLI SOP

软件根目录：`/workspace`（仓库 `a-file-manager`）。CLI-Anything 软件短名取产品名 **afm**，因为工作区目录名是 `workspace`，不能当作软件名。

## 架构

- 桌面壳：Tauri 2 + Vue 3，入口 `src-tauri/src/main.rs`，**没有**无界面列举 CLI。
- 真实后端：Rust `navigator::list_directory`、`work_groups` 存储、`favorites` 存储。
- 原生格式：
  - `{app_config_dir}/work-groups.json`（camelCase，`pinnedTabs` 顶层数组）
  - `{app_config_dir}/favorites.json`
- 标识符：`com.a-file-manager.app`
- 已有桌面旗标：`--afm-autostart`、`--afm-add-favorite`、`--afm-perf-baseline`。这些会启动 GUI，不能当无界面列举入口。

## GUI → CLI 映射

| 桌面能力 | 后端 | CLI |
|---|---|---|
| 列举目录 | `navigator_list` → `list_directory` | `nav list` |
| 打开路径 | 标签 / `open_path_default` | `nav open`（可选 `--launch`） |
| 工作组 | `work_groups_*` | `wg list/create/rename/delete/switch/add-member/remove-member` |
| 固定标签 | `work_groups_set_pinned_tabs` | `pin list/add/remove` |
| 收藏 | `favorites.json` | `fav list/add/remove` |

## 渲染缺口

AFM 是文件管理器，没有文档/图像渲染管线。`export snapshot` 写出当前 JSON 现场，不调用图形引擎。

## 无界面边界

Tauri 窗口不能在本 CLI 进程里无头列举。CLI：

1. 读写与桌面相同的 JSON 存储；
2. 用独立子进程做路径探测/列举，超时后终止，避免卡住调用方；
3. 仅在找到 AFM 二进制且用户传入 `--launch` 时拉起桌面应用。

探测与列举默认 8 秒超时，对应仓库约定：慢 I/O 不得阻塞。

## 性能

- 列举/探测走 `io_worker` 子进程 + `timeout`。
- 配置读写同样经有界读；写盘使用文件锁。
- CLI 不跑缩略图、Shell 图标或虚拟盘探测。
