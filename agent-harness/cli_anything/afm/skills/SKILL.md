---
name: cli-anything-afm
description: Command-line interface for A File Manager (AFM). Headless browse, work groups, pinned tabs, and app-local favorites via native JSON stores.
---

# cli-anything-afm

用 CLI-Anything 为 A File Manager（AFM）生成的无界面命令行。驱动仓库已有核心能力：浏览/打开路径、工作组、固定标签，以及应用内收藏。

## Installation

```bash
cd agent-harness
pip install -e .
```

**Prerequisites:**
- Python 3.10+
- 无界面命令读写 AFM 原生配置并列举本机路径，不需要打开 Tauri 窗口
- 若要 `--launch` 拉起桌面应用，需已安装或构建 A File Manager，或设置 `AFM_BIN`

## Usage

```bash
# Show help
cli-anything-afm --help

# Start interactive REPL mode
cli-anything-afm --config-dir /path/to/afm-config

# Bind a config directory
cli-anything-afm --json --config-dir /path/to/afm-config project new

# List a real folder
cli-anything-afm --json --config-dir /path/to/afm-config nav list /path/to/folder
```

`--config-dir` 或环境变量 `AFM_CONFIG_DIR` 指定 AFM 配置目录。`--timeout` 限制探测/列举秒数，默认 8。`--dry-run` 变更不写盘。`--json` 输出机器可读信封。

## Command Groups

| Group | Description |
|---|---|
| `status` | 探测后端、配置目录与当前会话 |
| `project` | 绑定 AFM 配置目录（new / open / info / save） |
| `nav` | 列举、探测、打开路径、列出卷 |
| `wg` | 工作组 list/create/rename/delete/switch/add-member/remove-member |
| `pin` | 固定标签 list/add/remove |
| `fav` | 应用内收藏 list/add/remove |
| `session` | undo / redo / status |
| `export` | `snapshot` 导出现场 JSON |
| `repl` | 交互模式 |

## Examples

```bash
cli-anything-afm --json --config-dir ./afm-config status
cli-anything-afm --json --config-dir ./afm-config nav list /tmp/demo --timeout 8
cli-anything-afm --json --config-dir ./afm-config nav open /tmp/demo
cli-anything-afm --json --config-dir ./afm-config wg create --name Focus
cli-anything-afm --json --config-dir ./afm-config pin add /tmp/demo
cli-anything-afm --json --config-dir ./afm-config export snapshot ./scene.json --overwrite
```

## Boundary

Tauri GUI 不能在本进程无头列举。CLI 读写与桌面相同的 `work-groups.json` / `favorites.json`，并用独立子进程做路径探测与列举，超时后终止子进程。`nav open --launch` 仅在找到 AFM 二进制时拉起窗口。

CLI 不覆盖 rclone 虚拟盘、全局搜索、扩展宿主、AI/MCP 部署。那些仍走桌面应用。

## For AI Agents

1. Always use `--json`
2. Pass `--config-dir` so commands do not touch the desktop profile unexpectedly
3. Check `ok` in the JSON envelope and the process return code
4. Use absolute paths
5. Listing and probe are bounded; a timeout returns a non-zero exit

## Version

1.0.0
