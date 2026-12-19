// SPDX-License-Identifier: GPL-3.0-or-later
//! Webview 页面 HTML 读取（供宿主注入 CSP + `<base>` 后经 `srcdoc` 装载）。
//!
//! 页面不再直接以 asset URL 塞进 iframe：宿主读出 HTML 原文，在 `<head>` 起始处注入
//! `Content-Security-Policy` meta 与 `<base href>`，再交给 `srcdoc`。这样 CSP 不依赖
//! 改写已安装的 pack 文件（安装树保持原样、dev 热重载也不受影响）。
//!
//! 入口路径来自清单 `webviews[].entry`，必须限制在 pack 根内：只接受纯相对路径
//! （全是 Normal 分量），绝对路径 / 盘符 / `..` 一律拒绝。

use std::path::{Component, Path, PathBuf};

/// 把清单里的 `entry` 解析成 pack 根下的安全相对路径。
pub fn safe_relative_entry(entry: &str) -> Result<PathBuf, String> {
    let trimmed = entry.trim();
    if trimmed.is_empty() {
        return Err("webview entry is empty".to_string());
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err(format!(
            "webview entry must be relative to the pack root: {trimmed}"
        ));
    }
    let mut out = PathBuf::new();
    for component in rel.components() {
        match component {
            Component::Normal(part) => out.push(part),
            _ => {
                return Err(format!(
                    "webview entry contains a forbidden path segment: {trimmed}"
                ));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err("webview entry is empty".to_string());
    }
    Ok(out)
}

/// 读取 pack 根下的 Webview HTML 原文。缺文件 / 越界路径返回明确错误。
pub fn read_webview_html(pack_root: &Path, entry: &str) -> Result<String, String> {
    let rel = safe_relative_entry(entry)?;
    let path = pack_root.join(&rel);
    if !path.is_file() {
        return Err(format!("webview entry not found: {}", path.display()));
    }
    std::fs::read_to_string(&path)
        .map_err(|err| format!("failed to read webview entry '{}': {err}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_html_inside_pack_root() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("ui")).unwrap();
        std::fs::write(tmp.path().join("ui/index.html"), "<html><body>ok</body></html>").unwrap();
        let html = read_webview_html(tmp.path(), "ui/index.html").unwrap();
        assert!(html.contains("ok"));
    }

    #[test]
    fn rejects_missing_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let err = read_webview_html(tmp.path(), "ui/missing.html").unwrap_err();
        assert!(err.contains("not found"), "{err}");
    }

    #[test]
    fn rejects_path_traversal_and_absolute_entries() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("secret.html"), "secret").unwrap();
        for bad in ["../secret.html", "ui/../../secret.html", "..", ""] {
            let err = read_webview_html(tmp.path(), bad).unwrap_err();
            assert!(
                err.contains("forbidden path segment") || err.contains("empty"),
                "{bad}: {err}"
            );
        }
        std::fs::create_dir_all(tmp.path().join("ui")).unwrap();
        let abs = tmp.path().join("ui/index.html");
        std::fs::write(&abs, "x").unwrap();
        let err = read_webview_html(tmp.path(), &abs.to_string_lossy()).unwrap_err();
        assert!(err.contains("relative") || err.contains("forbidden"), "{err}");
    }
}
