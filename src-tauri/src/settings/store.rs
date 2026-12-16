// SPDX-License-Identifier: GPL-3.0-or-later

use super::defaults::default_document;
use super::migrate::{apply_patch, migrate_to_latest};
use super::types::SettingsDocument;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const SETTINGS_FILE_NAME: &str = "settings.json";

pub fn settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(SETTINGS_FILE_NAME)
}

pub fn load_from_path(config_dir: &Path) -> Result<SettingsDocument, String> {
    let path = settings_file_path(config_dir);
    if !path.exists() {
        let document = default_document();
        save_to_path(config_dir, &document)?;
        return Ok(document);
    }

    let text = fs::read_to_string(&path)
        .map_err(|err| format!("Failed to read settings: {err}"))?;
    let raw: Value = serde_json::from_str(&text)
        .map_err(|err| format!("Failed to parse settings JSON: {err}"))?;
    // Read-only by contract: a load MUST NOT re-save.
    //
    // `migrate_to_latest` runs `sanitize_document`, which drops every key absent from
    // `definition_map()`. Pack `config[]` keys — explicit (`power.awamDitto*`) or
    // implicit (`ext.<pack>.<id>`) — only join that map after
    // `extension_host::load_from_disk` syncs the overlay, but startup reads (theme /
    // gateway URL / knowledge service) run before that sync. The old code re-saved
    // that pre-sync document on every read, silently purging the user's pack values
    // (folders / URLs / tokens) from disk on each boot.
    //
    // Migrations are additive and idempotent, and values reach disk only through
    // explicit writes (`set_values_at_path`, always after the overlay is synced), so
    // never persisting here is both loss-free and keeps stale-key cleanup on writes.
    let migrated = migrate_to_latest(&raw)?;
    Ok(migrated.document)
}

pub fn save_to_path(config_dir: &Path, document: &SettingsDocument) -> Result<(), String> {
    fs::create_dir_all(config_dir)
        .map_err(|err| format!("Failed to create settings directory: {err}"))?;
    let path = settings_file_path(config_dir);
    let text = serde_json::to_string_pretty(document)
        .map_err(|err| format!("Failed to serialize settings: {err}"))?;
    fs::write(&path, text).map_err(|err| format!("Failed to write settings: {err}"))?;
    Ok(())
}

pub fn set_values_at_path(
    config_dir: &Path,
    patch: BTreeMap<String, Value>,
) -> Result<SettingsDocument, String> {
    let current = load_from_path(config_dir)?;
    let next = apply_patch(current, patch)?;
    save_to_path(config_dir, &next)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn persists_round_trip_under_temp_dir() {
        let dir = std::env::temp_dir().join(format!(
            "a-file-manager-settings-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let mut patch = BTreeMap::new();
        patch.insert("core.theme".to_string(), json!("dark"));
        let saved = set_values_at_path(&dir, patch).unwrap();
        assert_eq!(saved.values.get("core.theme"), Some(&json!("dark")));

        let loaded = load_from_path(&dir).unwrap();
        assert_eq!(loaded.values.get("core.theme"), Some(&json!("dark")));
        assert_eq!(
            loaded.values.get("core.listDensity"),
            Some(&json!("standard"))
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_never_purges_stored_keys_missing_from_schema() {
        // 根因回归：启动早期 pack overlay 未同步时，任何不在 definition_map 的已存键
        // （显式 power.awamDitto* / 隐式 ext.<pack>.<id>）旧实现会在 load_from_path 里
        // sanitize 后回写而被抹掉，用户扩展配置重启即丢。读路径改为只读后，磁盘值必须原样保留。
        use super::super::types::SETTINGS_SCHEMA_VERSION;
        let dir = std::env::temp_dir().join(format!(
            "a-file-manager-settings-readonly-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let raw = json!({
            "version": SETTINGS_SCHEMA_VERSION,
            "values": {
                "core.theme": "dark",
                "ext.awam.unknown-pack.orphan-key": "keepme",
                "power.awamUnknownOverlayKey": "alsockeep"
            }
        });
        fs::write(settings_file_path(&dir), serde_json::to_string(&raw).unwrap()).unwrap();

        let doc = load_from_path(&dir).unwrap();
        // 返回的内存文档仍按 schema 收敛（孤儿键不在表里）——
        assert!(!doc.values.contains_key("ext.awam.unknown-pack.orphan-key"));
        // 但磁盘绝不会被这次“读取”重写掉用户的扩展值。
        let on_disk = fs::read_to_string(settings_file_path(&dir)).unwrap();
        assert!(on_disk.contains("ext.awam.unknown-pack.orphan-key"));
        assert!(on_disk.contains("keepme"));
        assert!(on_disk.contains("power.awamUnknownOverlayKey"));
        assert!(on_disk.contains("alsockeep"));

        let _ = fs::remove_dir_all(&dir);
    }
}
