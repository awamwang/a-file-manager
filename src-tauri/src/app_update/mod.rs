// SPDX-License-Identifier: GPL-3.0-or-later
//! 应用自更新（ADR 0035）：取清单 → 实测择优 → 按源下载 → 验签与摘要 → 停 sidecar → 静默安装 → 拉起。
//!
//! 分层与 `managed_dependency` 一致：解析 / 版本比较 / 择优 / 多源回落 / 验签全是纯函数，
//! 网络与进程动作以闭包注入，单测不触网；真网络函数集中在「真网络」一节，只有 IPC 调用它们。
//!
//! **信任边界**：清单是唯一致命面（谁能改清单，谁就能把用户导向任意可执行文件）。
//! 所以清单必须过 minisign 验签，公钥编译进二进制（`packaging/update-minisign.pub`）；
//! 安装包只需清单内的 SHA-256 —— 清单被改则签名对不上，包被换则摘要对不上。
//!
//! **平台边界**：只有 Windows 做应用内安装（NSIS `currentUser`，免 UAC）。macOS 产物是
//! ad-hoc 签名，自动替换 `.app` 会撞 Gatekeeper，因此 macOS 只返回「有新版」并由 UI 引导
//! 到下载页 / `brew upgrade`，`app_update_install` 在其上直接报错而不是假装能装。

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// 清单 schema 版本。字段只增不改；不认识的字段一律忽略（将来加字段不炸旧客户端）。
pub const MANIFEST_SCHEMA: u32 = 1;
pub const PRODUCT_ID: &str = "a-file-manager";
pub const GITHUB_REPO: &str = "awamwang/a-file-manager";
pub const OSS_API_BASE: &str = "https://api.awam.wang";

/// 「免费的够快就用免费的」的判定阈值（ADR 0035 §3）。
/// GitHub 可达且往返在此之内 → 直接用它，连国内源都不问（省钱、少一次请求）。
pub const PREFER_BUDGET_MS: u64 = 1_200;
/// 单次清单请求的超时。够慢的源等于不可达，没必要让用户等。
pub const MANIFEST_TIMEOUT: Duration = Duration::from_millis(3_500);
/// 安装包下载超时。15MB 级产物在慢网下也要给足时间。
pub const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
/// 安装包大小上限（防误指向超大对象把内存吃干）。清单里也带 size，这里只是兜底。
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;
/// 清单验签公钥：唯一的信任锚，编译进二进制。
pub const UPDATE_PUBKEY: &str = include_str!("../../../packaging/update-minisign.pub");

/// 托盘「检查/更新」项的菜单 id。文案由 `system_tray` 持有，这里只约定事件名。
pub const UPDATE_TRAY_CHECK_EVENT: &str = "app-update:tray-check";

// ---------------------------------------------------------------- 平台 / flavor 身份

/// 托管目标键。必须与 `scripts/gen-update-manifest.mjs` 的 `expectedTargets` 对齐。
#[cfg(target_os = "windows")]
pub const TARGET_KEY: &str = "windows-x86_64";
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub const TARGET_KEY: &str = "darwin-aarch64";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
pub const TARGET_KEY: &str = "darwin-x86_64";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub const TARGET_KEY: &str = "unsupported";

/// 本构建属于哪条升级线。主线版占清单的 `platforms`，精简版在 `lite.platforms`。
/// **两条线互不升级**：精简版不会因为升级被换成主线版（那是换产品，不是升级，ADR 0024）。
pub fn flavor_key() -> &'static str {
    if cfg!(feature = "ai-addon") {
        "mainline"
    } else {
        "lite"
    }
}

/// 只有 Windows 能应用内安装（macOS 只提示）。
pub fn install_supported() -> bool {
    cfg!(target_os = "windows")
}

// ---------------------------------------------------------------- 清单模型

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct FlavorSection {
    #[serde(default)]
    pub platforms: BTreeMap<String, ManifestTarget>,
}

impl Default for FlavorSection {
    fn default() -> Self {
        Self { platforms: BTreeMap::new() }
    }
}

