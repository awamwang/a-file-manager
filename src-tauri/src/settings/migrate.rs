// SPDX-License-Identifier: GPL-3.0-or-later

use super::defaults::default_document;
use super::sanitize::sanitize_document;
use super::types::{SettingsDocument, SettingsMigrateResult, SETTINGS_SCHEMA_VERSION};
use serde_json::Value;
use std::collections::BTreeMap;

/// Accept `{ version, values }` or a flat map with optional `version` / `__schemaVersion`.
pub fn parse_raw_document(raw: &Value) -> Result<(u32, BTreeMap<String, Value>), String> {
    let object = raw
        .as_object()
        .ok_or_else(|| "Settings document must be a JSON object".to_string())?;

    if let (Some(version_value), Some(values_value)) = (object.get("version"), object.get("values"))
    {
        let version = version_value
            .as_u64()
            .ok_or_else(|| "settings.version must be a number".to_string())?
            as u32;
        let values_obj = values_value
            .as_object()
            .ok_or_else(|| "settings.values must be an object".to_string())?;
        let mut values = BTreeMap::new();
        for (key, value) in values_obj {
            values.insert(key.clone(), value.clone());
        }
        return Ok((version, values));
    }

    let mut values = BTreeMap::new();
    let mut version = 0u32;
    for (key, value) in object {
        if key == "__schemaVersion" || key == "version" {
            if let Some(number) = value.as_u64() {
                version = number as u32;
            }
            continue;
        }
        if key == "values" {
            continue;
        }
        values.insert(key.clone(), value.clone());
    }
    Ok((version, values))
}

pub fn migrate_to_latest(raw: &Value) -> Result<SettingsMigrateResult, String> {
    let (mut from_version, mut values) = parse_raw_document(raw)?;
    let original_version = from_version;
    let mut notes = Vec::new();

    if from_version > SETTINGS_SCHEMA_VERSION {
        return Err(format!(
            "Settings schema version {from_version} is newer than supported {SETTINGS_SCHEMA_VERSION}"
        ));
    }

    while from_version < SETTINGS_SCHEMA_VERSION {
        let next = from_version + 1;
        migrate_step(&mut values, from_version, next, &mut notes)?;
        from_version = next;
    }

    let document = sanitize_document(SettingsDocument {
        version: SETTINGS_SCHEMA_VERSION,
        values,
    });

    Ok(SettingsMigrateResult {
        document,
        from_version: original_version,
        to_version: SETTINGS_SCHEMA_VERSION,
        migrated: original_version != SETTINGS_SCHEMA_VERSION,
        notes,
    })
}

