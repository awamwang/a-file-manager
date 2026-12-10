// SPDX-License-Identifier: GPL-3.0-or-later
//! dev 构建专用的本地 dogfood feed 静态服务（Extensions → Packs 分区「启动本地 Feed」按钮的后端）。
//!
//! 解决的问题：dev 模式把 feed 切到 `http://127.0.0.1:8078/manifest.json`（本地 dogfood 预设）
//! 之后，若没人起 feed 服务，商店列表 / 安装全部连接失败。本模块让应用自己把
//! `<repo>/.afm-local-feed`（`build_pack_feed.py local-feed` 的默认 `--out`）以静态 HTTP
//! 服务喂到 127.0.0.1:8078，一条按钮拉起，无需另开终端跑 `python -m http.server`。
//!
//! 边界（dev 工具的克制设计，勿放宽）：
//! - 三条命令全部 `cfg!(debug_assertions)` 门控，release 一律报错（FE 侧另有 `health_get.devBuild` 门控 UI）；
//! - 只绑 `127.0.0.1`，绝不对外网监听；
//! - 路径解析拒绝 `..` / `\` / `%`，只允许读根目录内的文件；
//! - `stop` 只停本应用拉起的服务；外部进程占用 8078 时 start 不报错、报告 `owned=false`
//!   （目标「本地 feed 在服务」已达成，杀外部进程不是本模块的事）。
//!
//! 服务根目录锚定在编译期 `CARGO_MANIFEST_DIR/../.afm-local-feed`：debug 构建即本仓库
//! 工作树，与 `tauri dev` 的运行环境一致；换机器 / 移走工作树的 debug 二进制会得到带
//! 修复指引的报错，而不是悄悄服务错目录。

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;

/// 本地 dogfood feed 的监听地址（与 `feedSource.ts` LOCAL_FEED_PRESET、
/// `build_pack_feed.py local-feed` 默认 `--base-url`/`--port` 三处对齐，由门禁钉住）。
pub const LOCAL_FEED_HOST: &str = "127.0.0.1";
pub const LOCAL_FEED_PORT: u16 = 8078;

/// dev 构建：本仓库工作树下的 dogfood feed 目录。
pub fn local_feed_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(".afm-local-feed")
}

/// 服务状态（FE 据此渲染 chip 与按钮禁用态）。
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DevFeedServerStatus {
    /// 8078 上有东西在应答（本应用的或外部的）。
    pub running: bool,
    /// 由本应用拉起（可以 stop）；false = 外部进程占用端口（如手动 `python -m http.server`）。
    pub owned: bool,
    pub manifest_url: String,
}

/// 一个只读静态文件服务。目录内容每次请求现读盘——feed 重建后无需重启服务。
struct ServerHandle {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
}

impl ServerHandle {
    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        // 唤醒阻塞在 accept 上的循环，让它读到 stop 后退出、释放端口。
        let _ = TcpStream::connect(self.addr);
    }
}

fn spawn_server(root: PathBuf, host: &str, port: u16) -> std::io::Result<ServerHandle> {
    let listener = TcpListener::bind((host, port))?;
    let addr = listener.local_addr()?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if flag.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut stream) = stream else { continue };
            serve_one(&mut stream, &root);
        }
    });
    Ok(ServerHandle { addr, stop })
}

