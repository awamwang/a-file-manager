// SPDX-License-Identifier: GPL-3.0-or-later
//! 扩展启用/停用时的托管依赖绑定：feed 产物 vs 源码分发 shared sidecar。
//! 调用方只经 `on_pack_enabled` / `on_pack_disabled`；绑定决策是纯函数。

use super::types::{ExtensionPermission, InstalledPackRecord, SidecarRuntime};
use super::types_v2::ExtensionContributionsV2;
use crate::managed_dependency::feed::ManagedBinding;
use crate::managed_dependency::registry::{CredentialSource, DependencyMode};
use std::path::Path;

/// 启用时写入托管注册表的绑定结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnableBinding {
    pub mode: DependencyMode,
    pub base_url: String,
    pub declared_version: String,
}

/// 是否应对该 pack 同步托管记录（声明 sidecar 且具备 spawn 权限）。
pub fn pack_eligible_for_managed_sync(
    declares_sidecars: bool,
    has_spawn_sidecar: bool,
) -> bool {
    declares_sidecars && has_spawn_sidecar
}

/// 贡献是否含 `runtime: shared(...)` sidecar（源码分发、无 feed onefile）。
pub fn contrib_is_shared_source(contrib: &ExtensionContributionsV2) -> bool {
    contrib
        .sidecars
        .iter()
        .any(|sidecar| matches!(sidecar.runtime, SidecarRuntime::Shared(_)))
}

/// 纯函数：启用时选择 Managed（feed / shared-source 默认端口）或降级 Config。
pub fn decide_enable_binding(
    pack_id: &str,
    pack_version: &str,
    shared_source_pack: bool,
    host_can_run_feed_artifacts: bool,
    feed_binding: Option<&ManagedBinding>,
) -> EnableBinding {
    let effective = feed_binding.filter(|_| host_can_run_feed_artifacts);
    match effective {
        Some(b) => EnableBinding {
            mode: DependencyMode::Managed,
            base_url: b.base_url.clone(),
            declared_version: b.declared_version.clone(),
        },
        None if shared_source_pack => {
            let default = crate::managed_dependency::net_port::default_base_url_for_pack(pack_id);
            if default.is_empty() {
                EnableBinding {
                    mode: DependencyMode::Config,
                    base_url: String::new(),
                    declared_version: String::new(),
                }
            } else {
                EnableBinding {
                    mode: DependencyMode::Managed,
                    base_url: default.to_string(),
                    declared_version: pack_version.to_string(),
                }
            }
        }
        None => EnableBinding {
            mode: DependencyMode::Config,
            base_url: String::new(),
            declared_version: String::new(),
        },
    }
}

/// 启用 pack 后同步托管记录（拉取 feed → 决策 → register）。
pub fn on_pack_enabled(
    app_data: &Path,
    pack: &InstalledPackRecord,
    pack_id: &str,
    shared_source_pack: bool,
) -> Result<(), String> {
    let host_can_run_feed_artifacts =
        crate::platform::current().capabilities().sidecar_native_artifacts;
    let feed_cfg = crate::managed_dependency::feed::load_feed(app_data);
    let manifest = crate::managed_dependency::feed::fetch_manifest(
        &feed_cfg,
        crate::managed_dependency::store::fetch_manifest_text,
    )
    .unwrap_or(None);
    let feed_binding = manifest
        .as_ref()
        .and_then(|m| crate::managed_dependency::feed::resolve_managed_binding(Some(m), pack_id));
    let binding = decide_enable_binding(
        pack_id,
        &pack.version,
        shared_source_pack,
        host_can_run_feed_artifacts,
        feed_binding.as_ref(),
    );
    crate::managed_dependency::registry::register_for_enabled_pack(
        app_data,
        pack,
        pack_id,
        binding.mode,
        binding.base_url,
        CredentialSource::None,
        binding.declared_version,
    )
    .map(|_| ())
}

/// 停用 pack 后注销托管记录。
pub fn on_pack_disabled(app_data: &Path, pack_id: &str) -> Result<(), String> {
    crate::managed_dependency::registry::unregister_for_pack(app_data, pack_id).map(|_| ())
}

/// 从权限列表判断是否具备 spawnSidecar。
pub fn has_spawn_sidecar_permission(permissions: &[ExtensionPermission]) -> bool {
    permissions.contains(&ExtensionPermission::SpawnSidecar)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decide_prefers_feed_binding_when_host_can_run() {
        let feed = ManagedBinding {
            declared_version: "1.2.3".into(),
            base_url: "http://127.0.0.1:19999".into(),
        };
        let got = decide_enable_binding("awam.tool-runtime", "0.1.0", true, true, Some(&feed));
        assert_eq!(
            got,
            EnableBinding {
                mode: DependencyMode::Managed,
                base_url: "http://127.0.0.1:19999".into(),
                declared_version: "1.2.3".into(),
            }
        );
    }

    #[test]
    fn decide_ignores_feed_when_host_cannot_run_artifacts() {
        let feed = ManagedBinding {
            declared_version: "1.2.3".into(),
            base_url: "http://127.0.0.1:19999".into(),
        };
        let got = decide_enable_binding("awam.tool-runtime", "0.9.0", true, false, Some(&feed));
        assert_eq!(got.mode, DependencyMode::Managed);
        assert_eq!(got.base_url, "http://127.0.0.1:18778");
        assert_eq!(got.declared_version, "0.9.0");
    }

    #[test]
    fn decide_shared_source_unknown_pack_falls_to_config() {
        let got = decide_enable_binding("awam.unknown", "0.1.0", true, true, None);
        assert_eq!(
            got,
            EnableBinding {
                mode: DependencyMode::Config,
                base_url: String::new(),
                declared_version: String::new(),
            }
        );
    }

    #[test]
    fn decide_no_feed_no_shared_is_config() {
        let got = decide_enable_binding("awam.tool-runtime", "0.1.0", false, true, None);
        assert_eq!(got.mode, DependencyMode::Config);
        assert!(got.base_url.is_empty());
    }

    #[test]
    fn eligibility_requires_sidecars_and_permission() {
        assert!(pack_eligible_for_managed_sync(true, true));
        assert!(!pack_eligible_for_managed_sync(true, false));
        assert!(!pack_eligible_for_managed_sync(false, true));
    }
}