/// 一个平台目标的取法。`url`/`signature` 是 Tauri 官方字段，`sha256`/`size`/`sources[]` 是本项目扩展。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Default)]
pub struct ManifestTarget {
    /// 官方字段：首选取法。本项目把它取为 `sources[0].url`。
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
    /// 官方字段（minisign 签名体，base64 单行）。只有能自装的目标才带；缺 = 仅提示。
    #[serde(default)]
    pub signature: Option<String>,
    /// 本项目扩展：同一份包在多个 Release Host 上的取法，按序回落（ADR 0035 §3）。
    #[serde(default)]
    pub sources: Vec<ManifestSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ManifestSource {
    /// 宿主标识（`github` / `oss`）。择优与回落都以它为准，不看 URL 猜。
    pub host: String,
    pub url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
    /// OSS 侧的对象键，仅用于排障与日志，客户端不自己拼地址。
    #[serde(rename = "objectKey", default)]
    pub object_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct UpdateManifest {
    pub schema: u32,
    #[serde(default)]
    pub product: String,
    #[serde(default)]
    pub channel: String,
    pub version: String,
    #[serde(default)]
    pub pub_date: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub notes_url: String,
    /// 主线版（官方语义）。
    #[serde(default)]
    pub platforms: BTreeMap<String, ManifestTarget>,
    /// 精简版。
    #[serde(default)]
    pub lite: Option<FlavorSection>,
    /// 推荐升级（发布级标记）：true 时客户端检测到该版本立即在右下角弹框推荐升级。
    #[serde(default)]
    pub recommended: bool,
    /// 推荐升级弹框的自定义说明；留空时前端用默认提示词「推荐升级 xx 版本」。
    #[serde(default, rename = "recommendedNotes")]
    pub recommended_notes: String,
}

/// 解析并轻校验清单。这里只拒绝「无法安全使用」的输入，不做业务判断。
pub fn parse_manifest(json: &str) -> Result<UpdateManifest, String> {
    let manifest: UpdateManifest =
        serde_json::from_str(json).map_err(|e| format!("update manifest parse: {e}"))?;
    if manifest.schema != MANIFEST_SCHEMA {
        return Err(format!(
            "update manifest schema {} unsupported (expected {MANIFEST_SCHEMA})",
            manifest.schema
        ));
    }
    if manifest.version.trim().is_empty() {
        return Err("update manifest: empty version".to_string());
    }
    if !manifest.product.trim().is_empty() && manifest.product != PRODUCT_ID {
        return Err(format!(
            "update manifest is for product '{}' (expected '{PRODUCT_ID}')",
            manifest.product
        ));
    }
    Ok(manifest)
}

/// 取本 flavor + 本平台的目标条目。精简版**只**看 `lite.platforms`，绝不回落到主线版：
/// 回落到主线版等于把精简版用户悄悄换成主线版。
pub fn flavor_target<'a>(
    manifest: &'a UpdateManifest,
    flavor: &str,
    target: &str,
) -> Option<&'a ManifestTarget> {
    let platforms = if flavor == "lite" {
        manifest.lite.as_ref().map(|section| &section.platforms)?
    } else {
        &manifest.platforms
    };
    platforms.get(target)
}

/// 归一化取法列表：有 `sources[]` 就用它；旧的单地址清单（无 `sources`）退化成一条。
pub fn sources_for(target: &ManifestTarget) -> Vec<ManifestSource> {
    if !target.sources.is_empty() {
        return target.sources.clone();
    }
    if target.url.trim().is_empty() {
        return Vec::new();
    }
    vec![ManifestSource {
        host: "manifest".to_string(),
        url: target.url.clone(),
        sha256: target.sha256.clone(),
        size: target.size,
        object_key: None,
    }]
}

// ---------------------------------------------------------------- 版本比较

/// 宽松 semver 解析：允许 `v` 前缀与 `+build`，预发布后缀保留用于排序。
fn parse_version(raw: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let text = raw.trim().trim_start_matches('v');
    let (core, rest) = match text.split_once('+') {
        Some((core, _build)) => (core, ""),
        None => (text, ""),
    };
    let (core, pre) = match core.split_once('-') {
        Some((core, pre)) => (core, Some(pre.to_string())),
        None => (core, None),
    };
    let _ = rest;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre.filter(|p| !p.is_empty())))
}

/// 比较两个版本号。返回 `None` 表示有一侧无法解析——调用方必须当作「不可判断」而不是「相等」。
pub fn compare_versions(a: &str, b: &str) -> Option<Ordering> {
    let left = parse_version(a)?;
    let right = parse_version(b)?;
    let core = (left.0, left.1, left.2).cmp(&(right.0, right.1, right.2));
    if core != Ordering::Equal {
        return Some(core);
    }
    // 同核心版本：有预发布后缀的更低（1.0.0-beta < 1.0.0）。
    match (&left.3, &right.3) {
        (None, None) => Some(Ordering::Equal),
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(_), None) => Some(Ordering::Less),
        (Some(l), Some(r)) => Some(compare_prerelease(l, r)),
    }
}

