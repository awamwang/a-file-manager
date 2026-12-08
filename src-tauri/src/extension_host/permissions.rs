// SPDX-License-Identifier: GPL-3.0-or-later
//! Permission Gate：安装时解析/拒绝权限声明；Webview 命令白名单经此 module 归口。
//! 完整 `filesystem.*` 运行时 enforcement 等 afm API；此处先结束「未知字符串静默丢弃」。

use super::types::ExtensionPermission;
use super::types_v2::{AfmExtensionManifest, ExtensionKind};

/// 遗留 feature-pack.1 allowlist — unknown permission strings are rejected at install.
pub fn parse_permissions(raw: &[String]) -> Result<Vec<ExtensionPermission>, String> {
    let mut parsed = Vec::new();
    for item in raw {
        match ExtensionPermission::parse(item) {
            Some(permission) => {
                if !parsed.contains(&permission) {
                    parsed.push(permission);
                }
            }
            None => {
                return Err(format!(
                    "Unknown permission '{item}' (vNext allowlist: uiCommands, fsProvider, network, spawnSidecar)"
                ));
            }
        }
    }
    Ok(parsed)
}

pub fn requires(permissions: &[ExtensionPermission], needed: ExtensionPermission) -> bool {
    permissions.contains(&needed)
}

/// 将单个 v2 权限词条映射为运行时枚举；未知词条报错（不再静默忽略）。
pub fn map_v2_permission_token(raw: &str) -> Result<ExtensionPermission, String> {
    match raw {
        "uiCommands" | "ui_commands" | "commands" | "ui.webview" => {
            Ok(ExtensionPermission::UiCommands)
        }
        // glossary `filesystem.*` 在 afm API 落地前归到既有 FsProvider 档位，避免静默丢弃。
        "fsProvider" | "fs_provider" | "filesystem.read" | "filesystem.write" => {
            Ok(ExtensionPermission::FsProvider)
        }
        "network" => Ok(ExtensionPermission::Network),
        "spawnSidecar" | "spawn_sidecar" => Ok(ExtensionPermission::SpawnSidecar),
        other => Err(format!(
            "Unknown permission '{other}' (afm-extension.1 allowlist: uiCommands|ui.webview|commands, \
             fsProvider|filesystem.read|filesystem.write, network, spawnSidecar)"
        )),
    }
}

/// v2 清单权限 → 运行时枚举；service 档自动补 SpawnSidecar。
pub fn resolve_v2_permissions(
    manifest: &AfmExtensionManifest,
) -> Result<Vec<ExtensionPermission>, String> {
    let mut out: Vec<ExtensionPermission> = Vec::new();
    let mut push = |perm: ExtensionPermission| {
        if !out.contains(&perm) {
            out.push(perm);
        }
    };
    for perm in &manifest.permissions {
        push(map_v2_permission_token(perm)?);
    }
    if manifest.extension_kind == ExtensionKind::Service {
        push(ExtensionPermission::SpawnSidecar);
    }
    Ok(out)
}

/// Webview 页面可调命令是否在宿主白名单内（归口到 Gate，实现仍在 webview_api）。
pub fn webview_command_allowed(name: &str) -> bool {
    super::webview_api::command_allowed(name)
}

/// Webview 可订阅事件是否在宿主白名单内。
pub fn webview_event_allowed(name: &str) -> bool {
    super::webview_api::event_allowed(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extension_host::types_v2::{Engines, ExtensionContributionsV2};

    #[test]
    fn rejects_unknown_permission() {
        let err =
            parse_permissions(&["uiCommands".to_string(), "shellExec".to_string()]).unwrap_err();
        assert!(err.contains("shellExec"));
    }

    #[test]
    fn parse_spawn_sidecar_permission() {
        assert_eq!(
            ExtensionPermission::parse("spawnSidecar"),
            Some(ExtensionPermission::SpawnSidecar)
        );
        assert_eq!(
            ExtensionPermission::parse("spawn_sidecar"),
            Some(ExtensionPermission::SpawnSidecar)
        );
    }

    #[test]
    fn accepts_allowlist() {
        let parsed = parse_permissions(&[
            "uiCommands".to_string(),
            "fsProvider".to_string(),
            "network".to_string(),
            "spawnSidecar".to_string(),
        ])
        .unwrap();
        assert_eq!(parsed.len(), 4);
    }

    #[test]
    fn v2_maps_glossary_aliases() {
        assert_eq!(
            map_v2_permission_token("ui.webview").unwrap(),
            ExtensionPermission::UiCommands
        );
        assert_eq!(
            map_v2_permission_token("filesystem.read").unwrap(),
            ExtensionPermission::FsProvider
        );
        assert_eq!(
            map_v2_permission_token("filesystem.write").unwrap(),
            ExtensionPermission::FsProvider
        );
    }

    #[test]
    fn v2_rejects_unknown_token() {
        let err = map_v2_permission_token("shellExec").unwrap_err();
        assert!(err.contains("shellExec"), "{err}");
    }

    #[test]
    fn resolve_v2_service_auto_spawn() {
        let m = AfmExtensionManifest {
            id: "awam.demo".into(),
            name: "Demo".into(),
            version: "0.1.0".into(),
            api_version: "afm-extension.1".into(),
            description: String::new(),
            extension_kind: ExtensionKind::Service,
            engines: Engines::default(),
            permissions: vec!["network".into()],
            platforms: None,
            activation_events: vec![],
            main: Some("main.py".into()),
            gateway_compat: None,
            contributions: ExtensionContributionsV2::default(),
        };
        let perms = resolve_v2_permissions(&m).unwrap();
        assert!(perms.contains(&ExtensionPermission::Network));
        assert!(perms.contains(&ExtensionPermission::SpawnSidecar));
    }

    #[test]
    fn webview_gate_delegates_to_whitelist() {
        assert!(webview_command_allowed("settings_get"));
        assert!(!webview_command_allowed("extension_host_install_pack"));
        assert!(webview_event_allowed("managed-dependency:health-changed"));
    }
}
