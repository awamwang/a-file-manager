// SPDX-License-Identifier: GPL-3.0-or-later

use super::types::{
    FeaturePackManifest, GatewayCompat, SidecarContribution, FEATURE_PACK_API_VERSION,
};
use super::types_v2::{
    detect_generation, AfmExtensionManifest, ManifestGeneration, AFM_EXTENSION_API_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

const STATE_FILE_NAME: &str = "state.json";
const PACK_MANIFEST_FILE: &str = "pack.json";

/// 只用来嗅探 `apiVersion` 的最小结构，避免为未知版本做完整反序列化。
#[derive(Debug, Deserialize)]
struct ApiVersionPeek {
    #[serde(rename = "apiVersion", default)]
    api_version: String,
}

/// 按 `apiVersion` 分派后的清单。
#[derive(Debug, Clone)]
pub enum AnyManifest {
    /// 当前模型 `afm-extension.1`。
    Current(AfmExtensionManifest),
    /// 旧模型 `feature-pack.1`，需要引导重装。
    Legacy(FeaturePackManifest),
}

impl AnyManifest {
    #[allow(dead_code)] // 仅测试使用
    pub fn generation(&self) -> ManifestGeneration {
        match self {
            AnyManifest::Current(_) => ManifestGeneration::Current,
            AnyManifest::Legacy(_) => ManifestGeneration::LegacyFeaturePack,
        }
    }

    pub fn id(&self) -> &str {
        match self {
            AnyManifest::Current(m) => &m.id,
            AnyManifest::Legacy(m) => &m.id,
        }
    }

    #[allow(dead_code)] // 仅测试使用
    pub fn name(&self) -> &str {
        match self {
            AnyManifest::Current(m) => &m.name,
            AnyManifest::Legacy(m) => &m.name,
        }
    }

    #[allow(dead_code)] // 仅测试使用
    pub fn version(&self) -> &str {
        match self {
            AnyManifest::Current(m) => &m.version,
            AnyManifest::Legacy(m) => &m.version,
        }
    }
}

/// Feature Pack 启用状态（`{root}/state.json`）。
///
/// `lazy` 是按需加载（activationEvents 惰性激活）开关，逐 pack 持久化，缺省 `false`
/// （随应用启动预热 = 旧语义）。旧 state.json 没有该字段时由 `serde(default)` 补齐。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PackStateFile {
    #[serde(default)]
    pub enabled: BTreeMap<String, bool>,
    #[serde(default)]
    pub lazy: BTreeMap<String, bool>,
}

/// `{app_data_dir}/feature-packs`
pub fn packs_root(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("feature-packs")
}

/// `{root}/{id}`
pub fn pack_dir(root: &Path, id: &str) -> PathBuf {
    root.join(id)
}

/// 读取清单并按 `apiVersion` 分派：当前模型完整校验，旧模型保留供迁移检测。
/// 未知版本直接拒绝（不静默忽略）。
pub fn read_manifest_any(dir: &Path) -> Result<AnyManifest, String> {
    let path = dir.join(PACK_MANIFEST_FILE);
    let text = fs::read_to_string(&path)
        .map_err(|err| format!("Failed to read pack.json at {}: {err}", path.display()))?;
    let peek: ApiVersionPeek = serde_json::from_str(&text)
        .map_err(|err| format!("Failed to parse pack.json apiVersion: {err}"))?;
    match detect_generation(&peek.api_version) {
        ManifestGeneration::Current => {
            let manifest: AfmExtensionManifest = serde_json::from_str(&text)
                .map_err(|err| format!("Failed to parse afm-extension.1 manifest: {err}"))?;
            manifest.validate()?;
            Ok(AnyManifest::Current(manifest))
        }
        ManifestGeneration::LegacyFeaturePack => {
            let manifest: FeaturePackManifest = serde_json::from_str(&text)
                .map_err(|err| format!("Failed to parse feature-pack.1 manifest: {err}"))?;
            validate_manifest(&manifest)?;
            Ok(AnyManifest::Legacy(manifest))
        }
        ManifestGeneration::Unknown => Err(format!(
            "Unsupported extension apiVersion '{}' (expected {AFM_EXTENSION_API_VERSION} or {FEATURE_PACK_API_VERSION})",
            peek.api_version
        )),
    }
}