/// 预发布标识按段比较：数字段按数值，其余按字典序；数字段低于字母段（semver §11）。
fn compare_prerelease(left: &str, right: &str) -> Ordering {
    let mut l = left.split('.');
    let mut r = right.split('.');
    loop {
        match (l.next(), r.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(a), Some(b)) => {
                let ord = match (a.parse::<u64>(), b.parse::<u64>()) {
                    (Ok(x), Ok(y)) => x.cmp(&y),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => a.cmp(b),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

// ---------------------------------------------------------------- 择优与回落

/// 一次清单探测的结果。`ok=false` 时 `rtt_ms` 无意义。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Probe {
    pub host: String,
    pub ok: bool,
    pub rtt_ms: u64,
}

/// 优选源：**免费的够快就用免费的**。
/// - GitHub 可达且往返 ≤ 预算 → GitHub（0 成本）。
/// - 否则取可达源里最快的（国内用户自然落到 OSS）。
/// - 都不可达 → `None`（调用方如实报错，不猜）。
pub fn choose_host(probes: &[Probe], budget_ms: u64) -> Option<String> {
    if let Some(github) = probes.iter().find(|p| p.ok && p.host == "github") {
        if github.rtt_ms <= budget_ms {
            return Some(github.host.clone());
        }
    }
    probes
        .iter()
        .filter(|p| p.ok)
        .min_by_key(|p| p.rtt_ms)
        .map(|p| p.host.clone())
}

/// 下载顺序：优选源在前，其余保持清单顺序。不做「下载中途 Range 切源」（ADR 0035 §3）。
pub fn download_plan(sources: &[ManifestSource], preferred: Option<&str>) -> Vec<ManifestSource> {
    let mut ordered: Vec<ManifestSource> = Vec::with_capacity(sources.len());
    if let Some(host) = preferred {
        if let Some(hit) = sources.iter().find(|s| s.host == host) {
            ordered.push(hit.clone());
        }
    }
    for source in sources {
        if ordered.iter().any(|s| s.host == source.host && s.url == source.url) {
            continue;
        }
        ordered.push(source.clone());
    }
    ordered
}

/// 按序尝试各源，第一个「取到且摘要对得上」的即成功；全失败则汇总每个源的原因。
/// 安全不变量逐源成立：主机不在 allow-list 的源**根本不 fetch**。
pub fn download_verified<F>(
    sources: &[ManifestSource],
    preferred: Option<&str>,
    expected_sha: &str,
    allow_hosts: &[String],
    mut fetch: F,
) -> Result<(Vec<u8>, String), String>
where
    F: FnMut(&str) -> Result<Vec<u8>, String>,
{
    let plan = download_plan(sources, preferred);
    if plan.is_empty() {
        return Err("no download sources in manifest".to_string());
    }
    let mut errors: Vec<String> = Vec::new();
    for source in &plan {
        match crate::managed_dependency::store::is_host_allowed(&source.url, allow_hosts) {
            Ok(true) => {}
            Ok(false) => {
                errors.push(format!("{}: host not allow-listed", source.host));
                continue;
            }
            Err(err) => {
                errors.push(format!("{}: {err}", source.host));
                continue;
            }
        }
        let sha = if source.sha256.trim().is_empty() { expected_sha } else { &source.sha256 };
        match fetch(&source.url) {
            Ok(bytes) if crate::managed_dependency::store::verify_sha256(&bytes, sha) => {
                return Ok((bytes, source.host.clone()));
            }
            Ok(_) => errors.push(format!("{}: checksum mismatch", source.host)),
            Err(err) => errors.push(format!("{}: {err}", source.host)),
        }
    }
    Err(format!("all sources failed: {}", errors.join("; ")))
}

// ---------------------------------------------------------------- 验签

/// 用编译进二进制的公钥校验清单签名。
/// `signature_text` 是 `<manifest>.minisig` 的**全文**（minisign 签名文件），
/// 不是清单里 `signature` 字段那种裸 base64 签名体。
pub fn verify_minisign(
    payload: &[u8],
    signature_text: &str,
    public_key_text: &str,
) -> Result<(), String> {
    let public_key = minisign_verify::PublicKey::from_base64(public_key_b64(public_key_text)?)
        .map_err(|err| format!("update pubkey invalid: {err}"))?;
    let signature = minisign_verify::Signature::decode(signature_text)
        .map_err(|err| format!("update signature malformed: {err}"))?;
    // `allow_legacy = false`：只接受预哈希（minisign 现代默认）签名，legacy 格式一律拒绝。
    // 我们的签名器就是 `minisign -S` 默认档，收紧到这一种能让「用错签名模式」当场失败，
    // 而不是留下一个只有某些构建才验不过的暗坑。
    public_key
        .verify(payload, &signature, false)
        .map_err(|err| format!("update signature rejected: {err}"))
}

/// 从 `packaging/update-minisign.pub` 的全文里取出 base64 那一行（跳过 `untrusted comment:`）。
fn public_key_b64(public_key_text: &str) -> Result<&str, String> {
    public_key_text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("untrusted comment:"))
        .ok_or_else(|| "update pubkey file has no key line".to_string())
}

// ---------------------------------------------------------------- 清单地址

/// 运行版本属于哪个通道：带预发布后缀的是 beta。
pub fn channel_for_version(version: &str) -> &'static str {
    if version.contains('-') {
        "beta"
    } else {
        "stable"
    }
}

/// 清单文件名。稳定版与预发布各写各的，稳定版客户端永远看不到 beta。
pub fn manifest_file_name(channel: &str) -> &'static str {
    if channel == "beta" {
        "latest-beta.json"
    } else {
        "latest.json"
    }
}

/// 候选清单源，按「先免费后国内」排列。
///
/// 稳定版两条：GitHub Release 的 `latest/download` 永久指向最新正式版；国内走函数计算代理
/// 私有桶对象。beta 只有国内一条 —— GitHub 没有「最新预发布」这种稳定地址，
/// 为了它去调 API 列 release 只会多一个会失效的依赖。
pub fn manifest_sources(channel: &str) -> Vec<(String, String)> {
    let file = manifest_file_name(channel);
    let mut out = Vec::new();
    if channel != "beta" {
        out.push((
            "github".to_string(),
            format!("https://github.com/{GITHUB_REPO}/releases/latest/download/{file}"),
        ));
    }
    out.push((
        "oss".to_string(),
        format!("{OSS_API_BASE}/updates/{PRODUCT_ID}/{file}"),
    ));
    out
}

/// 清单签名文件地址：与清单同目录、同名加 `.minisig`。
pub fn signature_url(manifest_url: &str) -> String {
    format!("{manifest_url}.minisig")
}

/// NSIS 静默安装参数。`/R` 是「装完把应用拉起来」——模板里这条只在 silent/passive 下生效
/// （`installer.nsi` 的 `.onInstSuccess`），漏了它用户的桌面就空了。
pub fn install_args() -> [&'static str; 2] {
    ["/S", "/R"]
}

/// 安装包落盘路径（临时目录，按版本分子目录，便于下次启动清理）。
pub fn installer_path(temp_root: &Path, version: &str, file_name: &str) -> PathBuf {
    temp_root.join("afm-update").join(version).join(file_name)
}

