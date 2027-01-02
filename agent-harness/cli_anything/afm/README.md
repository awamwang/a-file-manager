# cli-anything-afm

用 CLI-Anything 为 A File Manager（AFM）生成的无界面命令行。它驱动仓库里已有的核心能力：浏览/打开路径、工作组、固定标签，以及应用内收藏。

## 边界

Tauri 桌面窗口不能在本进程里无头列举。CLI 因此：

- 读写与桌面相同的 `work-groups.json`、`favorites.json`；
- 在独立子进程中探测/列举路径，超时即终止，避免卡住调用方；
- 只有找到 AFM 二进制并且命令带 `--launch` 时才拉起桌面应用。

配置目录可用 `--config-dir` 或环境变量 `AFM_CONFIG_DIR` 指定。桌面二进制可用 `AFM_BIN` 指定。

## 安装

需要 Python 3.10+。AFM 桌面应用是可选的图形前端；无界面命令不依赖窗口。

```bash
cd agent-harness
pip install -e .
cli-anything-afm --help
```

## 用法

```bash
# 机器可读输出
cli-anything-afm --json --config-dir /path/to/afm-config status

# 列举目录（默认 8 秒超时）
cli-anything-afm --config-dir /path/to/afm-config nav list /path/to/folder

# 打开路径；需要窗口时再加 --launch
cli-anything-afm --config-dir /path/to/afm-config nav open /path/to/folder

# 工作组与固定标签
cli-anything-afm --config-dir /path/to/afm-config wg create --name Focus
cli-anything-afm --config-dir /path/to/afm-config pin add /path/to/folder
cli-anything-afm --config-dir /path/to/afm-config pin list

# 交互模式
cli-anything-afm --config-dir /path/to/afm-config
```

`--dry-run` 执行变更但不写盘。`--json` 对所有命令生效。

## 测试

```bash
cd agent-harness
python3 -m pytest cli_anything/afm/tests/ -v
CLI_ANYTHING_FORCE_INSTALLED=1 python3 -m pytest cli_anything/afm/tests/ -v -s
```

## 命令组

| 组 | 作用 |
|---|---|
| `status` | 探测后端、配置目录与会话 |
| `project` | 绑定 AFM 配置目录 |
| `nav` | 列举、探测、打开路径、列出卷 |
| `wg` | 工作组 |
| `pin` | 固定标签 |
| `fav` | 应用内收藏 |
| `session` | 撤销/重做 |
| `export` | 导出现场 JSON 快照 |