/// 读取某 pack 的 sidecar 贡献，两代清单通吃。
///
/// 托管拉起（`managed_dependency`）与 tool_runtime 侧判定都要求「按装好的目录直接读」，
/// 若这里只认旧清单，v2 包会**静默**变成「没有 sidecar」——服务起不来且没有错误可查。
pub fn read_sidecars(dir: &Path) -> Result<Vec<SidecarContribution>, String> {
    match read_manifest_any(dir)? {
        AnyManifest::Current(manifest) => Ok(manifest.contributions.sidecars),
        AnyManifest::Legacy(manifest) => Ok(manifest.contributions.sidecars),
    }
}

/// 读取某 pack 的 `gatewayCompat`（两代清单一视同仁）；未声明返回 `None`。
pub fn read_gateway_compat(dir: &Path) -> Result<Option<GatewayCompat>, String> {
    match read_manifest_any(dir)? {
        AnyManifest::Current(manifest) => Ok(manifest.gateway_compat),
        AnyManifest::Legacy(manifest) => Ok(manifest.gateway_compat),
    }
}

/// 写入 `{root}/state.json` 中指定 Pack 的启用标记。
pub fn write_enabled_state(root: &Path, id: &str, enabled: bool) -> Result<(), String> {
    validate_pack_id(id)?;
    let mut state = load_state(root)?;
    state.enabled.insert(id.to_string(), enabled);
    save_state(root, &state)
}

/// 写入 `{root}/state.json` 中指定 Pack 的按需加载标记（`true` = 不随启动自动拉起服务）。
pub fn write_lazy_state(root: &Path, id: &str, lazy: bool) -> Result<(), String> {
    validate_pack_id(id)?;
    let mut state = load_state(root)?;
    state.lazy.insert(id.to_string(), lazy);
    save_state(root, &state)
}

/// 读取 `{root}/state.json`；文件不存在时返回空状态。
pub fn load_state(root: &Path) -> Result<PackStateFile, String> {
    let path = root.join(STATE_FILE_NAME);
    if !path.exists() {
        return Ok(PackStateFile::default());
    }
    let text = fs::read_to_string(&path)
        .map_err(|err| format!("Failed to read pack state at {}: {err}", path.display()))?;
    serde_json::from_str(&text).map_err(|err| format!("Failed to parse pack state: {err}"))
}

/// 校验 `pack.json` 后将源目录拷贝到 `{app_data}/feature-packs/{id}`（先写临时目录再 rename）。
/// 支持两代清单（`afm-extension.1` / `feature-pack.1`），返回归一化前的原始清单。
pub fn install_from_directory(
    app_data_dir: &Path,
    source_dir: &Path,
) -> Result<AnyManifest, String> {
    let manifest = read_manifest_any(source_dir)?;
    let id = manifest.id().to_string();
    validate_pack_id(&id)?;
    let root = packs_root(app_data_dir);
    fs::create_dir_all(&root)
        .map_err(|err| format!("Failed to create feature-packs directory: {err}"))?;

    let dest = pack_dir(&root, &id);
    let staging = root.join(format!(".{}.staging-{}", id, std::process::id()));
    if staging.exists() {
        remove_path(&staging)?;
    }
    if let Err(err) = copy_pack_tree(source_dir, &staging) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    if let Err(err) = commit_staging(&staging, &dest) {
        let _ = remove_path(&staging);
        return Err(err);
    }
    read_manifest_any(&dest)
}