fn migrate_step(
    values: &mut BTreeMap<String, Value>,
    from: u32,
    to: u32,
    notes: &mut Vec<String>,
) -> Result<(), String> {
    match (from, to) {
        (0, 1) => {
            if let Some(theme) = values.remove("theme") {
                values.insert("core.theme".to_string(), theme);
                notes.push("Renamed theme → core.theme".to_string());
            }
            if let Some(language) = values.remove("language") {
                let locale = language
                    .as_str()
                    .map(|text| Value::String(text.to_string()))
                    .or_else(|| {
                        language
                            .get("locale")
                            .and_then(|v| v.as_str())
                            .map(|text| Value::String(text.to_string()))
                    })
                    .unwrap_or(Value::String("en".to_string()));
                values.insert("core.language".to_string(), locale);
                notes.push("Renamed language → core.language".to_string());
            }
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Migrated flat/legacy settings to schema v1".to_string());
            Ok(())
        }
        (1, 2) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added new-file/folder default name settings (schema v2)".to_string());
            Ok(())
        }
        (2, 3) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added experimental.previewPane (schema v3)".to_string());
            Ok(())
        }
        (3, 4) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added open-tool toggles/paths + navigator view mode (schema v4)".to_string(),
            );
            Ok(())
        }
        (4, 5) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            // Preserve list/details; new icon sizes are opt-in via UI.
            notes.push(
                "Expanded navigator view modes (icons large/medium/small; schema v5)".to_string(),
            );
            Ok(())
        }
        (5, 6) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added core.newTabBehavior (guide | duplicate; schema v6)".to_string());
            Ok(())
        }
        (6, 7) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added preview.externalProvider (auto|peek|quicklook|builtin|off; schema v7)"
                    .to_string(),
            );
            Ok(())
        }
        (7, 8) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.providerPreloadKnowledge (schema v8)".to_string(),
            );
            Ok(())
        }
        (8, 9) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added core.projectsRoot (Projects Root; schema v9)".to_string(),
            );
            Ok(())
        }
        (9, 10) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.awamGatewayUrl (schema v10)".to_string(),
            );
            Ok(())
        }
        (10, 11) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added core.openTool.qwenwork.* + core.openTool.custom (schema v11)".to_string(),
            );
            Ok(())
        }
        (11, 12) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.awamKnowledgeServiceUrl + power.awamKnowledgeServiceToken (schema v12)"
                    .to_string(),
            );
            Ok(())
        }
        (12, 13) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added voice input keys power.voiceSearchAutoStart + power.sttBaseUrl/sttModel/sttApiKey (schema v13)"
                    .to_string(),
            );
            Ok(())
        }
        (13, 14) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.awamKnowledgeDataRoot + power.awamKnowledgeSourceId (schema v14)"
                    .to_string(),
            );
            Ok(())
        }
        (14, 15) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added core.openTool.order (schema v15)".to_string());
            Ok(())
        }
        (15, 16) => {
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.awamKnowledgeSecretScript/SecretAgentToken/SecretId (schema v16)"
                    .to_string(),
            );
            Ok(())
        }
        (16, 17) => {
            // ADR 0030：布尔分组开关 → 分组字段枚举（true→type；false/缺省→none）。
            // 新键（排序字段/方向、分组方向）由 defaults 补齐；or_insert 不会覆盖
            // 已迁移出的 navigatorGroupBy。
            let group_by = match values.get("core.navigatorGroupByType") {
                Some(Value::Bool(true)) => "type",
                _ => "none",
            };
            if !values.contains_key("core.navigatorGroupBy") {
                values.insert(
                    "core.navigatorGroupBy".to_string(),
                    Value::String(group_by.to_string()),
                );
                notes.push(format!(
                    "Converted core.navigatorGroupByType → core.navigatorGroupBy={group_by} (schema v17)"
                ));
            }
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            Ok(())
        }
        (17, 18) => {
            // ADR 0031: drill depth level (1..5, default 2). Additive only —
            // no old value is migrated; the drill switch itself is session state.
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added core.navigatorDrillDepth (schema v18)".to_string());
            Ok(())
        }
        (18, 19) => {
            // 7.2x open-tool expansion: enabled/path pairs for the ten new
            // presets (sublime/notepadpp/windsurf/idea/pycharm/webstorm/
            // sevenzip/chrome/edge/vlc). Additive only.
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added core.openTool.* enabled/path pairs for ten new open tools (schema v19)".to_string());
            Ok(())
        }
        (19, 20) => {
            // ADR 0033: additive. Reuses the dormant power.perPathOverridesEnabled
            // as the per-folder view memory toggle (stored value untouched — no
            // special handling); backfills feature 2's navigatorLoadSystemView.
            // Also backfills the navigator type-filter category ↔ extension
            // override config (Settings → File types; "" = built-in defaults).
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.navigatorLoadSystemView and core.typeCategoryExtensions (schema v20)"
                    .to_string(),
            );
            Ok(())
        }
        (20, 21) => {
            // ADR 0034: additive. Backfills the shortcut-guide master switch
            // (default on); no stored value is rewritten.
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push("Added power.shortcutGuideEnabled (schema v21)".to_string());
            Ok(())
        }
        (21, 22) => {
            // ADR 0040 修订：建库真源 / 工作副本目录从 overlay 提升为内置 schema 键，
            // 修复启动期 overlay 未就绪时被 sanitize 抹除导致目录丢失。additive，仅回填缺省。
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added power.awamKnowledgeBuildSourcePath + power.awamKnowledgeBuildWorkCopyPath (schema v22)"
                    .to_string(),
            );
            Ok(())
        }
        (22, 23) => {
            // ADR 0046: additive Quick Tools preferences — backfill defaults
            // only (拼原路径 off / 剥离前缀 on / depth limit unlimited).
            for (key, value) in default_document().values {
                values.entry(key).or_insert(value);
            }
            notes.push(
                "Added core.flattenWithParentPrefix, core.flattenDepthLimit, core.mergeStripPrefix (schema v23)"
                    .to_string(),
            );
            Ok(())
        }
        _ => Err(format!("No migration path from {from} → {to}")),
    }
}