// ---------------------------------------------------------------- IPC 载荷

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current_version: String,
    pub flavor: String,
    pub target: String,
    pub channel: String,
    pub install_supported: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarInfo {
    pub id: String,
    pub pack_id: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// `available` | `upToDate`
    pub state: String,
    pub current_version: String,
    pub version: String,
    pub notes: String,
    pub notes_url: String,
    pub pub_date: String,
    /// 选中并从哪个宿主读的清单（`github` / `oss`）。
    pub source_host: String,
    pub manifest_url: String,
    /// 安装包可用的源，按下载顺序给出，供 UI 说明「国内/海外」。
    pub source_hosts: Vec<String>,
    /// 装之前会被关掉的进程（确认框逐条列它们）。
    pub running_sidecars: Vec<SidecarInfo>,
    /// 本平台能否应用内安装。macOS 为 false：只提示，不假装能装。
    pub install_supported: bool,
    /// 本次检测结果是否为「推荐升级」（发布流程设置，默认 false）。
    pub recommended: bool,
    /// 推荐升级弹框的自定义说明；可能为空，由前端补默认提示词。
    pub recommended_notes: String,
}

// ---------------------------------------------------------------- 真网络

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(timeout)).build().into()
}

fn http_get_text(url: &str, timeout: Duration) -> Result<(String, u64), String> {
    let started = Instant::now();
    let mut response =
        agent(timeout).get(url).call().map_err(|err| format!("GET {url}: {err}"))?;
    let text = response
        .body_mut()
        .read_to_string()
        .map_err(|err| format!("read {url}: {err}"))?;
    Ok((text, started.elapsed().as_millis() as u64))
}

fn http_get_bytes(url: &str, timeout: Duration) -> Result<Vec<u8>, String> {
    let mut response =
        agent(timeout).get(url).call().map_err(|err| format!("GET {url}: {err}"))?;
    response
        .body_mut()
        .with_config()
        .limit(MAX_INSTALLER_BYTES)
        .read_to_vec()
        .map_err(|err| format!("read {url}: {err}"))
}

/// 拉一个源上的清单 + 其签名，返回（正文字节、签名全文、RTT）。
fn fetch_manifest_pair(url: &str) -> Result<(String, String, u64), String> {
    // 先取清单再取签名：清单 404 时不必多打一次请求（国内端点未上传清单的常见态）。
    let (body, rtt) = http_get_text(url, MANIFEST_TIMEOUT)?;
    let (signature, _) = http_get_text(&signature_url(url), MANIFEST_TIMEOUT)?;
    Ok((body, signature, rtt))
}

/// 按「先免费后国内」逐个探测；免费源够快就立刻停手（不再打国内那次请求）。
fn probe_manifests(channel: &str) -> Vec<(Probe, Option<(String, String)>)> {
    let mut out = Vec::new();
    for (host, url) in manifest_sources(channel) {
        match fetch_manifest_pair(&url) {
            Ok((body, signature, rtt)) => {
                let fast = rtt <= PREFER_BUDGET_MS;
                out.push((Probe { host: host.clone(), ok: true, rtt_ms: rtt }, Some((body, signature))));
                if host == "github" && fast {
                    break;
                }
            }
            Err(_) => out.push((Probe { host, ok: false, rtt_ms: 0 }, None)),
        }
    }
    out
}