/// 将 zip 安全解压到目标目录（拒绝 zip-slip）。
pub fn extract_pack_zip(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_dir)
        .map_err(|err| format!("Failed to create zip extract directory: {err}"))?;
    let file = File::open(zip_path)
        .map_err(|err| format!("Failed to open zip {}: {err}", zip_path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("Invalid Feature Pack zip {}: {err}", zip_path.display()))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|err| format!("Failed to read zip entry {i}: {err}"))?;
        let raw_name = entry.name().to_string();
        let Some(rel) = sanitize_zip_entry_path(&raw_name) else {
            return Err(format!("Unsafe zip entry path: {raw_name}"));
        };
        let out_path = dest_dir.join(&rel);
        if entry.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            fs::create_dir_all(&out_path)
                .map_err(|err| format!("Failed to create zip dir {}: {err}", out_path.display()))?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                format!("Failed to create zip parent {}: {err}", parent.display())
            })?;
        }
        // Preserve the archive's Unix mode for scripts/sidecars. Without this,
        // a pack installed from the feed loses +x and its sidecar cannot start
        // on macOS — while the same pack installed from a folder keeps +x via
        // fs::copy. The platform adapter no-ops on Windows.
        let unix_mode = entry.unix_mode();
        let mut outfile = File::create(&out_path)
            .map_err(|err| format!("Failed to create {}: {err}", out_path.display()))?;
        io::copy(&mut entry, &mut outfile)
            .map_err(|err| format!("Failed to extract {}: {err}", out_path.display()))?;
        drop(outfile);
        crate::platform::make_executable(&out_path, unix_mode)
            .map_err(|err| format!("Failed to set mode for {}: {err}", out_path.display()))?;
    }
    Ok(())
}

/// 定位解压目录中的 `pack.json` 根（支持 zip 内单层包裹目录）。
pub fn find_pack_root(extracted: &Path) -> Result<PathBuf, String> {
    if extracted.join(PACK_MANIFEST_FILE).is_file() {
        return Ok(extracted.to_path_buf());
    }
    let mut found = Vec::new();
    let entries = fs::read_dir(extracted)
        .map_err(|err| format!("Failed to read extracted pack: {err}"))?;
    for entry in entries {
        let entry = entry.map_err(|err| format!("Failed to read extracted entry: {err}"))?;
        let path = entry.path();
        if path.is_dir() && path.join(PACK_MANIFEST_FILE).is_file() {
            found.push(path);
        }
    }
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err("pack.json not found in zip".to_string()),
        _ => Err("zip contains multiple pack.json roots".to_string()),
    }
}

fn sanitize_zip_entry_path(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(s) => out.push(s),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

/// 删除本机 Pack 目录并清除启用状态。
pub fn uninstall_pack(app_data_dir: &Path, id: &str) -> Result<(), String> {
    validate_pack_id(id)?;
    let root = packs_root(app_data_dir);
    let dest = pack_dir(&root, id);
    if dest.exists() {
        remove_path(&dest)?;
    }
    let mut state = load_state(&root)?;
    let removed_enabled = state.enabled.remove(id).is_some();
    let removed_lazy = state.lazy.remove(id).is_some();
    if removed_enabled || removed_lazy {
        save_state(&root, &state)?;
    }
    Ok(())
}

fn validate_manifest(manifest: &FeaturePackManifest) -> Result<(), String> {
    if manifest.api_version != FEATURE_PACK_API_VERSION {
        return Err(format!(
            "Unsupported Feature Pack apiVersion '{}' (expected {FEATURE_PACK_API_VERSION})",
            manifest.api_version
        ));
    }
    validate_pack_id(&manifest.id)
}

fn validate_pack_id(id: &str) -> Result<(), String> {
    if is_valid_pack_id(id) {
        Ok(())
    } else {
        Err(format!(
            "Invalid Feature Pack id '{id}' (must match ^[A-Za-z0-9._-]+$)"
        ))
    }
}

fn is_valid_pack_id(id: &str) -> bool {
    if id == "." || id == ".." {
        return false;
    }
    !id.is_empty()
        && id.bytes().all(|b| {
            matches!(
                b,
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'
            )
        })
}

fn save_state(root: &Path, state: &PackStateFile) -> Result<(), String> {
    fs::create_dir_all(root)
        .map_err(|err| format!("Failed to create feature-packs directory: {err}"))?;
    let path = root.join(STATE_FILE_NAME);
    let text = serde_json::to_string_pretty(state)
        .map_err(|err| format!("Failed to serialize pack state: {err}"))?;
    write_text_atomic(&path, &text)
}

fn write_text_atomic(path: &Path, text: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Pack state path has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Failed to create pack state directory: {err}"))?;
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| STATE_FILE_NAME.to_string());
    let tmp = parent.join(format!(".{file_name}.{}.tmp", std::process::id()));
    fs::write(&tmp, text).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to write pack state staging file: {err}")
    })?;
    if path.exists() {
        let parked = parent.join(format!(".{file_name}.{}.parked", std::process::id()));
        if let Err(err) = fs::rename(path, &parked) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed to park existing pack state: {err}"));
        }
        match fs::rename(&tmp, path) {
            Ok(()) => {
                let _ = fs::remove_file(&parked);
                Ok(())
            }
            Err(err) => {
                let _ = fs::rename(&parked, path);
                let _ = fs::remove_file(&tmp);
                Err(format!("Failed to replace pack state: {err}"))
            }
        }
    } else {
        fs::rename(&tmp, path).map_err(|err| {
            let _ = fs::remove_file(&tmp);
            format!("Failed to commit pack state: {err}")
        })
    }
}

