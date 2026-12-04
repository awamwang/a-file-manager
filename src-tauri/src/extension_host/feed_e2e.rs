// SPDX-License-Identifier: GPL-3.0-or-later
//! 本地模拟 feed 的端到端安装测试。
//!
//! 与 `host.rs` 里的单测不同，这里不打桩：本机起一个真 HTTP server 喂 manifest 与 zip，
//! 走真的 `ureq` 下载、真的 SHA-256 校验、真的解压落盘、真的默认启用、真的贡献聚合。
//! 目的是回答「一份本地 feed 能不能把包装成可用状态」，而不是「各段函数各自是否正确」。
//!
//! feed 布局与 `docs/feed-operations-runbook.md` 一致：
//! ```text
//! {base}/manifest.json
//! {base}/packs/awam.demo.zip   ← 含 pack.json + ui/index.html + ui/assets/main.js
//! ```

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::host::ExtensionHost;
use super::types::ExtensionRuntimeState;
use crate::managed_dependency::feed::{save_feed, FeedConfig};

/// 一个只服务静态字节的本机 feed。路由表在起监听后才构造（manifest 里要写真实端口）。
struct FeedServer {
    base: String,
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
}

impl FeedServer {
    fn start<F>(build_routes: F) -> Self
    where
        F: FnOnce(&str) -> BTreeMap<String, Vec<u8>>,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind local feed");
        let addr = listener.local_addr().expect("feed addr");
        let base = format!("http://{addr}");
        let routes = Arc::new(build_routes(&base));
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if flag.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut stream) = stream else { continue };
                serve_one(&mut stream, &routes);
            }
        });
        Self { base, addr, stop }
    }
}

impl Drop for FeedServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // 唤醒阻塞在 accept 上的循环，让它读到 stop 后退出。
        let _ = TcpStream::connect(self.addr);
    }
}

fn serve_one(stream: &mut TcpStream, routes: &BTreeMap<String, Vec<u8>>) {
    let mut buf = [0u8; 4096];
    let read = stream.read(&mut buf).unwrap_or(0);
    let request = String::from_utf8_lossy(&buf[..read]);
    let path = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/");
    match routes.get(path) {
        Some(body) => {
            let content_type = if path.ends_with(".json") {
                "application/json"
            } else {
                "application/octet-stream"
            };
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body);
        }
        None => {
            let _ = stream.write_all(
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
        }
    }
    let _ = stream.flush();
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn manifest_json(base: &str, sha: &str, version: &str) -> String {
    format!(
        r#"{{
  "schema": 1,
  "entries": [],
  "packs": [
    {{
      "packId": "awam.demo",
      "name": "Demo Pack",
      "version": "{version}",
      "installUrl": "{base}/packs/awam.demo.zip",
      "sha256": "{sha}"
    }}
  ]
}}"#
    )
}

fn pack_manifest_json(version: &str) -> String {
    format!(
        r#"{{
  "id": "awam.demo",
  "name": "Demo Pack",
  "version": "{version}",
  "apiVersion": "afm-extension.1",
  "extensionKind": "uiOnly",
  "permissions": ["uiCommands"],
  "contributions": {{
    "extensionsSections": [
      {{ "id": "demo", "labelKey": "nav.demo", "entry": "webview:awam.demo/main", "order": 10 }}
    ],
    "webviews": [
      {{ "id": "main", "entry": "ui/index.html", "place": "extensionPage", "order": 10 }}
    ]
  }}
}}"#
    )
}

/// 安装包 zip：清单 + 页面产物（页面必须随包走，否则装完点开是空白）。
fn pack_zip(version: &str) -> Vec<u8> {
    use std::io::Cursor;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let options =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut put = |name: &str, body: &[u8]| {
            zip.start_file(name, options).unwrap();
            zip.write_all(body).unwrap();
        };
        put("pack.json", pack_manifest_json(version).as_bytes());
        put(
            "ui/index.html",
            b"<!doctype html><html><body><div id=\"app\"></div></body></html>",
        );
        put("ui/assets/main.js", b"// demo pack page");
        zip.finish().unwrap();
    }
    buf.into_inner()
}

fn write_feed_config(app_data: &std::path::Path, base: &str) {
    save_feed(
        app_data,
        &FeedConfig {
            manifest_url: format!("{base}/manifest.json"),
            fallback_manifest_url: String::new(),
            allow_hosts: vec!["127.0.0.1".to_string()],
        },
    )
    .unwrap();
}

