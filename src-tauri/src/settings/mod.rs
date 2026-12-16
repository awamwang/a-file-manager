// SPDX-License-Identifier: GPL-3.0-or-later
//! Settings schema v1 — Rust authority (Core / Power / Experimental).

mod defaults;
mod migrate;
pub(crate) mod overlay;
pub(crate) mod platform_policy;
mod sanitize;
mod store;
mod types;

use defaults::schema_manifest;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use store::{load_from_path, set_values_at_path};
use tauri::{AppHandle, Manager};
use types::{SettingsDocument, SettingsSchemaManifest};

fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|err| format!("Failed to resolve app config dir: {err}"))
}

/// Read a boolean setting from disk (defaults to `false` on missing/error).
pub fn read_bool_setting(app: &AppHandle, key: &str) -> bool {
    read_bool_setting_or(app, key, false)
}

/// Read a boolean setting; use `default` when missing or unloadable.
pub fn read_bool_setting_or(app: &AppHandle, key: &str, default: bool) -> bool {
    let Ok(dir) = config_dir(app) else {
        return default;
    };
    let Ok(document) = load_from_path(&dir) else {
        return default;
    };
    document
        .values
        .get(key)
        .and_then(|value| value.as_bool())
        .unwrap_or(default)
}

/// Read a string setting from disk (empty on missing/error).
pub fn read_string_setting(app: &AppHandle, key: &str) -> String {
    let Ok(dir) = config_dir(app) else {
        return String::new();
    };
    let Ok(document) = load_from_path(&dir) else {
        return String::new();
    };
    document
        .values
        .get(key)
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string()
}

/// Load settings document from a config directory (used by Discovery blacklist sync).
pub fn store_load_for_discovery(config_dir: &std::path::Path) -> Result<SettingsDocument, String> {
    load_from_path(config_dir)
}

#[tauri::command]
pub fn settings_schema_get() -> SettingsSchemaManifest {
    schema_manifest()
}

#[tauri::command]
pub fn settings_get(app: AppHandle) -> Result<SettingsDocument, String> {
    let dir = config_dir(&app)?;
    load_from_path(&dir)
}

#[tauri::command]
pub async fn settings_set(
    app: AppHandle,
    patch: BTreeMap<String, Value>,
) -> Result<SettingsDocument, String> {
    // Every branch below touches disk, and `power.thumbnailDiskCache=off` wipes the
    // entire persisted thumbnail store (observed 3187 files / 512 MB). As a *sync*
    // command that ran on the IPC main thread and froze the whole UI during a plain
    // "save settings", so the body is handed to a blocking thread.
    tauri::async_runtime::spawn_blocking(move || settings_set_blocking(app, patch))
        .await
        .unwrap_or_else(|err| Err(format!("settings_set failed: {err}")))
}

pub(crate) fn settings_set_blocking(
    app: AppHandle,
    patch: BTreeMap<String, Value>,
) -> Result<SettingsDocument, String> {
    let dir = config_dir(&app)?;
    // 变更前快照 + 受影响键集：保存后据此判断哪些「托管服务 config[].env」键真的改了值。
    let patch_keys: BTreeSet<String> = patch.keys().cloned().collect();
    let before = load_from_path(&dir).ok();
    let sync_blacklist = patch.contains_key("core.discoveryBlacklist");
    let sync_projects_root = patch.contains_key("core.projectsRoot");
    let sync_gateway_url = patch.contains_key(crate::providers::gateway::GATEWAY_URL_SETTING_KEY);
    let gateway_url_patch = patch
        .get(crate::providers::gateway::GATEWAY_URL_SETTING_KEY)
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let sync_knowledge_service = patch.contains_key(crate::knowledge_service::URL_SETTING_KEY)
        || patch.contains_key(crate::knowledge_service::TOKEN_SETTING_KEY);
    let thumbnail_cache_patch = patch
        .get("power.thumbnailDiskCache")
        .and_then(|value| value.as_bool());
    let document = set_values_at_path(&dir, patch)?;
    if let Some(enabled) = thumbnail_cache_patch {
        // Runtime switch for the persistent thumbnail store (disabling clears it).
        crate::shell_icons::disk_cache::set_enabled(enabled);
    }
    if sync_blacklist {
        crate::discovery::sync_blacklist_from_settings(&app);
    }
    if sync_projects_root {
        // Keep thin projects-index.json Root in sync with the setting (AIA-207 / C1).
        let _ = crate::projects::sync_index_root_from_settings(&app);
    }
    if sync_gateway_url {
        crate::providers::gateway::set_configured_gateway_url(gateway_url_patch.as_deref());
        // 网关地址变更后清空发现/列表会话缓存，下次进入 Providers 时重新探测。
        crate::providers::invalidate_provider_session();
    }
    if sync_knowledge_service {
        // awam-knowledge 服务地址/token 变更后同步运行时配置（ADR 0016）。
        // 从 patch 后的 document 取值，避免 patch 只含其中一项时清掉另一项。
        let url = document
            .values
            .get(crate::knowledge_service::URL_SETTING_KEY)
            .and_then(|value| value.as_str())
            .map(str::to_string);
        let token = document
            .values
            .get(crate::knowledge_service::TOKEN_SETTING_KEY)
            .and_then(|value| value.as_str())
            .map(str::to_string);
        crate::knowledge_service::set_configured(url.as_deref(), token.as_deref());
    }
    // 托管服务 env 变更 → 重启对应 sidecar，使「保存/重启后生效」承诺成立：运行中的进程
    // 只在启动时读 env，不重启拿不到新值（如 file-gateway Prowlarr 密钥、knowledge token）。
    // 仅重启 AFM 自启且当前在跑的实例；未改值 / 非 env 键 / 外部附着实例都不动。
    let changed: BTreeSet<String> = patch_keys
        .into_iter()
        .filter(|key| {
            before.as_ref().and_then(|doc| doc.values.get(key)) != document.values.get(key)
        })
        .collect();
    if !changed.is_empty() {
        for id in crate::managed_dependency::commands::restart_managed_for_changed_keys(
            &app, &dir, &changed,
        ) {
            eprintln!("restarted managed service '{id}' after config-env change");
        }
    }
    Ok(document)
}