/// 只拷贝普通文件与目录，跳过符号链接与重解析点，避免逃出 Pack 源目录。
fn copy_pack_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|err| format!("Failed to create pack directory: {err}"))?;
    for entry in fs::read_dir(src).map_err(|err| format!("Failed to read pack source: {err}"))? {
        let entry = entry.map_err(|err| format!("Failed to read pack entry: {err}"))?;
        let from = entry.path();
        let meta = fs::symlink_metadata(&from)
            .map_err(|err| format!("Failed to stat pack entry {}: {err}", from.display()))?;
        if is_unsafe_entry(&meta) {
            continue;
        }
        let to = dst.join(entry.file_name());
        if meta.is_dir() {
            copy_pack_tree(&from, &to)?;
        } else if meta.is_file() {
            fs::copy(&from, &to)
                .map_err(|err| format!("Failed to copy pack file {}: {err}", from.display()))?;
        }
    }
    Ok(())
}

fn is_unsafe_entry(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn commit_staging(staging: &Path, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        let file_name = dest
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "pack".to_string());
        let parent = dest
            .parent()
            .ok_or_else(|| "Pack destination has no parent directory".to_string())?;
        let parked = parent.join(format!(".{file_name}.parked-{}", std::process::id()));
        if parked.exists() {
            remove_path(&parked)?;
        }
        fs::rename(dest, &parked)
            .map_err(|err| format!("Failed to park existing pack directory: {err}"))?;
        match fs::rename(staging, dest) {
            Ok(()) => {
                let _ = remove_path(&parked);
                Ok(())
            }
            Err(err) => {
                let _ = fs::rename(&parked, dest);
                Err(format!("Failed to commit pack directory: {err}"))
            }
        }
    } else {
        fs::rename(staging, dest).map_err(|err| format!("Failed to commit pack directory: {err}"))
    }
}

