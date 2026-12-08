// SPDX-License-Identifier: GPL-3.0-or-later
//! Discovery — Everything IPC first-class (ADR 0002). No `es.exe` product path.

mod backend;
mod blacklist;
mod everything_ipc;
mod fallback;
#[cfg(test)]
mod mock;
mod platform_backend;
mod service;
mod types;

use everything_ipc::WindowsEverythingIpc;
use platform_backend::PlatformSearchBackend;
use service::DiscoveryService;
use std::sync::{Arc, LazyLock};
use tauri::{AppHandle, Manager};
use types::{DiscoverySearchOptions, DiscoverySearchResult, DiscoveryStatus};

static DISCOVERY: LazyLock<DiscoveryService> = LazyLock::new(|| {
    // 7.21: the host index is chosen by the platform adapter, not by a
    // `#[cfg]` inside this module. Windows keeps Everything IPC verbatim;
    // macOS uses Spotlight; other Unix targets keep the explicit stub.
    let backend: Arc<dyn backend::EverythingBackend> = match crate::platform::global_search_engine()
    {
        crate::platform::GlobalSearchEngine::Spotlight => Arc::new(PlatformSearchBackend),
        _ => Arc::new(WindowsEverythingIpc),
    };
    // Fallback off by default — no dual-default with self-index.
    DiscoveryService::new(backend, false)
});

/// Apply persisted `core.discoveryBlacklist` into the live Discovery service (AIA-61).
pub fn sync_blacklist_from_settings(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let Ok(document) = crate::settings::store_load_for_discovery(&dir) else {
        return;
    };
    let entries = document
        .values
        .get("core.discoveryBlacklist")
        .and_then(|value| value.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    DISCOVERY.set_blacklist(entries);
}

#[tauri::command]
pub fn discovery_status() -> DiscoveryStatus {
    DISCOVERY.status()
}

/// Deferred totitems probe (empty Everything query). Call after light `discovery_status`.
#[tauri::command]
pub fn discovery_estimate_count() -> Option<u64> {
    DISCOVERY.estimate_item_count()
}

#[tauri::command]
pub fn discovery_set_fallback_enabled(enabled: bool) -> DiscoveryStatus {
    DISCOVERY.set_fallback_enabled(enabled);
    DISCOVERY.status()
}

#[tauri::command]
pub fn discovery_search(
    query: String,
    options: Option<DiscoverySearchOptions>,
) -> Result<DiscoverySearchResult, String> {
    DISCOVERY.search(query, options)
}

#[tauri::command]
pub fn discovery_set_blacklist(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<DiscoveryStatus, String> {
    let cleaned = DISCOVERY.set_blacklist(paths);
    // Persist alongside other Core settings.
    let mut patch = std::collections::BTreeMap::new();
    patch.insert(
        "core.discoveryBlacklist".to_string(),
        serde_json::Value::Array(
            cleaned
                .iter()
                .map(|path| serde_json::Value::String(path.clone()))
                .collect(),
        ),
    );
    // Sync variant: this patch only carries `core.discoveryBlacklist`, so it can
    // never hit the thumbnail-store wipe that made the command form go async.
    crate::settings::settings_set_blocking(app, patch)?;
    Ok(DISCOVERY.status())
}
