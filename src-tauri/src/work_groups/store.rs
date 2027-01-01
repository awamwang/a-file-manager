// SPDX-License-Identifier: GPL-3.0-or-later

use super::sync::default_document;
use super::types::UserWorkGroups;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

pub const WORK_GROUPS_FILE_NAME: &str = "work-groups.json";

/// FIL-68：pin 与 openState 同住 work-groups.json；串行化所有 load→save，
/// 避免并发写同一文件互相覆盖（lost update）。命令均为同步 fn，阻塞安全。
static DOC_LOCK: Mutex<()> = Mutex::new(());

/// 跨模块（work_groups / projects）共享的文档写锁。
pub fn lock_document() -> Result<MutexGuard<'static, ()>, String> {
    DOC_LOCK
        .lock()
        .map_err(|_| "work-groups doc lock poisoned".to_string())
}

pub fn work_groups_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(WORK_GROUPS_FILE_NAME)
}

pub fn load_from_path(config_dir: &Path) -> Result<UserWorkGroups, String> {
    let path = work_groups_file_path(config_dir);
    if !path.exists() {
        let document = default_document();
        save_to_path(config_dir, &document)?;
        return Ok(document);
    }
    let text =
        fs::read_to_string(&path).map_err(|err| format!("Failed to read work groups: {err}"))?;
    let (mut document, migrated_pinned_tabs) = parse_document(&text)?;
    if migrated_pinned_tabs {
        // 旧版单值 pinnedTab 字段已并入 pinnedTabs 数组，立即按新 wire 形状写回。
        save_to_path(config_dir, &document)?;
    }
    if document.work_groups.is_empty() {
        document = default_document();
        save_to_path(config_dir, &document)?;
    }
    if !document
        .work_groups
        .iter()
        .any(|group| group.id == document.active_work_group_id)
    {
        document.active_work_group_id = document.work_groups[0].id.clone();
        save_to_path(config_dir, &document)?;
    }
    Ok(document)
}

/// 解析 work-groups.json，并把旧版顶层单值 `pinnedTab` 迁移为 `pinnedTabs` 数组。
/// 返回 `(document, migrated)`；`migrated` 为 true 时调用方应写回新形状。
fn parse_document(text: &str) -> Result<(UserWorkGroups, bool), String> {
    let mut value: serde_json::Value = serde_json::from_str(text)
        .map_err(|err| format!("Failed to parse work groups JSON: {err}"))?;
    let mut migrated = false;
    if let Some(obj) = value.as_object_mut() {
        let list_has_items = obj
            .get("pinnedTabs")
            .and_then(|v| v.as_array())
            .map(|rows| !rows.is_empty())
            .unwrap_or(false);
        if let Some(legacy) = obj.remove("pinnedTab") {
            if !legacy.is_null() {
                if !list_has_items {
                    obj.insert(
                        "pinnedTabs".to_string(),
                        serde_json::Value::Array(vec![legacy]),
                    );
                }
                migrated = true;
            }
        }
    }
    let document: UserWorkGroups = serde_json::from_value(value)
        .map_err(|err| format!("Failed to parse work groups JSON: {err}"))?;
    Ok((document, migrated))
}

pub fn save_to_path(config_dir: &Path, document: &UserWorkGroups) -> Result<(), String> {
    fs::create_dir_all(config_dir)
        .map_err(|err| format!("Failed to create work groups directory: {err}"))?;
    let path = work_groups_file_path(config_dir);
    let text = serde_json::to_string_pretty(document)
        .map_err(|err| format!("Failed to serialize work groups: {err}"))?;
    fs::write(&path, text).map_err(|err| format!("Failed to write work groups: {err}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work_groups::sync::create_work_group_in_list;

    #[test]
    fn persists_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "a-file-manager-wg-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let mut document = load_from_path(&dir).unwrap();
        let (groups, created) =
            create_work_group_in_list(&document.work_groups, Some("Focus".into()));
        document.work_groups = groups;
        document.active_work_group_id = created.id.clone();
        save_to_path(&dir, &document).unwrap();

        let loaded = load_from_path(&dir).unwrap();
        assert_eq!(loaded.active_work_group_id, created.id);
        assert!(loaded.work_groups.iter().any(|g| g.name == "Focus"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pinned_tabs_round_trip_keeps_wire_shape() {
        use crate::work_groups::types::PinnedTab;

        let dir = std::env::temp_dir().join(format!(
            "a-file-manager-wg-pin-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let pinned_a = PinnedTab {
            path: r"D:/pinned-a".to_string(),
            name: "pinned-a".to_string(),
            tab_type: "directory".to_string(),
            strip_index: 0,
        };
        let pinned_b = PinnedTab {
            path: r"D:/pinned-b".to_string(),
            name: "pinned-b".to_string(),
            tab_type: "file".to_string(),
            strip_index: 3,
        };

        let mut document = load_from_path(&dir).unwrap();
        document.pinned_tabs = vec![pinned_a.clone(), pinned_b.clone()];
        save_to_path(&dir, &document).unwrap();

        // 落盘 wire 形状：顶层 pinnedTabs 数组 + camelCase + type 改名；不再写旧单值字段。
        let raw = fs::read_to_string(work_groups_file_path(&dir)).unwrap();
        assert!(raw.contains("\"pinnedTabs\""), "missing pinnedTabs key: {raw}");
        assert!(
            !raw.contains("\"pinnedTab\""),
            "legacy pinnedTab key must not be written: {raw}"
        );
        assert!(raw.contains("\"stripIndex\": 3"), "missing stripIndex: {raw}");
        assert!(raw.contains("\"type\": \"file\""), "missing type rename: {raw}");

        // 多个固定标签按数组顺序原样回读。
        let loaded = load_from_path(&dir).unwrap();
        assert_eq!(loaded.pinned_tabs, vec![pinned_a.clone(), pinned_b]);

        // 旧文件只有单值 pinnedTab：读盘迁移为 pinnedTabs 数组并写回新形状。
        let legacy = serde_json::json!({
            "workGroups": document.work_groups.clone(),
            "activeWorkGroupId": document.active_work_group_id.clone(),
            "pinnedTab": {
                "path": r"D:/legacy-pin",
                "name": "legacy-pin",
                "type": "directory",
                "stripIndex": 2
            }
        });
        fs::write(work_groups_file_path(&dir), legacy.to_string()).unwrap();
        let migrated = load_from_path(&dir).unwrap();
        assert_eq!(migrated.pinned_tabs.len(), 1);
        assert_eq!(migrated.pinned_tabs[0].path, r"D:/legacy-pin");
        assert_eq!(migrated.pinned_tabs[0].strip_index, 2);
        let rewritten = fs::read_to_string(work_groups_file_path(&dir)).unwrap();
        assert!(rewritten.contains("\"pinnedTabs\""), "migration must write pinnedTabs: {rewritten}");
        assert!(!rewritten.contains("\"pinnedTab\""), "legacy key must be dropped: {rewritten}");

        // 旧文件缺 pinnedTabs 字段（#[serde(default)]）仍可解析为空列表。
        let legacy_empty = serde_json::json!({
            "workGroups": document.work_groups.clone(),
            "activeWorkGroupId": document.active_work_group_id.clone(),
        });
        fs::write(work_groups_file_path(&dir), legacy_empty.to_string()).unwrap();
        let manual = load_from_path(&dir).unwrap();
        assert!(manual.pinned_tabs.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