pub fn apply_patch(
    mut document: SettingsDocument,
    patch: BTreeMap<String, Value>,
) -> Result<SettingsDocument, String> {
    for (key, value) in patch {
        document.values.insert(key, value);
    }
    Ok(sanitize_document(document))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn migrates_legacy_flat_map() {
        let raw = json!({
            "theme": "dark",
            "language": "en"
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert!(result.migrated);
        assert_eq!(result.document.version, SETTINGS_SCHEMA_VERSION);
        assert_eq!(result.document.values.get("core.theme"), Some(&json!("dark")));
        assert_eq!(
            result.document.values.get("core.listDensity"),
            Some(&json!("standard"))
        );
    }

    #[test]
    fn apply_patch_round_trips_core_field() {
        let doc = default_document();
        let mut patch = BTreeMap::new();
        patch.insert("core.showHidden".to_string(), json!(true));
        let next = apply_patch(doc, patch).unwrap();
        assert_eq!(next.values.get("core.showHidden"), Some(&json!(true)));
        assert_eq!(next.values.get("core.listDensity"), Some(&json!("standard")));
    }

    fn v16_doc(group_by_type: Option<bool>) -> Value {
        let mut values = json!({});
        if let Some(flag) = group_by_type {
            values["core.navigatorGroupByType"] = json!(flag);
        }
        json!({ "version": 16, "values": values })
    }

    #[test]
    fn migrates_v16_group_by_type_true_to_type() {
        let result = migrate_to_latest(&v16_doc(Some(true))).unwrap();
        assert_eq!(result.from_version, 16);
        assert_eq!(
            result.document.values.get("core.navigatorGroupBy"),
            Some(&json!("type"))
        );
    }

    #[test]
    fn migrates_v16_group_by_type_false_to_none() {
        let result = migrate_to_latest(&v16_doc(Some(false))).unwrap();
        assert_eq!(
            result.document.values.get("core.navigatorGroupBy"),
            Some(&json!("none"))
        );
    }

    #[test]
    fn migrates_v16_missing_group_by_type_to_none_and_fills_sort_keys() {
        let result = migrate_to_latest(&v16_doc(None)).unwrap();
        assert_eq!(
            result.document.values.get("core.navigatorGroupBy"),
            Some(&json!("none"))
        );
        assert_eq!(
            result.document.values.get("core.navigatorSortColumn"),
            Some(&json!("name"))
        );
        assert_eq!(
            result.document.values.get("core.navigatorSortDirection"),
            Some(&json!("asc"))
        );
        assert_eq!(
            result.document.values.get("core.navigatorGroupDirection"),
            Some(&json!("asc"))
        );
    }

    #[test]
    fn migration_keeps_existing_v17_group_by_value() {
        let raw = json!({
            "version": 16,
            "values": { "core.navigatorGroupBy": "size" }
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result.document.values.get("core.navigatorGroupBy"),
            Some(&json!("size"))
        );
    }

    #[test]
    fn migrates_v17_to_v18_filling_default_drill_depth() {
        let raw = json!({ "version": 17, "values": {} });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(result.from_version, 17);
        assert_eq!(result.to_version, SETTINGS_SCHEMA_VERSION);
        // Number keys are sanitized through f64, so the stored value is 2.0.
        assert_eq!(
            result.document.values.get("core.navigatorDrillDepth"),
            Some(&json!(2.0))
        );
    }

    #[test]
    fn migration_keeps_existing_v18_drill_depth() {
        let raw = json!({
            "version": 17,
            "values": { "core.navigatorDrillDepth": 4 }
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result.document.values.get("core.navigatorDrillDepth"),
            Some(&json!(4.0))
        );
    }

    #[test]
    fn migrates_v18_to_v19_filling_new_open_tool_keys() {
        let raw = json!({ "version": 18, "values": { "core.openTool.vscode.enabled": false } });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(result.from_version, 18);
        assert_eq!(result.to_version, SETTINGS_SCHEMA_VERSION);
        // New keys are backfilled with defaults …
        assert_eq!(
            result.document.values.get("core.openTool.sublime.enabled"),
            Some(&json!(true))
        );
        assert_eq!(
            result.document.values.get("core.openTool.sevenzip.path"),
            Some(&json!(""))
        );
        // … while pre-existing values survive untouched.
        assert_eq!(
            result.document.values.get("core.openTool.vscode.enabled"),
            Some(&json!(false))
        );
    }

    #[test]
    fn migration_keeps_existing_v19_open_tool_toggle() {
        let raw = json!({
            "version": 18,
            "values": { "core.openTool.vlc.enabled": false }
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result.document.values.get("core.openTool.vlc.enabled"),
            Some(&json!(false))
        );
    }

    #[test]
    fn migrates_v19_to_v20_adding_load_system_view() {
        let raw = json!({ "version": 19, "values": {} });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(result.from_version, 19);
        assert_eq!(result.to_version, SETTINGS_SCHEMA_VERSION);
        assert_eq!(
            result.document.values.get("power.navigatorLoadSystemView"),
            Some(&json!(false))
        );
    }

    #[test]
    fn migrates_v19_adds_type_category_extensions() {
        // Settings → File types: the category ↔ extension override config is
        // backfilled empty (= built-in defaults).
        let raw = json!({ "version": 19, "values": {} });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result.document.values.get("core.typeCategoryExtensions"),
            Some(&json!(""))
        );
    }

    #[test]
    fn migrates_v21_to_v22_adding_knowledge_build_paths() {
        // ADR 0040 修订：建库真源 / 工作副本目录提升为内置 schema 键，v21 文档回填为空串。
        let raw = json!({ "version": 21, "values": {} });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(result.to_version, SETTINGS_SCHEMA_VERSION);
        assert_eq!(
            result
                .document
                .values
                .get("power.awamKnowledgeBuildSourcePath"),
            Some(&json!(""))
        );
        assert_eq!(
            result
                .document
                .values
                .get("power.awamKnowledgeBuildWorkCopyPath"),
            Some(&json!(""))
        );
    }

    #[test]
    fn migration_keeps_existing_knowledge_build_path_value() {
        // 回归：这两个键此前是 overlay-only，启动期 overlay 未就绪时会被 sanitize 抹除并回写，
        // 用户填写的目录重启后丢失。提升为内置键后，即便无任何 overlay 注册，已存值也必须保留。
        let raw = json!({
            "version": 22,
            "values": {
                "power.awamKnowledgeBuildSourcePath": "G:\\Data\\knowledge\\logseq\\main",
                "power.awamKnowledgeBuildWorkCopyPath": "G:\\Knowledge\\data\\logseq-main"
            }
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result
                .document
                .values
                .get("power.awamKnowledgeBuildSourcePath"),
            Some(&json!("G:\\Data\\knowledge\\logseq\\main"))
        );
        assert_eq!(
            result
                .document
                .values
                .get("power.awamKnowledgeBuildWorkCopyPath"),
            Some(&json!("G:\\Knowledge\\data\\logseq-main"))
        );
    }

    #[test]
    fn migration_v20_does_not_touch_existing_per_path_override_value() {
        // ADR 0033 reuses the key but leaves a stored value untouched (no special
        // handling of the historical placeholder).
        let raw = json!({
            "version": 19,
            "values": { "power.perPathOverridesEnabled": false }
        });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(
            result.document.values.get("power.perPathOverridesEnabled"),
            Some(&json!(false))
        );
    }

    #[test]
    fn migrates_v22_to_v23_filling_quick_tools_defaults() {
        let raw = json!({ "version": 22, "values": {} });
        let result = migrate_to_latest(&raw).unwrap();
        assert_eq!(result.from_version, 22);
        assert_eq!(result.to_version, 23);
        assert!(result.notes.iter().any(|note| note.contains("schema v23")));
        assert_eq!(
            result.document.values.get("core.flattenWithParentPrefix"),
            Some(&json!(false))
        );
        assert_eq!(
            result.document.values.get("core.flattenDepthLimit"),
            Some(&json!(0.0))
        );
        assert_eq!(
            result.document.values.get("core.mergeStripPrefix"),
            Some(&json!(true))
        );
    }
}