fn running_sidecars(app: &tauri::AppHandle) -> Vec<SidecarInfo> {
    use tauri::Manager;
    let Ok(dir) = app.path().app_config_dir() else {
        return Vec::new();
    };
    match crate::managed_dependency::registry::list_records(&dir) {
        Ok(records) => records
            .into_iter()
            .filter_map(|record| {
                record.spawned_pid.map(|pid| SidecarInfo {
                    id: record.id,
                    pack_id: record.pack_id,
                    pid,
                })
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// 所有源都失败时的报错。把「试过哪些源」说清楚：全是 404 说明还没发布清单，
/// 全是网络错误说明真的连不上——这两种情况用户的下一步动作完全不同。
fn unavailable_message(probes: &[Probe]) -> String {
    let hosts: Vec<&str> = probes.iter().map(|probe| probe.host.as_str()).collect();
    format!("所有更新源都不可达（已尝试 {}）", hosts.join(" / "))
}

fn manifest_allow_hosts() -> Vec<String> {
    // 清单与包只能从这些域名来，别处的一律不 fetch。
    // - github.com：海外主源（清单 + 包）
    // - api.awam.wang：国内源（清单 + 签名直链）
    // - dl.awam.wang：EdgeOne 全球加速镜像（回源 GitHub Release，包体与官方逐字节一致，
    //   仍受清单 sha256 约束）；不含中国大陆节点，仅作海外/备用下载，不参与清单择优。
    vec![
        "github.com".to_string(),
        "api.awam.wang".to_string(),
        "dl.awam.wang".to_string(),
    ]
}

fn installer_file_name(url: &str) -> String {
    crate::managed_dependency::store::file_name_from_url(url)
}

// ---------------------------------------------------------------- IPC

#[tauri::command]
pub fn app_update_status(app: tauri::AppHandle) -> UpdateStatus {
    let current_version = app.package_info().version.to_string();
    UpdateStatus {
        channel: channel_for_version(&current_version).to_string(),
        current_version,
        flavor: flavor_key().to_string(),
        target: TARGET_KEY.to_string(),
        install_supported: install_supported(),
    }
}

/// 查一次更新。失败返回 `Err`（UI 自行决定是否静默：自动检查静默，手动检查要报错）。
///
/// 顺带把结果写到托盘项上：发现新版时托盘那项变成「Update to vX.Y.Z」——
/// 这是 ADR 0035 §6 的「非模态提醒」，托盘常驻项只换标题、不重建图标（重建会让 shell 图标闪一下）。
#[tauri::command]
pub async fn app_update_check(app: tauri::AppHandle) -> Result<UpdateCheckResult, String> {
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || check_blocking(&app)
    })
    .await
    .map_err(|err| format!("app_update_check worker failed: {err}"))??;
    let available = (result.state == "available").then(|| result.version.clone());
    crate::system_tray::set_update_menu_state(&app, available.as_deref());
    Ok(result)
}

fn check_blocking(app: &tauri::AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    let channel = channel_for_version(&current_version);
    let probes = probe_manifests(channel);
    let probe_only: Vec<Probe> = probes.iter().map(|(probe, _)| probe.clone()).collect();
    let host = choose_host(&probe_only, PREFER_BUDGET_MS).ok_or_else(|| unavailable_message(&probe_only))?;
    let (body, signature) = probes
        .iter()
        .find(|(probe, _)| probe.host == host)
        .and_then(|(_, pair)| pair.clone())
        .ok_or_else(|| format!("选中源 {host} 没有清单内容"))?;

    verify_minisign(body.as_bytes(), &signature, UPDATE_PUBKEY)?;
    let manifest = parse_manifest(&body)?;
    let target = flavor_target(&manifest, flavor_key(), TARGET_KEY).ok_or_else(|| {
        format!("清单里没有 {} / {} 的条目", flavor_key(), TARGET_KEY)
    })?;

    let order = compare_versions(&manifest.version, &current_version)
        .ok_or_else(|| format!("版本号无法比较: {} vs {current_version}", manifest.version))?;
    let available = order == Ordering::Greater;
    let manifest_url = manifest_sources(channel)
        .into_iter()
        .find(|(source_host, _)| *source_host == host)
        .map(|(_, url)| url)
        .unwrap_or_default();
    // 先取出仍借用 target 的信息，再搬 manifest 的字段（否则 target 的借用会挡住 move）。
    let source_hosts: Vec<String> =
        sources_for(target).into_iter().map(|source| source.host).collect();

    Ok(UpdateCheckResult {
        state: if available { "available" } else { "upToDate" }.to_string(),
        current_version,
        version: manifest.version,
        notes: manifest.notes,
        notes_url: manifest.notes_url,
        pub_date: manifest.pub_date,
        source_host: host,
        manifest_url,
        source_hosts,
        running_sidecars: running_sidecars(app),
        install_supported: install_supported(),
        // 只有「确有新版」时才把推荐标记带出去，避免已最新版残留标记误弹框。
        recommended: available && manifest.recommended,
        recommended_notes: if available { manifest.recommended_notes } else { String::new() },
    })
}

/// 下载并安装指定版本，成功后**主动退出**让安装器接管。
///
/// 顺序不是可选的：先停 sidecar（否则它们落在 `{app_data}/feature-packs/`、应用退出也不 kill，
/// 升级后会继续跑旧后端且下次启动「健康就附着」不会重启）→ 再拉起安装器（NSIS `/S /R`）
/// → 立刻退出（释放单实例互斥量，让 `/R` 拉起的新进程被判为第一个实例）。
#[tauri::command]
pub async fn app_update_install(app: tauri::AppHandle, version: String) -> Result<(), String> {
    if !install_supported() {
        return Err("当前平台不支持应用内安装，请从下载页更新".to_string());
    }
    let app_for_work = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || install_blocking(&app_for_work, &version))
        .await
        .map_err(|err| format!("app_update_install worker failed: {err}"))?;
    outcome?;
    // 让 invoke 的响应先回到前端，再退出；否则前端只会看到一个断掉的 promise。
    std::thread::sleep(Duration::from_millis(250));
    app.exit(0);
    Ok(())
}

fn install_blocking(app: &tauri::AppHandle, version: &str) -> Result<(), String> {
    let current_version = app.package_info().version.to_string();
    let channel = channel_for_version(&current_version);
    let probes = probe_manifests(channel);
    let probe_only: Vec<Probe> = probes.iter().map(|(probe, _)| probe.clone()).collect();
    let host = choose_host(&probe_only, PREFER_BUDGET_MS).ok_or_else(|| unavailable_message(&probe_only))?;
    let (body, signature) = probes
        .iter()
        .find(|(probe, _)| probe.host == host)
        .and_then(|(_, pair)| pair.clone())
        .ok_or_else(|| format!("选中源 {host} 没有清单内容"))?;

    verify_minisign(body.as_bytes(), &signature, UPDATE_PUBKEY)?;
    let manifest = parse_manifest(&body)?;
    if manifest.version != version {
        return Err(format!("清单版本 {} 与请求安装的 {version} 不一致", manifest.version));
    }
    let target = flavor_target(&manifest, flavor_key(), TARGET_KEY)
        .ok_or_else(|| format!("清单里没有 {} / {} 的条目", flavor_key(), TARGET_KEY))?
        .clone();
    if target.signature.is_none() {
        return Err("该平台的清单条目没有签名，拒绝安装".to_string());
    }

    let sources = sources_for(&target);
    let (bytes, used_host) =
        download_verified(&sources, Some(&host), &target.sha256, &manifest_allow_hosts(), |url| {
            http_get_bytes(url, DOWNLOAD_TIMEOUT)
        })?;

    let first_source_url = sources.first().map(|s| s.url.clone()).unwrap_or_default();
    let file_name = installer_file_name(if first_source_url.is_empty() { &target.url } else { &first_source_url });
    // 上一轮的安装包可能还躺在临时目录（安装器在用时删不掉，忽略失败）
    cleanup_previous_downloads();
    let path = installer_path(&std::env::temp_dir(), version, &file_name);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| format!("create {:?}: {err}", parent))?;
    }
    std::fs::write(&path, &bytes).map_err(|err| format!("write {:?}: {err}", path))?;

    let stopped = stop_running_sidecars(app);
    spawn_installer(&path)?;
    eprintln!(
        "[app_update] 安装器已拉起（清单源 {host}，包源 {used_host}），已停止 sidecar {stopped:?}"
    );
    Ok(())
}

