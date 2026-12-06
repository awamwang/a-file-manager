# 扩展 Webview 开放 AI 目录只读命令

扩展页面通过宿主 Webview 桥读取 AFM 的 AI 目录（Skills 库、MCP 目录、Agent Targets 与项目 AI 概览），因此把 7 项只读命令加入 `extension_host/webview_api.rs::ALLOWED_COMMANDS`：`ai_skills_library_get`、`ai_mcp_catalog_list`、`ai_agent_targets_list`、`ai_addon_status`、`ai_providers_list`、`ai_project_ai_dirs`、`ai_project_deployments`。所有 import / remove / set / deploy / discover 等写入或启动型命令一律不放；扩展仍须在自己 `webviews[].permissions` 里逐项声明，且安装期与运行时双重校验不变。

**Status**: accepted

## Considered Options

- 扩展服务直接读 `ai-config.json` 并自己扫目录：不改宿主白名单，但重复实现 Skill/MCP/Agent 的枚举语义，容易与权威配置漂移。
- 开放全部 AI get/list（含 project 级 get、harvest scan）：`ai_project_ai_get` 会隐式建文件、`ai_agent_targets_discover` 会写回配置，scan 面也超出本次需要，故不采用。
- 精确开放 7 项只读命令：沿用现有命令级白名单与逐包权限声明，不新增权限类别；代价是后续要更多只读能力需单项申请，这是有意的窄口。

`ai_skills_library_get` 在库根缺失时会建空目录，属良性副作用；除此之外开放项均不写用户数据。