fn remove_path(path: &Path) -> Result<(), String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(format!("Failed to stat path {}: {err}", path.display())),
    };
    if meta.is_dir() {
        fs::remove_dir_all(path)
            .map_err(|err| format!("Failed to remove directory {}: {err}", path.display()))
    } else {
        fs::remove_file(path)
            .map_err(|err| format!("Failed to remove file {}: {err}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extension_host::types_v2::ExtensionKind;

    fn write_pack_json(dir: &Path, json: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(PACK_MANIFEST_FILE), json).unwrap();
    }

    #[test]
    fn install_from_directory_copies_manifest() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(
            src.join("pack.json"),
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        )
        .unwrap();
        let app = tmp.path().join("appdata");
        let man = install_from_directory(&app, &src).unwrap();
        assert_eq!(man.id(), "demo.pack");
        assert!(pack_dir(&packs_root(&app), "demo.pack")
            .join("pack.json")
            .is_file());
    }

    #[test]
    fn rejects_bad_api_version() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_pack_json(
            &src,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"vnext.1","permissions":[],"contributions":{}}"#,
        );
        let app = tmp.path().join("appdata");
        let err = install_from_directory(&app, &src).unwrap_err();
        assert!(err.contains("apiVersion"));
        assert!(err.contains("feature-pack.1"));
        assert!(!pack_dir(&packs_root(&app), "demo.pack").exists());
    }

    #[test]
    fn rejects_invalid_pack_id() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_pack_json(
            &src,
            r#"{"id":"../escape","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        );
        let app = tmp.path().join("appdata");
        let err = install_from_directory(&app, &src).unwrap_err();
        assert!(err.contains("Invalid Feature Pack id"));
        assert!(!packs_root(&app).join("escape").exists());
    }

    #[test]
    fn rejects_dot_segment_pack_id() {
        for bad_id in [".", ".."] {
            let tmp = tempfile::tempdir().unwrap();
            let src = tmp.path().join("src-pack");
            let json = format!(
                r#"{{"id":"{bad_id}","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{{}}}}"#,
            );
            write_pack_json(&src, &json);
            let app = tmp.path().join("appdata");
            let err = install_from_directory(&app, &src).unwrap_err();
            assert!(
                err.contains("Invalid Feature Pack id"),
                "id={bad_id}: {err}"
            );
            assert!(!pack_dir(&packs_root(&app), bad_id).exists());
        }
    }

    #[test]
    fn write_enabled_state_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let root = packs_root(tmp.path());
        write_enabled_state(&root, "demo.pack", true).unwrap();
        let state = load_state(&root).unwrap();
        assert_eq!(state.enabled.get("demo.pack"), Some(&true));
        write_enabled_state(&root, "demo.pack", false).unwrap();
        let state = load_state(&root).unwrap();
        assert_eq!(state.enabled.get("demo.pack"), Some(&false));
    }

    #[test]
    fn write_lazy_state_round_trip_and_uninstall_clears_it() {
        let tmp = tempfile::tempdir().unwrap();
        let root = packs_root(tmp.path());
        // 旧 state.json（无 lazy 字段）必须能读：缺省 = 非惰性。
        let state = load_state(&root).unwrap();
        assert_eq!(state.lazy.get("demo.pack"), None);
        write_lazy_state(&root, "demo.pack", true).unwrap();
        assert_eq!(load_state(&root).unwrap().lazy.get("demo.pack"), Some(&true));
        write_lazy_state(&root, "demo.pack", false).unwrap();
        assert_eq!(load_state(&root).unwrap().lazy.get("demo.pack"), Some(&false));

        let src = tmp.path().join("src-pack");
        write_pack_json(
            &src,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        );
        let app = tmp.path().join("appdata");
        install_from_directory(&app, &src).unwrap();
        let root = packs_root(&app);
        write_lazy_state(&root, "demo.pack", true).unwrap();
        uninstall_pack(&app, "demo.pack").unwrap();
        assert!(!load_state(&root).unwrap().lazy.contains_key("demo.pack"));
    }

    #[test]
    fn legacy_state_file_without_lazy_field_still_loads() {
        let tmp = tempfile::tempdir().unwrap();
        let root = packs_root(tmp.path());
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(STATE_FILE_NAME), r#"{"enabled":{"demo.pack":true}}"#).unwrap();
        let state = load_state(&root).unwrap();
        assert_eq!(state.enabled.get("demo.pack"), Some(&true));
        assert!(state.lazy.is_empty());
    }

    #[test]
    fn uninstall_pack_removes_directory_and_state() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_pack_json(
            &src,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        );
        let app = tmp.path().join("appdata");
        install_from_directory(&app, &src).unwrap();
        let root = packs_root(&app);
        write_enabled_state(&root, "demo.pack", true).unwrap();
        uninstall_pack(&app, "demo.pack").unwrap();
        assert!(!pack_dir(&root, "demo.pack").exists());
        assert!(!load_state(&root).unwrap().enabled.contains_key("demo.pack"));
    }

    #[test]
    fn copy_skips_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src-pack");
        write_pack_json(
            &src,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        );
        let secret = tmp.path().join("secret.txt");
        std::fs::write(&secret, "secret").unwrap();
        let link = src.join("escaped.txt");
        let created = {
            #[cfg(windows)]
            {
                std::os::windows::fs::symlink_file(&secret, &link).is_ok()
            }
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&secret, &link).is_ok()
            }
            #[cfg(not(any(windows, unix)))]
            {
                false
            }
        };
        if !created {
            return;
        }
        let app = tmp.path().join("appdata");
        install_from_directory(&app, &src).unwrap();
        assert!(!pack_dir(&packs_root(&app), "demo.pack")
            .join("escaped.txt")
            .exists());
        assert!(pack_dir(&packs_root(&app), "demo.pack")
            .join("pack.json")
            .is_file());
    }

    fn write_pack_zip(path: &Path, json: &str, nested_dir: Option<&str>) {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        use zip::CompressionMethod;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let entry_name = match nested_dir {
            Some(dir) => format!("{dir}/{PACK_MANIFEST_FILE}"),
            None => PACK_MANIFEST_FILE.to_string(),
        };
        zip.start_file(entry_name, options).unwrap();
        zip.write_all(json.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn extract_nested_zip_then_install_from_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let zip_path = tmp.path().join("demo.zip");
        write_pack_zip(
            &zip_path,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
            Some("demo.pack"),
        );
        let extracted = tmp.path().join("extracted");
        extract_pack_zip(&zip_path, &extracted).unwrap();
        let pack_root = find_pack_root(&extracted).unwrap();
        let app = tmp.path().join("appdata");
        let man = install_from_directory(&app, &pack_root).unwrap();
        assert_eq!(man.id(), "demo.pack");
        assert!(pack_dir(&packs_root(&app), "demo.pack")
            .join("pack.json")
            .is_file());
    }

    #[cfg(unix)]
    #[test]
    fn extract_pack_zip_makes_entries_executable_on_unix() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        use zip::write::SimpleFileOptions;
        use zip::CompressionMethod;
        let tmp = tempfile::tempdir().unwrap();
        let zip_path = tmp.path().join("tool.zip");
        let file = File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.start_file(
            "sidecar",
            SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .unix_permissions(0o755),
        )
        .unwrap();
        zip.write_all(b"#!/bin/sh\necho hi\n").unwrap();
        zip.finish().unwrap();

        let dest = tmp.path().join("out");
        extract_pack_zip(&zip_path, &dest).unwrap();
        let mode = std::fs::metadata(dest.join("sidecar"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        // Even a zip without a stored Unix mode gets +x so pack scripts run.
        assert_eq!(mode & 0o111, 0o111, "extracted script must be executable: {mode:o}");
    }

    #[test]
    fn extract_pack_zip_rejects_zip_slip() {
        assert!(sanitize_zip_entry_path("../evil.txt").is_none());
        assert!(sanitize_zip_entry_path("ok/a.txt").is_some());
    }

    #[test]
    fn read_manifest_any_detects_current_v2() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("pack");
        write_pack_json(
            &dir,
            r#"{
                "id":"awam.demo","name":"Demo","version":"0.1.0",
                "apiVersion":"afm-extension.1","extensionKind":"script",
                "engines":{"afm":"afm-extension.1"},
                "main":"main.py",
                "contributions":{"webviews":[],"hooks":[]}
            }"#,
        );
        let manifest = read_manifest_any(&dir).unwrap();
        assert_eq!(manifest.generation(), ManifestGeneration::Current);
        assert!(matches!(manifest, AnyManifest::Current(_)));
    }

    /// 托管拉起与 tool_runtime 都按「装好的目录」直接读 sidecar / gatewayCompat；
    /// 这条用例钉住两代清单都能读到（v1 静默变「没有 sidecar」是最贵的静默失败）。
    #[test]
    fn read_sidecars_and_gateway_compat_support_both_generations() {
        let tmp = tempfile::tempdir().unwrap();
        let v2 = tmp.path().join("v2");
        write_pack_json(
            &v2,
            r#"{
                "id":"awam.svc","name":"Svc","version":"0.2.0",
                "apiVersion":"afm-extension.1","extensionKind":"service",
                "engines":{"afm":"afm-extension.1","python":">=3.12,<4"},
                "main":"src/server.py",
                "gatewayCompat":{"minVersion":"0.1.0","maxVersion":"1.0.0"},
                "contributions":{
                    "sidecars":[{"id":"svc","command":"src/server.py","args":["http"]}]
                }
            }"#,
        );
        let sidecars = read_sidecars(&v2).unwrap();
        assert_eq!(sidecars.len(), 1);
        assert_eq!(sidecars[0].id, "svc");
        let compat = read_gateway_compat(&v2).unwrap().expect("v2 gatewayCompat");
        assert_eq!(compat.min_version, "0.1.0");
        assert_eq!(compat.max_version, "1.0.0");

        let v1 = tmp.path().join("v1");
        write_pack_json(
            &v1,
            r#"{
                "id":"legacy.pack","name":"Legacy","version":"0.1.0",
                "apiVersion":"feature-pack.1","permissions":["spawnSidecar"],
                "gatewayCompat":{"minVersion":"0.2.0","maxVersion":"2.0.0"},
                "contributions":{"sidecars":[{"id":"old","command":"old.exe","args":[]}]}
            }"#,
        );
        let sidecars = read_sidecars(&v1).unwrap();
        assert_eq!(sidecars.len(), 1);
        assert_eq!(sidecars[0].id, "old");
        let compat = read_gateway_compat(&v1).unwrap().expect("v1 gatewayCompat");
        assert_eq!(compat.min_version, "0.2.0");
    }

    #[test]
    fn read_manifest_any_detects_legacy_v1() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("pack");
        write_pack_json(
            &dir,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"feature-pack.1","permissions":[],"contributions":{}}"#,
        );
        let manifest = read_manifest_any(&dir).unwrap();
        assert_eq!(manifest.generation(), ManifestGeneration::LegacyFeaturePack);
        assert!(matches!(manifest, AnyManifest::Legacy(_)));
    }

    #[test]
    fn read_manifest_any_rejects_unknown_version() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("pack");
        write_pack_json(
            &dir,
            r#"{"id":"demo.pack","name":"Demo","version":"0.1.0","apiVersion":"vnext.9","permissions":[],"contributions":{}}"#,
        );
        let err = read_manifest_any(&dir).unwrap_err();
        assert!(err.contains("Unsupported extension apiVersion"), "{err}");
    }

    #[test]
    fn shipped_service_packs_parse_as_current_v2() {
        // 仓库内随包分发的扩展必须始终是合法的 afm-extension.1 service 档。
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../packs");
        for name in ["tool-runtime", "file-gateway", "knowledge", "ditto"] {
            let dir = base.join(name);
            let manifest =
                read_manifest_any(&dir).unwrap_or_else(|err| panic!("{name}: {err}"));
            assert_eq!(manifest.generation(), ManifestGeneration::Current, "{name}");
            match manifest {
                AnyManifest::Current(m) => {
                    assert_eq!(
                        m.extension_kind,
                        ExtensionKind::Service,
                        "{name} must be a service extension"
                    );
                    assert!(m.main.is_some(), "{name} needs a main entry");
                    assert_eq!(
                        m.engines.python.as_deref(),
                        Some(">=3.12,<4"),
                        "{name} must declare a python range"
                    );
                }
                AnyManifest::Legacy(_) => panic!("{name} must not be legacy"),
            }
        }
    }
}