/// 停掉 AFM 自己拉起的托管 sidecar。只碰有 `spawned_pid` 的记录：
/// 附着的外部实例不是 AFM 的进程，无权也不该动（与 `stop_self_spawned` 同一口径）。
fn stop_running_sidecars(app: &tauri::AppHandle) -> Vec<String> {
    use tauri::Manager;
    let Ok(dir) = app.path().app_config_dir() else {
        return Vec::new();
    };
    let Ok(records) = crate::managed_dependency::registry::list_records(&dir) else {
        return Vec::new();
    };
    let mut stopped = Vec::new();
    for mut record in records {
        let Some(pid) = record.spawned_pid else {
            continue;
        };
        if crate::managed_dependency::orchestrator::stop_self_spawned(Some(pid), |pid| {
            crate::win_process::kill_process_tree(pid)
        })
        .is_ok()
        {
            record.spawned_pid = None;
            let _ = crate::managed_dependency::registry::save_record(&dir, &record);
            stopped.push(record.id);
        }
    }
    stopped
}

#[cfg(windows)]
fn spawn_installer(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    /// 让安装器脱离父进程的作业对象，AFM 退出后它继续跑。
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    std::process::Command::new(path)
        .args(install_args())
        .creation_flags(DETACHED_PROCESS)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("spawn installer {path:?}: {err}"))
}

#[cfg(not(windows))]
fn spawn_installer(path: &Path) -> Result<(), String> {
    Err(format!("当前平台不支持应用内安装（{path:?}）"))
}