fn serve_one(stream: &mut TcpStream, root: &Path) {
    // 恶意/空连接最多占用线程 5 秒；正常 GET 一次 read 就够。
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    // 读完整块请求头再响应：只读一次可能在 Windows 上留下未读字节，关闭 socket 会
    // 触发 RST，客户端 read_to_end 报 ConnectionReset。
    let mut buf = [0u8; 8192];
    let mut len = 0usize;
    loop {
        if len == buf.len() {
            break;
        }
        let read = stream.read(&mut buf[len..]).unwrap_or(0);
        if read == 0 {
            break;
        }
        len += read;
        if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let request = String::from_utf8_lossy(&buf[..len]);
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");
    if method != "GET" {
        write_response(stream, 405, "Method Not Allowed", b"", None);
        return;
    }
    // 只允许根目录内的相对路径：`..`、反斜杠、百分号编码一律按 404 拒绝。
    if path.contains("..") || path.contains('\\') || path.contains('%') || path.contains('\0') {
        write_response(stream, 404, "Not Found", b"", None);
        return;
    }
    let rel = path.trim_start_matches('/');
    match std::fs::read(root.join(rel)) {
        Ok(body) => write_response(stream, 200, "OK", &body, Some(content_type_of(rel))),
        Err(_) => write_response(stream, 404, "Not Found", b"", None),
    }
}

fn write_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &[u8],
    content_type: Option<&str>,
) {
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        content_type.unwrap_or("application/octet-stream"),
        body.len(),
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn content_type_of(path: &str) -> &'static str {
    if path.ends_with(".json") {
        "application/json"
    } else if path.ends_with(".zip") {
        "application/zip"
    } else if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "text/javascript; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

/// 全局唯一的服务实例（8078 只有一份）。
fn server_slot() -> &'static Mutex<Option<ServerHandle>> {
    static SLOT: OnceLock<Mutex<Option<ServerHandle>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn lock_slot() -> std::sync::MutexGuard<'static, Option<ServerHandle>> {
    // dev 工具不做毒锁恢复区分：拿到内部值继续即可。
    server_slot().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn port_reachable() -> bool {
    TcpStream::connect((LOCAL_FEED_HOST, LOCAL_FEED_PORT)).is_ok()
}

fn manifest_url() -> String {
    format!("http://{LOCAL_FEED_HOST}:{LOCAL_FEED_PORT}/manifest.json")
}

fn status_of(owned: bool) -> DevFeedServerStatus {
    DevFeedServerStatus {
        running: owned || port_reachable(),
        owned,
        manifest_url: manifest_url(),
    }
}

fn ensure_dev_build() -> Result<(), String> {
    if cfg!(debug_assertions) {
        Ok(())
    } else {
        Err("dev_feed_server is only available in dev builds".to_string())
    }
}

/// 查询本地 feed 服务状态：running = 本应用在服务，或 8078 被外部进程占用。
#[tauri::command]
pub fn dev_feed_server_status() -> Result<DevFeedServerStatus, String> {
    ensure_dev_build()?;
    let guard = lock_slot();
    Ok(status_of(guard.is_some()))
}

/// 启动本地 dogfood feed 服务（幂等：已在服务时直接返回当前状态）。
///
/// - 本应用已拉起 → 原样返回；
/// - 8078 已被外部进程占用 → 不报错，返回 `owned=false`（feed 已在被服务）；
/// - `.afm-local-feed` 缺失或缺 manifest.json → 带修复指引的报错。
#[tauri::command]
pub fn dev_feed_server_start() -> Result<DevFeedServerStatus, String> {
    ensure_dev_build()?;
    let mut guard = lock_slot();
    if guard.is_some() {
        return Ok(status_of(true));
    }
    if port_reachable() {
        return Ok(status_of(false));
    }
    let root = local_feed_root();
    if !root.join("manifest.json").is_file() {
        return Err(format!(
            "local feed dir not ready: {} is missing manifest.json — run `python scripts/build_pack_feed.py local-feed --no-serve` first",
            root.display()
        ));
    }
    match spawn_server(root, LOCAL_FEED_HOST, LOCAL_FEED_PORT) {
        Ok(handle) => {
            *guard = Some(handle);
            Ok(status_of(true))
        }
        Err(err) => Err(format!(
            "failed to start local feed server on {LOCAL_FEED_HOST}:{LOCAL_FEED_PORT}: {err}"
        )),
    }
}

/// 停止本应用拉起的本地 feed 服务；外部进程占用时拒绝（无权也无从停）。
#[tauri::command]
pub fn dev_feed_server_stop() -> Result<DevFeedServerStatus, String> {
    ensure_dev_build()?;
    let mut guard = lock_slot();
    match guard.take() {
        Some(handle) => {
            handle.stop();
            Ok(status_of(false))
        }
        None => Err(format!(
            "no local feed server owned by this app (port {LOCAL_FEED_PORT} is unused or held by an external process)"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// 最小 GET 客户端：返回 (状态码, body)。
    fn http_get(addr: SocketAddr, path: &str) -> (u16, Vec<u8>) {
        let mut stream = TcpStream::connect(addr).unwrap();
        write!(
            stream,
            "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).unwrap();
        let text = String::from_utf8_lossy(&buf);
        let code: u16 = text
            .lines()
            .next()
            .unwrap_or("")
            .split_whitespace()
            .nth(1)
            .unwrap_or("0")
            .parse()
            .unwrap_or(0);
        let body = match buf.windows(4).position(|w| w == b"\r\n\r\n") {
            Some(at) => buf[at + 4..].to_vec(),
            None => Vec::new(),
        };
        (code, body)
    }

    fn feed_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("packs")).unwrap();
        std::fs::write(dir.path().join("manifest.json"), b"{\"schema\":1}").unwrap();
        std::fs::write(dir.path().join("packs").join("a.zip"), b"zip-bytes").unwrap();
        dir
    }

    #[test]
    fn serves_manifest_and_packs() {
        let dir = feed_dir();
        let server = spawn_server(dir.path().to_path_buf(), "127.0.0.1", 0).unwrap();
        let (code, body) = http_get(server.addr, "/manifest.json");
        assert_eq!(code, 200);
        assert_eq!(body, b"{\"schema\":1}");
        let (code, body) = http_get(server.addr, "/packs/a.zip");
        assert_eq!(code, 200);
        assert_eq!(body, b"zip-bytes");
        let (code, _) = http_get(server.addr, "/missing.json");
        assert_eq!(code, 404);
    }

    #[test]
    fn serves_fresh_content_after_feed_rebuild() {
        let dir = feed_dir();
        let server = spawn_server(dir.path().to_path_buf(), "127.0.0.1", 0).unwrap();
        let (_, body) = http_get(server.addr, "/manifest.json");
        assert_eq!(body, b"{\"schema\":1}");
        std::fs::write(dir.path().join("manifest.json"), b"{\"schema\":2}").unwrap();
        let (_, body) = http_get(server.addr, "/manifest.json");
        assert_eq!(body, b"{\"schema\":2}", "feed rebuilds must be visible without restart");
    }

    #[test]
    fn rejects_path_traversal() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("feed");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(parent.path().join("secret.txt"), b"secret").unwrap();
        std::fs::write(root.join("manifest.json"), b"{}").unwrap();
        let server = spawn_server(root, "127.0.0.1", 0).unwrap();
        for path in ["/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/packs\\..\\..\\secret.txt"] {
            let (code, body) = http_get(server.addr, path);
            assert_eq!(code, 404, "traversal via {path} must be rejected");
            assert!(body.is_empty(), "no byte of out-of-root file may leak via {path}");
        }
    }

    #[test]
    fn rejects_non_get() {
        let dir = feed_dir();
        let server = spawn_server(dir.path().to_path_buf(), "127.0.0.1", 0).unwrap();
        let mut stream = TcpStream::connect(server.addr).unwrap();
        write!(
            stream,
            "POST /manifest.json HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n"
        )
        .unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).unwrap();
        assert!(buf.starts_with(b"HTTP/1.1 405"), "POST must be rejected");
    }

    #[test]
    fn stop_closes_listener() {
        let dir = feed_dir();
        let server = spawn_server(dir.path().to_path_buf(), "127.0.0.1", 0).unwrap();
        let addr = server.addr;
        server.stop();
        let deadline = Instant::now() + Duration::from_secs(5);
        while TcpStream::connect(addr).is_ok() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            TcpStream::connect(addr).is_err(),
            "listener must be released after stop"
        );
    }

    #[test]
    fn second_bind_on_same_port_fails() {
        let dir = feed_dir();
        let first = spawn_server(dir.path().to_path_buf(), "127.0.0.1", 0).unwrap();
        let second = spawn_server(dir.path().to_path_buf(), "127.0.0.1", first.addr.port());
        assert!(second.is_err(), "binding an in-use port must fail, not steal it");
    }
}