/// 端到端：本地 feed 列表 → 安装 → 默认启用 → 页面落盘 → 贡献可寻址 → 再装即 update。
#[test]
fn local_feed_install_end_to_end() {
    let zip = pack_zip("0.1.0");
    let sha = sha256_hex(&zip);
    let server = FeedServer::start(|base| {
        let mut routes = BTreeMap::new();
        routes.insert(
            "/manifest.json".to_string(),
            manifest_json(base, &sha, "0.1.0").into_bytes(),
        );
        routes.insert("/packs/awam.demo.zip".to_string(), zip);
        routes
    });

    let tmp = tempfile::tempdir().unwrap();
    let app = tmp.path().join("appdata");
    std::fs::create_dir_all(&app).unwrap();
    write_feed_config(&app, &server.base);

    let host = ExtensionHost::new();
    host.load_from_disk(&app).unwrap();

    // 1. 商店列表能读到这份 feed，且标记未安装。
    let list = host.list_installable_packs().expect("list feed packs");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].pack_id, "awam.demo");
    assert!(!list[0].installed);

    // 2. 安装：默认启用（装完就能用），不是「已安装待启用」。
    let installed = host.install_pack_from_feed("awam.demo").expect("install");
    assert!(installed.success, "{:?}", installed.error);
    assert!(!installed.updated);
    let pack = installed.pack.expect("record");
    assert_eq!(pack.version, "0.1.0");
    assert_eq!(
        pack.state,
        ExtensionRuntimeState::Enabled,
        "feed install must land enabled"
    );

    // 3. 页面产物随包落盘——否则分区点开是空白。
    let dir = std::path::Path::new(&pack.install_path);
    assert!(dir.join("pack.json").is_file());
    assert!(dir.join("ui/index.html").is_file());
    assert!(dir.join("ui/assets/main.js").is_file());

    // 4. 贡献立即可寻址（分区入口指向本包的 webview，而不是内置组件）。
    let contribs = host.list_contributions().expect("contributions");
    assert!(
        contribs
            .extensions_sections
            .iter()
            .any(|section| section.entry == "webview:awam.demo/main"),
        "section must point at the pack webview, got {:?}",
        contribs.extensions_sections
    );
    assert!(contribs
        .webviews
        .iter()
        .any(|webview| webview.pack_id.as_deref() == Some("awam.demo") && webview.id == "main"));

    // 5. 再装一次同 id = update：不产生第二条记录，也不把包停用。
    let again = host.install_pack_from_feed("awam.demo").expect("reinstall");
    assert!(again.success, "{:?}", again.error);
    assert!(again.updated, "second install must be an update");
    assert_eq!(again.previous_version.as_deref(), Some("0.1.0"));
    assert_eq!(
        again.pack.expect("record").state,
        ExtensionRuntimeState::Enabled
    );
    assert_eq!(host.list_packs().unwrap().len(), 1);

    // 6. 列表回读为已安装（界面刷新后的状态）。
    let after = host.list_installable_packs().unwrap();
    assert!(after[0].installed);
    assert_eq!(after[0].installed_version.as_deref(), Some("0.1.0"));
}

/// 摘要不符必须拒绝且不落盘：feed 是不可信输入，SHA-256 是唯一完整性保证。
#[test]
fn local_feed_rejects_sha_mismatch() {
    let zip = pack_zip("0.1.0");
    let wrong = "0".repeat(64);
    let server = FeedServer::start(|base| {
        let mut routes = BTreeMap::new();
        routes.insert(
            "/manifest.json".to_string(),
            manifest_json(base, &wrong, "0.1.0").into_bytes(),
        );
        routes.insert("/packs/awam.demo.zip".to_string(), zip);
        routes
    });

    let tmp = tempfile::tempdir().unwrap();
    let app = tmp.path().join("appdata");
    std::fs::create_dir_all(&app).unwrap();
    write_feed_config(&app, &server.base);

    let host = ExtensionHost::new();
    host.load_from_disk(&app).unwrap();

    let err = host
        .install_pack_from_feed("awam.demo")
        .expect_err("digest mismatch must fail the install");
    assert!(
        err.to_lowercase().contains("checksum"),
        "error should name the integrity check, got: {err}"
    );
    assert!(
        host.list_packs().unwrap().is_empty(),
        "a rejected install must not leave a record behind"
    );
    assert!(
        !super::pack_fs::pack_dir(&super::pack_fs::packs_root(&app), "awam.demo").exists(),
        "a rejected install must not leave files behind"
    );
}