/// 清理上一轮升级留下的安装包（安装器可能仍在用，失败一律忽略）。
pub fn cleanup_previous_downloads() {
    let dir = std::env::temp_dir().join("afm-update");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真实 minisign 签名（key id 71809920D2DED0EC，2026-11-30 生成）。
    /// 用真签名而不是自造假数据：验签逻辑的唯一价值就是「真签名过得去、改一字节过不去」。
    const FIXTURE_MANIFEST: &str =
        "{\"schema\":1,\"product\":\"a-file-manager\",\"channel\":\"stable\",\"version\":\"9.9.9\"}\n";
    const FIXTURE_SIGNATURE: &str = "untrusted comment: signature from minisign secret key\n\
RUTs0N7SIJmAcTW+mX97eh6q6lQ32vUjjrOKRwLIUdkdyy21+olExYWw4TVgnnYZAG0UTROz31PDR3p6ozDIGQaOfa5Phhszqwk=\n\
trusted comment: afm fixture\n\
qW4P3Wa5TqyXBBY+XKLUCTXy4deU3A+VQ+6usjGfIH7WPf2aP5h7GfZOQPGSnIXWJVfw9s7IawB9WH6RdURtCQ==\n";

    fn manifest_json() -> &'static str {
        r#"{
          "schema": 1,
          "product": "a-file-manager",
          "channel": "stable",
          "version": "0.5.0",
          "pub_date": "2026-12-01T00:00:00Z",
          "notes": "fix things",
          "notes_url": "https://example.invalid/tag/v0.5.0",
          "platforms": {
            "windows-x86_64": {
              "url": "https://github.com/x/y/releases/download/v0.5.0/main.exe",
              "sha256": "aa",
              "size": 10,
              "signature": "sig",
              "sources": [
                {"host": "github", "url": "https://github.com/x/y/releases/download/v0.5.0/main.exe", "sha256": "aa", "size": 10},
                {"host": "oss", "url": "https://api.awam.wang/updates/a-file-manager/url?key=k", "sha256": "aa", "size": 10, "objectKey": "releases/a-file-manager/0.5.0/main.exe"}
              ]
            }
          },
          "lite": {
            "platforms": {
              "windows-x86_64": {
                "url": "https://github.com/x/y/releases/download/v0.5.0/lite.exe",
                "sha256": "bb",
                "signature": "sig2",
                "sources": [{"host": "github", "url": "https://github.com/x/y/releases/download/v0.5.0/lite.exe", "sha256": "bb"}]
              }
            }
          }
        }"#
    }

    #[test]
    fn parses_manifest_and_picks_flavor_target() {
        let manifest = parse_manifest(manifest_json()).unwrap();
        assert_eq!(manifest.version, "0.5.0");
        let mainline = flavor_target(&manifest, "mainline", "windows-x86_64").unwrap();
        assert_eq!(mainline.sha256, "aa");
        let lite = flavor_target(&manifest, "lite", "windows-x86_64").unwrap();
        assert_eq!(lite.sha256, "bb");
        // 精简版缺失时绝不回落到主线版（那是换产品，不是升级）
        assert!(flavor_target(&manifest, "lite", "darwin-aarch64").is_none());
    }

    #[test]
    fn rejects_foreign_product_and_bad_schema() {
        let foreign = manifest_json().replace("a-file-manager", "ths-linker");
        assert!(parse_manifest(&foreign).is_err());
        let future = manifest_json().replace("\"schema\": 1", "\"schema\": 99");
        assert!(parse_manifest(&future).is_err());
    }

    #[test]
    fn unknown_fields_are_tolerated() {
        let with_extra = manifest_json().replace("\"channel\": \"stable\",", "\"channel\": \"stable\", \"futureField\": {\"a\": 1},");
        assert!(parse_manifest(&with_extra).is_ok());
    }

    #[test]
    fn recommended_upgrade_fields_default_off_and_parse_camel_case() {
        let plain = parse_manifest(manifest_json()).unwrap();
        assert!(!plain.recommended, "默认不弹框推荐升级");
        assert!(plain.recommended_notes.is_empty(), "默认无自定义说明");

        let with_recommend = manifest_json().replace(
            "\"version\": \"0.5.0\",",
            "\"version\": \"0.5.0\", \"recommended\": true, \"recommendedNotes\": \"重要修复，请尽快升级\",",
        );
        let manifest = parse_manifest(&with_recommend).unwrap();
        assert!(manifest.recommended);
        assert_eq!(manifest.recommended_notes, "重要修复，请尽快升级");
    }

    #[test]
    fn manifests_without_sources_degrade_to_single_url() {
        let target = ManifestTarget {
            url: "https://github.com/x/y/releases/download/v0.5.0/main.exe".to_string(),
            sha256: "aa".to_string(),
            size: 7,
            signature: None,
            sources: Vec::new(),
        };
        let sources = sources_for(&target);
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].host, "manifest");
        assert_eq!(sources[0].sha256, "aa");
    }

    #[test]
    fn compares_semver_including_prerelease() {
        assert_eq!(compare_versions("0.5.0", "0.4.0"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.10.0", "0.9.9"), Some(Ordering::Greater));
        assert_eq!(compare_versions("v0.4.0", "0.4.0"), Some(Ordering::Equal));
        assert_eq!(compare_versions("0.4.0-beta.2", "0.4.0"), Some(Ordering::Less));
        assert_eq!(compare_versions("0.4.0-beta.2", "0.4.0-beta.10"), Some(Ordering::Less));
        assert_eq!(compare_versions("0.4.0-beta.1", "0.4.0-alpha.9"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.4.0+build5", "0.4.0"), Some(Ordering::Equal));
        assert_eq!(compare_versions("nonsense", "0.4.0"), None);
    }

    #[test]
    fn prefers_free_source_when_fast_enough() {
        let probes = vec![
            Probe { host: "github".into(), ok: true, rtt_ms: 400 },
            Probe { host: "oss".into(), ok: true, rtt_ms: 200 },
        ];
        assert_eq!(choose_host(&probes, PREFER_BUDGET_MS), Some("github".to_string()));
    }

    #[test]
    fn falls_back_to_fastest_reachable_when_github_is_slow_or_dead() {
        let slow = vec![
            Probe { host: "github".into(), ok: true, rtt_ms: 3_000 },
            Probe { host: "oss".into(), ok: true, rtt_ms: 220 },
        ];
        assert_eq!(choose_host(&slow, PREFER_BUDGET_MS), Some("oss".to_string()));

        let dead = vec![
            Probe { host: "github".into(), ok: false, rtt_ms: 0 },
            Probe { host: "oss".into(), ok: true, rtt_ms: 900 },
        ];
        assert_eq!(choose_host(&dead, PREFER_BUDGET_MS), Some("oss".to_string()));
    }

    #[test]
    fn chooses_nothing_when_every_source_is_down() {
        let probes = vec![
            Probe { host: "github".into(), ok: false, rtt_ms: 0 },
            Probe { host: "oss".into(), ok: false, rtt_ms: 0 },
        ];
        assert_eq!(choose_host(&probes, PREFER_BUDGET_MS), None);
    }

    #[test]
    fn download_plan_puts_preferred_first_then_keeps_manifest_order() {
        let sources = sources_for(
            parse_manifest(manifest_json()).unwrap().platforms.get("windows-x86_64").unwrap(),
        );
        let plan = download_plan(&sources, Some("oss"));
        assert_eq!(plan[0].host, "oss");
        assert_eq!(plan[1].host, "github");
        // 未知优选源不影响顺序
        let plan = download_plan(&sources, Some("nowhere"));
        assert_eq!(plan[0].host, "github");
        assert_eq!(plan.len(), 2);
    }

    #[test]
    fn download_walks_sources_in_order_and_reports_each_failure() {
        // 摘要必须是真实 SHA-256：这条测的是「按序回落」，不是摘要格式校验。
        let payload = b"aa".to_vec();
        let sha = {
            use sha2::{Digest, Sha256};
            hex::encode(Sha256::digest(&payload))
        };
        let sources = vec![
            ManifestSource { host: "oss".into(), url: "https://api.awam.wang/a".into(), sha256: sha.clone(), size: 2, object_key: None },
            ManifestSource { host: "github".into(), url: "https://github.com/a".into(), sha256: sha.clone(), size: 2, object_key: None },
        ];
        let allow = manifest_allow_hosts();
        let mut tried = Vec::new();
        let (bytes, host) = download_verified(&sources, Some("github"), &sha, &allow, |url| {
            tried.push(url.to_string());
            if url.contains("github") { Err("boom".to_string()) } else { Ok(payload.clone()) }
        })
        .unwrap();
        assert_eq!(host, "oss");
        assert_eq!(bytes, payload);
        assert_eq!(tried.len(), 2, "github 先试、失败后回落 oss");
    }

    #[test]
    fn edgeone_download_host_is_allowed_but_lookalikes_are_not() {
        use crate::managed_dependency::store::is_host_allowed;
        let allow = manifest_allow_hosts();
        assert!(is_host_allowed("https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.5.0/a.exe", &allow).unwrap());
        assert!(is_host_allowed("https://github.com/awamwang/a-file-manager/a.exe", &allow).unwrap());
        assert!(is_host_allowed("https://api.awam.wang/updates/a-file-manager/a.exe", &allow).unwrap());
        // 后缀伪装必须挡住：白名单是清单被篡改后的第二道防线。
        assert!(!is_host_allowed("https://dl.awam.wang.evil.com/a.exe", &allow).unwrap());
        assert!(!is_host_allowed("https://evil.com/?next=dl.awam.wang", &allow).unwrap());
    }

    #[test]
    fn download_never_fetches_a_host_outside_the_allow_list() {
        let sources = vec![ManifestSource {
            host: "evil".into(),
            url: "https://evil.example/payload.exe".into(),
            sha256: "aa".into(),
            size: 2,
            object_key: None,
        }];
        let mut called = false;
        let err = download_verified(&sources, None, "aa", &manifest_allow_hosts(), |_| {
            called = true;
            Ok(b"aa".to_vec())
        })
        .unwrap_err();
        assert!(!called, "allow-list 外的源不得发起请求");
        assert!(err.contains("not allow-listed"), "{err}");
    }

    #[test]
    fn download_rejects_checksum_mismatch() {
        let sources = vec![ManifestSource {
            host: "github".into(),
            url: "https://github.com/a".into(),
            sha256: "aa".into(),
            size: 2,
            object_key: None,
        }];
        let err = download_verified(&sources, None, "aa", &manifest_allow_hosts(), |_| Ok(b"zz".to_vec()))
            .unwrap_err();
        assert!(err.contains("checksum mismatch"), "{err}");
    }

    #[test]
    fn verifies_real_minisign_signature_and_rejects_tampering() {
        verify_minisign(FIXTURE_MANIFEST.as_bytes(), FIXTURE_SIGNATURE, UPDATE_PUBKEY)
            .expect("真实签名应通过校验");

        let tampered = FIXTURE_MANIFEST.replace("9.9.9", "9.9.8");
        assert!(verify_minisign(tampered.as_bytes(), FIXTURE_SIGNATURE, UPDATE_PUBKEY).is_err());
    }

    #[test]
    fn rejects_signature_from_another_key() {
        // 同一份内容、换一把公钥（模拟"清单被换成攻击者自签的那份"）
        let other_key = "untrusted comment: other\n\
RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n";
        assert!(verify_minisign(FIXTURE_MANIFEST.as_bytes(), FIXTURE_SIGNATURE, other_key).is_err());
    }

    #[test]
    fn channel_and_manifest_naming_follow_the_running_version() {
        assert_eq!(channel_for_version("0.4.0"), "stable");
        assert_eq!(channel_for_version("0.5.0-beta.1"), "beta");
        assert_eq!(manifest_file_name("stable"), "latest.json");
        assert_eq!(manifest_file_name("beta"), "latest-beta.json");

        let stable = manifest_sources("stable");
        assert_eq!(stable[0].0, "github");
        assert!(stable[0].1.ends_with("/releases/latest/download/latest.json"));
        assert_eq!(stable[1].1, "https://api.awam.wang/updates/a-file-manager/latest.json");

        // beta 没有稳定的 GitHub「最新预发布」地址，只给国内一条
        let beta = manifest_sources("beta");
        assert_eq!(beta.len(), 1);
        assert_eq!(beta[0].0, "oss");
        assert!(beta[0].1.ends_with("/latest-beta.json"));
    }

    #[test]
    fn installer_argv_is_silent_and_relaunches() {
        assert_eq!(install_args(), ["/S", "/R"]);
    }

    #[test]
    fn installer_path_is_versioned_under_temp() {
        let path = installer_path(Path::new("/tmp"), "0.5.0", "setup.exe");
        assert!(path.ends_with("afm-update/0.5.0/setup.exe") || path.ends_with("afm-update\\0.5.0\\setup.exe"));
    }

    /// 真网：确认两个清单地址的真实可达性。`#[ignore]` 是因为 CI 与离线开发都不该依赖它。
    /// 运行：`cargo test --lib app_update -- --ignored`
    #[test]
    #[ignore]
    fn real_manifest_endpoints_are_reachable() {
        for (host, url) in manifest_sources("stable") {
            match http_get_text(&url, MANIFEST_TIMEOUT) {
                Ok((body, rtt)) => println!("{host}: {}B {rtt}ms", body.len()),
                Err(err) => println!("{host}: unreachable ({err})"),
            }
        }
    }
}
