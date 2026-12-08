// SPDX-License-Identifier: GPL-3.0-or-later

use std::fs;
use std::path::{Component, Path, PathBuf};

/// 安装包根相对的操作手册路径（ADR 0041）。
pub const PACK_USAGE_HANDBOOK_REL: &str = "docs/usage.md";

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct PackUsageHandbookDoc {
    pub pack_id: String,
    pub relative_path: String,
    pub content: String,
}

pub fn pack_usage_handbook_rel_path() -> &'static str {
    PACK_USAGE_HANDBOOK_REL
}

pub fn pack_usage_handbook_file_path(pack_install_dir: &Path) -> PathBuf {
    pack_install_dir.join(PACK_USAGE_HANDBOOK_REL)
}

/// 已安装扩展目录下是否存在约定手册文件（常规文件，非目录）。
pub fn pack_usage_handbook_exists(pack_install_dir: &Path) -> bool {
    let path = pack_usage_handbook_file_path(pack_install_dir);
    path.is_file()
}

fn resolve_under_pack_root(pack_install_dir: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let canonical_pack = pack_install_dir
        .canonicalize()
        .map_err(|err| format!("无法解析扩展安装目录: {err}"))?;
    let canonical_file = candidate
        .canonicalize()
        .map_err(|err| format!("无法解析操作手册路径: {err}"))?;
    if !canonical_file.starts_with(&canonical_pack) {
        return Err("操作手册路径越界".into());
    }
    Ok(canonical_file)
}

/// 读取包内操作手册全文；路径必须落在安装目录内。
pub fn read_pack_usage_handbook(
    pack_id: &str,
    pack_install_dir: &Path,
) -> Result<PackUsageHandbookDoc, String> {
    let rel = Path::new(PACK_USAGE_HANDBOOK_REL);
    if rel
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return Err("操作手册相对路径非法".into());
    }
    let file_path = pack_usage_handbook_file_path(pack_install_dir);
    if !file_path.is_file() {
        return Err("操作手册不存在".into());
    }
    let _ = resolve_under_pack_root(pack_install_dir, &file_path)?;
    let content = fs::read_to_string(&file_path)
        .map_err(|err| format!("读取操作手册失败: {err}"))?;
    Ok(PackUsageHandbookDoc {
        pack_id: pack_id.to_owned(),
        relative_path: PACK_USAGE_HANDBOOK_REL.to_owned(),
        content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn handbook_rel_path_is_docs_usage_md() {
        assert_eq!(pack_usage_handbook_rel_path(), "docs/usage.md");
    }

    #[test]
    fn probe_false_when_missing() {
        let dir = tempdir().expect("tempdir");
        assert!(!pack_usage_handbook_exists(dir.path()));
    }

    #[test]
    fn probe_true_and_read_roundtrip() {
        let dir = tempdir().expect("tempdir");
        let docs = dir.path().join("docs");
        fs::create_dir_all(&docs).expect("mkdir");
        let body = "# handbook\n\nhello";
        fs::write(docs.join("usage.md"), body).expect("write");
        assert!(pack_usage_handbook_exists(dir.path()));
        let doc = read_pack_usage_handbook("awam.knowledge", dir.path()).expect("read");
        assert_eq!(doc.pack_id, "awam.knowledge");
        assert_eq!(doc.relative_path, "docs/usage.md");
        assert_eq!(doc.content, body);
    }

    #[test]
    fn read_fails_when_only_directory() {
        let dir = tempdir().expect("tempdir");
        let docs = dir.path().join("docs");
        fs::create_dir_all(docs.join("usage.md")).expect("mkdir as usage.md");
        assert!(!pack_usage_handbook_exists(dir.path()));
        assert!(read_pack_usage_handbook("x", dir.path()).is_err());
    }
}