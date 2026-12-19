// SPDX-License-Identifier: GPL-3.0-or-later
//! Webview 页面可触达的宿主命令 / 事件白名单（ADR 0037 §7）。
//!
//! 扩展页面跑在沙箱 iframe 里，**没有** Tauri IPC：它只能 `postMessage` 给宿主，
//! 由宿主代为调用。宿主是唯一的信任边界，因此白名单写在这里（而不是让清单
//! 自己随便开）：清单声明的 `permissions` / `events` 必须是本文件的子集，
//! 安装时校验，超集直接拒绝——不给「装的时候没事、跑起来才发现被拦」的错觉。
//!
//! 白名单只收「扩展页面真的需要」的命令。像 `extension_host_install_from_dir`
//! 这种能改变安装状态的命令永远不该出现在扩展页面里。

/// 允许扩展页面调用的 Tauri 命令。
pub const ALLOWED_COMMANDS: &[&str] = &[
    // 托管服务（三扩展共用的启动/停止/健康）
    "managed_dependency_list",
    "managed_dependency_ensure",
    "managed_dependency_stop",
    // 工具运行时（tool-runtime 页面）
    "tool_runtime_gateway_status",
    "tool_runtime_ensure_gateway",
    "tool_runtime_list_tools",
    "tool_runtime_list_capabilities",
    "tool_runtime_call_capability",
    "tool_runtime_get_config",
    "tool_runtime_set_config",
    // 知识库（knowledge 页面 + 配置表单的生效值探测）
    "knowledge_service_status",
    "knowledge_build_job_run",
    "knowledge_source_probe",
    // AI 目录只读获取（ADR 0039）：只读取，不写配置/不部署/不导入。
    "ai_addon_status",
    "ai_agent_targets_list",
    "ai_skills_library_get",
    "ai_mcp_catalog_list",
    "ai_providers_list",
    "ai_project_ai_dirs",
    "ai_project_deployments",
    // 扩展配置（PackConfigForm 保存走 settings_set）
    "settings_get",
    "settings_set",
    // 操作手册（扩展页探测 + 弹窗读取包内 docs/usage.md）
    "extension_host_pack_usage_handbook_available",
    "extension_host_read_pack_usage_handbook",
];

/// 允许转发给扩展页面的宿主事件。
pub const ALLOWED_EVENTS: &[&str] = &["managed-dependency:health-changed"];

/// 该命令是否允许被扩展页面调用。
pub fn command_allowed(name: &str) -> bool {
    ALLOWED_COMMANDS.contains(&name)
}

/// 该事件是否允许转发给扩展页面。
pub fn event_allowed(name: &str) -> bool {
    ALLOWED_EVENTS.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelist_rejects_mutating_install_commands() {
        // 扩展页面不能自己装/卸扩展或改状态——那是宿主 UI 的动作。
        for forbidden in [
            "extension_host_install_pack",
            "extension_host_install_pack_from_feed",
            "extension_host_install_pack_from_feed_async",
            "extension_host_install_jobs",
            "extension_host_set_pack_enabled",
            "extension_host_set_pack_lazy",
            "extension_host_activate_pack",
            "extension_host_read_webview_html",
            "extension_host_uninstall_pack",
            "extension_host_invoke_hook",
        ] {
            assert!(!command_allowed(forbidden), "{forbidden} must stay host-only");
        }
        assert!(command_allowed("managed_dependency_ensure"));
        assert!(command_allowed("settings_set"));
        assert!(command_allowed("knowledge_build_job_run"));
        assert!(command_allowed("knowledge_source_probe"));
        assert!(command_allowed("extension_host_pack_usage_handbook_available"));
        assert!(command_allowed("extension_host_read_pack_usage_handbook"));
    }

    #[test]
    fn ai_directory_read_commands_are_allowed_but_mutations_are_not() {
        // ADR 0039：扩展页面可只读 AI 目录，但写入/部署/发现类命令仍是宿主专属。
        for allowed in [
            "ai_addon_status",
            "ai_agent_targets_list",
            "ai_skills_library_get",
            "ai_mcp_catalog_list",
            "ai_providers_list",
            "ai_project_ai_dirs",
            "ai_project_deployments",
        ] {
            assert!(command_allowed(allowed), "{allowed} must be readable");
        }
        for forbidden in [
            "ai_agent_targets_discover",
            "ai_skills_library_set_root",
            "ai_skills_import",
            "ai_skills_deploy",
            "ai_mcp_catalog_upsert",
            "ai_mcp_deploy",
            "ai_project_ai_get",
            "ai_project_open_editor",
        ] {
            assert!(!command_allowed(forbidden), "{forbidden} must stay host-only");
        }
    }

    #[test]
    fn whitelist_has_no_duplicates() {
        // 列表按用途分组（不是字典序），但重复项通常是复制粘贴漏改。
        let mut sorted = ALLOWED_COMMANDS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), ALLOWED_COMMANDS.len(), "duplicate command");
    }

    #[test]
    fn only_known_events_are_forwarded() {
        assert!(event_allowed("managed-dependency:health-changed"));
        assert!(!event_allowed("afm:any"));
    }
}
