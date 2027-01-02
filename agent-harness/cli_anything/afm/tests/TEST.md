# AFM CLI 测试计划

## Test Inventory Plan

- `test_core.py`：18 个单元测试
- `test_full_e2e.py`：12 个 E2E / 子进程测试

## Unit Test Plan

### `paths.py`
- 原生路径规范化、比较键、URI 拒绝
- 收藏路径按 AFM `replace('/', '\\')` 落盘

### `store.py`
- 缺省文档、旧版 `pinnedTab` 迁移、名称校验

### `work_groups.py` / `pins.py` / `favorites.py`
- 创建/改名/删除默认组禁令
- 固定标签重排 stripIndex
- 收藏增删

### `session.py` / `export.py`
- 撤销恢复、快照 JSON 可解析

### `bounded_io.py`
- 超时必须在限定时间内返回，不得挂死

## E2E Test Plan

- 真实临时目录列举（含隐藏文件过滤、目录优先排序）
- 符号链接只报告链接本身
- 工作组与固定标签写入真实 `work-groups.json`
- 导出快照文件存在且为合法 JSON
- 安装后的 `cli-anything-afm --help` 与真实 `nav list`

## Realistic Workflow Scenarios

### 打开现场并固定
- 模拟：用户打开文件夹、建工作组、固定该路径
- 步骤：`project new` → `nav open` → `wg create` → `wg add-member` → `pin add` → `pin list`
- 验证：`work-groups.json` 含新组与 pinnedTabs

### 列举不得阻塞
- 模拟：对真实目录做探测
- 步骤：`nav probe` / `nav list --timeout`
- 验证：命令在超时上限内结束并返回条目

## 边界

E2E 使用真实文件系统与 AFM 原生 JSON。Tauri 窗口在本环境不可用，不把 GUI 截图当作列举后端。

## Test Results

执行环境：Linux，Python 3.12.3，已安装命令 `/home/ubuntu/.local/bin/cli-anything-afm`。

```
CLI_ANYTHING_FORCE_INSTALLED=1 python3 -m pytest cli_anything/afm/tests/ -v -s --tb=no
```

```
============================= test session starts ==============================
platform linux -- Python 3.12.3, pytest-9.2.0, pluggy-1.7.0 -- /usr/bin/python3
cachedir: .pytest_cache
rootdir: /workspace/agent-harness
collecting ... [_resolve_cli] Using installed command: /home/ubuntu/.local/bin/cli-anything-afm
collected 28 items

cli_anything/afm/tests/test_core.py::test_to_native_fs_path_strips_trailing_slash PASSED
cli_anything/afm/tests/test_core.py::test_assert_os_path_rejects_uri PASSED
cli_anything/afm/tests/test_core.py::test_favorite_store_path_rewrites_slash PASSED
cli_anything/afm/tests/test_core.py::test_normalize_for_comparison_uses_native PASSED
cli_anything/afm/tests/test_core.py::test_default_document_has_default_group PASSED
cli_anything/afm/tests/test_core.py::test_parse_legacy_pinned_tab PASSED
cli_anything/afm/tests/test_core.py::test_validate_display_name_rules PASSED
cli_anything/afm/tests/test_core.py::test_create_project_writes_native_files PASSED
cli_anything/afm/tests/test_core.py::test_create_rename_switch_delete_group PASSED
cli_anything/afm/tests/test_core.py::test_cannot_delete_default_group PASSED
cli_anything/afm/tests/test_core.py::test_add_member_is_idempotent PASSED
cli_anything/afm/tests/test_core.py::test_pin_add_reindexes_left_block PASSED
cli_anything/afm/tests/test_core.py::test_favorites_round_trip PASSED
cli_anything/afm/tests/test_core.py::test_session_undo_restores_groups PASSED
cli_anything/afm/tests/test_core.py::test_export_snapshot_writes_json PASSED
cli_anything/afm/tests/test_core.py::test_dry_run_does_not_write PASSED
cli_anything/afm/tests/test_core.py::test_bounded_io_timeout PASSED
cli_anything/afm/tests/test_core.py::test_bounded_probe_real_dir PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNavigatorRealFiles::test_list_hides_dotfiles_and_sorts_dirs_first PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNavigatorRealFiles::test_list_show_hidden PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNavigatorRealFiles::test_symlink_keeps_link_entry PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNavigatorRealFiles::test_open_and_probe PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNativeStoreRoundTrip::test_work_group_and_pin_write_real_json PASSED
cli_anything/afm/tests/test_full_e2e.py::TestNativeStoreRoundTrip::test_export_snapshot_real_file PASSED
cli_anything/afm/tests/test_full_e2e.py::TestCLISubprocess::test_help PASSED
cli_anything/afm/tests/test_full_e2e.py::TestCLISubprocess::test_nav_list_json PASSED
cli_anything/afm/tests/test_full_e2e.py::TestCLISubprocess::test_status_json PASSED
cli_anything/afm/tests/test_full_e2e.py::TestCLISubprocess::test_workflow_open_pin PASSED

============================== 28 passed in 3.97s ==============================
```

手工验证：

```
cli-anything-afm --help
cli-anything-afm --json --config-dir <tmp>/cfg nav list <tmp>/browse
cli-anything-afm --json --config-dir <tmp>/cfg wg create --name Focus
cli-anything-afm --json --config-dir <tmp>/cfg pin add <tmp>/browse
```

`--help` 退出码 0；`nav list` 返回 `docs/` 与 `readme.txt`；工作组 `Focus` 与固定标签写入成功。

## Summary Statistics

- 总计 28
- 通过 28
- 失败 0
- 通过率 100%
- 耗时约 4 秒

## Coverage Notes

- 未在本环境启动 Tauri 窗口，`--launch` 仅在找到二进制时拉起进程。
- 未覆盖 rclone / 虚拟 URI 列举（Kernel 浏览本就拒绝 URI）。
- 超时用例用 monkeypatch 模拟 `TimeoutExpired`，真实列举走临时目录。
