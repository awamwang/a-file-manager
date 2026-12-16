// SPDX-License-Identifier: GPL-3.0-or-later
//! 知识建库作业（ADR 0040）：批处理调用已安装 awam.knowledge 包内的 wizard + km_pipeline。
//! 不是 ManagedDependency；默认同步为增量，非交互场景对删除项使用 keep。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub const KNOWLEDGE_PACK_ID: &str = "awam.knowledge";

/// 前端提交的建库参数。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBuildJobRequest {
    pub source_path: String,
    pub work_copy_path: String,
    pub source_id: String,
    pub data_root: String,
    pub apply: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBuildJobResult {
    pub success: bool,
    pub apply: bool,
    pub exit_code: i32,
    /// 合并后的标准输出与标准错误，供扩展页展示。
    pub log: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedBuildJob {
    pub source_path: PathBuf,
    pub work_copy_path: PathBuf,
    pub source_id: String,
    pub data_root: PathBuf,
    pub apply: bool,
}

fn normalize_path_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

/// 两条路径是否指向同一目录（含规范化后比较；无法 canonicalize 时退回字符串键）。
fn paths_same(a: &Path, b: &Path) -> bool {
    if normalize_path_key(a) == normalize_path_key(b) {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

/// 校验用户选取的真源、工作副本与源 id。
pub fn validate_build_job_request(req: &KnowledgeBuildJobRequest) -> Result<ValidatedBuildJob, String> {
    let source_id = req.source_id.trim();
    if source_id.is_empty() {
        return Err("源 id 不能为空".to_string());
    }
    if source_id.contains('/') || source_id.contains('\\') || source_id.contains("..") {
        return Err("源 id 含有非法字符".to_string());
    }
    let source_path = PathBuf::from(req.source_path.trim());
    let work_copy_path = PathBuf::from(req.work_copy_path.trim());
    let data_root = PathBuf::from(req.data_root.trim());
    if req.source_path.trim().is_empty() {
        return Err("请选择真源目录".to_string());
    }
    if req.work_copy_path.trim().is_empty() {
        return Err("请选择工作副本目录".to_string());
    }
    if req.data_root.trim().is_empty() {
        return Err("数据根不能为空".to_string());
    }
    if !source_path.is_dir() {
        return Err(format!("真源不是有效目录: {}", source_path.display()));
    }
    if work_copy_path.exists() && !work_copy_path.is_dir() {
        return Err(format!(
            "工作副本路径已存在且不是目录: {}",
            work_copy_path.display()
        ));
    }
    if !data_root.is_dir() {
        return Err(format!("数据根不是有效目录: {}", data_root.display()));
    }
    if paths_same(&source_path, &data_root) {
        return Err("真源目录不能与数据根相同".to_string());
    }
    if paths_same(&source_path, &work_copy_path) {
        return Err("真源目录不能与工作副本目录相同".to_string());
    }
    Ok(ValidatedBuildJob {
        source_path,
        work_copy_path,
        source_id: source_id.to_string(),
        data_root,
        apply: req.apply,
    })
}

/// wizard 参数：把 GUI 选取写入每源配置（dry-run 时不落盘）。
pub fn wizard_argv(job: &ValidatedBuildJob) -> Vec<String> {
    let mut argv = vec![
        "--source".to_string(),
        job.source_path.to_string_lossy().into_owned(),
        "--data-root".to_string(),
        job.data_root.to_string_lossy().into_owned(),
        "--work-dir".to_string(),
        job.work_copy_path.to_string_lossy().into_owned(),
        "--id".to_string(),
        job.source_id.clone(),
        "--force".to_string(),
    ];
    if !job.apply {
        argv.push("--dry-run".to_string());
    }
    argv
}

/// pipeline 参数：默认增量同步；GUI 无 stdin 故删除项固定 keep。
pub fn pipeline_argv(job: &ValidatedBuildJob) -> Vec<String> {
    let mut argv = vec![
        "--id".to_string(),
        job.source_id.clone(),
        "--data-root".to_string(),
        job.data_root.to_string_lossy().into_owned(),
        "--deleted".to_string(),
        "keep".to_string(),
    ];
    if job.apply {
        argv.push("--apply".to_string());
    }
    argv
}

/// 解析 awam.knowledge 安装目录下的 Python 启动方式（与 sidecar 共享口径）。
pub fn resolve_python_launch(pack_install_dir: &Path) -> Result<(String, PathBuf, Vec<(String, String)>), String> {
    use crate::extension_host::deps;
    use crate::extension_host::types::{SharedRuntime, SidecarContribution, SidecarRuntime};
    use std::collections::BTreeMap;

    deps::ensure_pack_venv(pack_install_dir).map_err(|err| {
        format!(
            "知识库扩展依赖不可用（{}）: {err}",
            pack_install_dir.display()
        )
    })?;

    let mut env = BTreeMap::new();
    env.insert("PYTHONPATH".to_string(), "src".to_string());
    let contrib = SidecarContribution {
        id: "batch".to_string(),
        command: "src/awam_knowledge/__main__.py".to_string(),
        args: vec![],
        working_dir_rel: Some(".".to_string()),
        runtime: SidecarRuntime::Shared(SharedRuntime::Python),
        env,
        port_env: None,
    };
    let (exe, _argv) =
        crate::tool_runtime::resolve_spawn_command(pack_install_dir, &contrib);
    let cwd = pack_install_dir.to_path_buf();
    let env = crate::tool_runtime::spawn_env(pack_install_dir, &contrib);
    Ok((exe, cwd, env))
}

pub fn run_python_module(
    pack_install_dir: &Path,
    module: &str,
    module_argv: &[String],
) -> Result<(i32, String), String> {
    let (exe, cwd, env) = resolve_python_launch(pack_install_dir)?;
    run_python_module_with_launch(&exe, &cwd, &env, module, module_argv)
}

pub fn run_python_module_with_launch(
    exe: &str,
    cwd: &Path,
    env: &[(String, String)],
    module: &str,
    module_argv: &[String],
) -> Result<(i32, String), String> {
    let mut cmd = crate::win_process::command(exe);
    cmd.current_dir(cwd).envs(env.iter().cloned());
    cmd.arg("-m").arg(module);
    cmd.args(module_argv);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd
        .output()
        .map_err(|err| format!("启动建库进程失败 ({module}): {err}"))?;
    let mut log = String::new();
    if !output.stdout.is_empty() {
        log.push_str(&String::from_utf8_lossy(&output.stdout));
    }
    if !output.stderr.is_empty() {
        if !log.is_empty() {
            log.push('\n');
        }
        log.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    let code = output.status.code().unwrap_or(1);
    Ok((code, log))
}

/// 依次执行 wizard → km_pipeline；任一步失败即早停并汇总日志。
pub fn execute_build_job<F>(
    pack_install_dir: &Path,
    job: &ValidatedBuildJob,
    runner: F,
) -> KnowledgeBuildJobResult
where
    F: Fn(&Path, &str, &[String], &[(String, String)]) -> Result<(i32, String), String>,
{
    let env_stub: &[(String, String)] = &[];
    let mut combined = String::new();
    let mut exit_code = 0i32;

    let steps: [(&str, &str, Vec<String>); 2] = [
        ("wizard", "awam_knowledge.wizard", wizard_argv(job)),
        ("km_pipeline", "awam_knowledge.km_pipeline", pipeline_argv(job)),
    ];

    for (label, module, argv) in steps {
        if !combined.is_empty() {
            combined.push_str("\n\n");
        }
        combined.push_str(&format!("=== {label} ===\n"));
        match runner(pack_install_dir, module, &argv, env_stub) {
            Ok((code, log)) => {
                if !log.is_empty() {
                    combined.push_str(&log);
                }
                if code != 0 {
                    exit_code = code;
                    break;
                }
            }
            Err(err) => {
                combined.push_str(&err);
                exit_code = 1;
                break;
            }
        }
    }

    KnowledgeBuildJobResult {
        success: exit_code == 0,
        apply: job.apply,
        exit_code,
        log: combined,
    }
}

pub fn run_build_job_for_pack(
    pack_install_dir: &Path,
    req: &KnowledgeBuildJobRequest,
) -> Result<KnowledgeBuildJobResult, String> {
    let job = validate_build_job_request(req)?;
    Ok(execute_build_job(
        pack_install_dir,
        &job,
        |pack_dir, module, argv, _| run_python_module(pack_dir, module, argv),
    ))
}

// ---------------------------------------------------------------------------
// ADR 0043：源 id 由真源推导 + 新建/更新只读探测
// ---------------------------------------------------------------------------

/// 运行包内 Python 模块并把 stdout 解析为 JSON（探测只读用；不复用建库的合并日志，
/// 以免 stderr 噪声破坏 JSON）。
pub fn run_python_json(
    pack_install_dir: &Path,
    module: &str,
    module_argv: &[String],
) -> Result<serde_json::Value, String> {
    let (exe, cwd, env) = resolve_python_launch(pack_install_dir)?;
    let mut cmd = crate::win_process::command(&exe);
    cmd.current_dir(cwd).envs(env.iter().cloned());
    cmd.arg("-m").arg(module);
    cmd.args(module_argv);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd
        .output()
        .map_err(|err| format!("启动探测进程失败 ({module}): {err}"))?;
    if output.status.code().unwrap_or(1) != 0 {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("{module} 退出非零: {}", detail.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str::<serde_json::Value>(stdout.trim())
        .map_err(|err| format!("{module} JSON 解析失败: {err}"))
}

/// `slug` 中保留的字符（与 Python `[^A-Za-z0-9._\-]+` 互补）。
fn is_slug_keep(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-'
}

/// 复刻 `km_config._slug`：把连续非法字符压成单个 `-`，去首尾 `-`，空则 `source`。
fn slug(s: &str) -> String {
    let mut out = String::new();
    let mut prev_disallowed = false;
    for c in s.chars() {
        if is_slug_keep(c) {
            out.push(c);
            prev_disallowed = false;
        } else if !prev_disallowed {
            out.push('-');
            prev_disallowed = true;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "source".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 复刻 `km_config.suggest_subdir`：取末两级路径段拼接后 slug（假定传入为绝对路径，
/// 与 AFM 目录选取框一致；相对路径不前置 cwd）。
pub fn suggest_subdir(source: &str) -> String {
    let trimmed = source.trim_end_matches(['\\', '/']);
    let parts: Vec<&str> = trimmed.split(['\\', '/']).filter(|x| !x.is_empty()).collect();
    let tail: &[&str] = if parts.len() >= 2 {
        &parts[parts.len() - 2..]
    } else {
        &parts
    };
    slug(&tail.join("-"))
}

/// 复刻 `km_config.suggest_id`：建库源 id = 真源末两级 slug。AFM 始终以此显式传
/// `--id` 给 wizard，故 Python 侧的 `or suggest_id` 兜底不会与本机分叉（单一来源）。
pub fn suggest_source_id(source: &str) -> String {
    slug(&suggest_subdir(source))
}

/// 由数据根 + 源 id 推导工作副本（正斜杠，与前端 `defaultWorkCopyPath` 同构）。
pub fn derived_work_copy(data_root: &str, source_id: &str) -> String {
    let root = data_root.trim().trim_end_matches(['\\', '/']);
    let id = source_id.trim();
    if root.is_empty() || id.is_empty() {
        return String::new();
    }
    format!("{root}/{id}")
}

/// 源 id / 工作副本 / 新建·更新 / 错配探测结果（camelCase 给扩展页）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSourceProbe {
    pub source_id: String,
    pub work_copy_path: String,
    /// `new` | `update` | `unknown`（探测失败时不阻断建库）。
    pub status: String,
    /// 真源/目标目录疑似被**别的源 id** 脱敏过（advisory 警告，不硬拦 apply）。
    pub mismatch: bool,
    /// 命中的现有源 id（更新或错配时有值）。
    pub existing_id: Option<String>,
    /// 现有源记录的工作副本（回填用）。
    pub existing_work_dir: Option<String>,
}

/// 纯逻辑：根据 `km_config --list` 行判定状态/错配（可单测，无需 Python）。
fn classify_probe(
    source_id: &str,
    source_path: &str,
    rows: &[serde_json::Value],
) -> (String, bool, Option<String>, Option<String>) {
    let pick = |row: &serde_json::Value| {
        (
            row.get("id").and_then(|v| v.as_str()).map(str::to_string),
            row.get("work_dir").and_then(|v| v.as_str()).map(str::to_string),
        )
    };
    // 1) 该 id 已存在 → 更新（同 id，无错配）。
    if let Some(row) = rows
        .iter()
        .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(source_id))
    {
        let (eid, ewd) = pick(row);
        return ("update".to_string(), false, eid, ewd);
    }
    // 2) 同一真源路径已被别的 id 登记 → 新建此 id 但可能与旧映射错配。
    let want = normalize_path_key(Path::new(source_path));
    if !want.is_empty() {
        if let Some(row) = rows.iter().find(|r| {
            r.get("source")
                .and_then(|v| v.as_str())
                .map(|s| normalize_path_key(Path::new(s)) == want)
                .unwrap_or(false)
        }) {
            let (eid, ewd) = pick(row);
            let mismatch = eid.as_deref().map(|e| e != source_id).unwrap_or(false);
            return ("new".to_string(), mismatch, eid, ewd);
        }
    }
    // 3) 全新源。
    ("new".to_string(), false, None, None)
}

#[tauri::command]
pub async fn knowledge_source_probe(
    source_path: String,
    data_root: String,
) -> KnowledgeSourceProbe {
    let source_path_trimmed = source_path.trim().to_string();
    let source_id = suggest_source_id(&source_path_trimmed);
    let work_copy_path = derived_work_copy(&data_root, &source_id);

    if source_path_trimmed.is_empty() || source_id.is_empty() {
        return KnowledgeSourceProbe {
            source_id: String::new(),
            work_copy_path: String::new(),
            status: "unknown".to_string(),
            mismatch: false,
            existing_id: None,
            existing_work_dir: None,
        };
    }

    let fallback = KnowledgeSourceProbe {
        source_id: source_id.clone(),
        work_copy_path: work_copy_path.clone(),
        status: "unknown".to_string(),
        mismatch: false,
        existing_id: None,
        existing_work_dir: None,
    };

    let sid = source_id.clone();
    let path_for_match = source_path_trimmed.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let install = crate::extension_host::extension_host_pack_install_dir(KNOWLEDGE_PACK_ID)
            .map_err(|err| format!("未找到 awam.knowledge 安装目录: {err}"))?;
        let value = run_python_json(
            Path::new(&install),
            "awam_knowledge.km_config",
            &["--list".to_string()],
        )?;
        let rows: Vec<serde_json::Value> = value.as_array().cloned().unwrap_or_default();
        let (status, mismatch, existing_id, existing_work_dir) =
            classify_probe(&sid, &path_for_match, &rows);
        Ok::<KnowledgeSourceProbe, String>(KnowledgeSourceProbe {
            source_id: sid,
            work_copy_path,
            status,
            mismatch,
            existing_id,
            existing_work_dir,
        })
    })
    .await;

    match result {
        Ok(Ok(probe)) => probe,
        // 探测失败（venv 未就绪 / 解析异常）退化为「按派生值、状态未知」，不阻断建库。
        _ => fallback,
    }
}

#[tauri::command]
pub async fn knowledge_build_job_run(
    source_path: String,
    work_copy_path: String,
    source_id: String,
    data_root: String,
    apply: bool,
) -> Result<KnowledgeBuildJobResult, String> {
    let req = KnowledgeBuildJobRequest {
        source_path,
        work_copy_path,
        source_id,
        data_root,
        apply,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let install = crate::extension_host::extension_host_pack_install_dir(KNOWLEDGE_PACK_ID)?;
        run_build_job_for_pack(Path::new(&install), &req)
    })
    .await
    .map_err(|err| format!("knowledge_build_job_run worker failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn validate_rejects_empty_source_id() {
        let req = KnowledgeBuildJobRequest {
            source_path: r"C:\s".into(),
            work_copy_path: r"C:\w".into(),
            source_id: "  ".into(),
            data_root: r"C:\d".into(),
            apply: false,
        };
        assert!(validate_build_job_request(&req).is_err());
    }

    #[test]
    fn pipeline_argv_defaults_to_dry_run_incremental_keep() {
        let job = ValidatedBuildJob {
            source_path: PathBuf::from(r"C:\src"),
            work_copy_path: PathBuf::from(r"C:\data\id"),
            source_id: "demo".into(),
            data_root: PathBuf::from(r"C:\data"),
            apply: false,
        };
        let argv = pipeline_argv(&job);
        assert!(argv.contains(&"--id".to_string()));
        assert!(argv.contains(&"demo".to_string()));
        assert!(argv.contains(&"--deleted".to_string()));
        assert!(argv.contains(&"keep".to_string()));
        assert!(!argv.iter().any(|a| a == "--apply"));
    }

    #[test]
    fn pipeline_argv_apply_includes_flag() {
        let job = ValidatedBuildJob {
            source_path: PathBuf::from("/s"),
            work_copy_path: PathBuf::from("/d/id"),
            source_id: "x".into(),
            data_root: PathBuf::from("/d"),
            apply: true,
        };
        assert!(pipeline_argv(&job).contains(&"--apply".to_string()));
    }

    #[test]
    fn wizard_dry_run_includes_force_and_dry_run() {
        let job = ValidatedBuildJob {
            source_path: PathBuf::from("/s"),
            work_copy_path: PathBuf::from("/w"),
            source_id: "id1".into(),
            data_root: PathBuf::from("/d"),
            apply: false,
        };
        let argv = wizard_argv(&job);
        assert!(argv.contains(&"--dry-run".to_string()));
        assert!(argv.contains(&"--force".to_string()));
    }

    #[test]
    fn execute_stops_after_wizard_failure() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::create_dir_all(dir.path().join("src")).expect("src");
        let job = ValidatedBuildJob {
            source_path: dir.path().join("src"),
            work_copy_path: dir.path().join("work"),
            source_id: "t".into(),
            data_root: dir.path().to_path_buf(),
            apply: false,
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let calls2 = calls.clone();
        let result = execute_build_job(dir.path(), &job, move |_pack, module, _argv, _env| {
            calls2.fetch_add(1, Ordering::SeqCst);
            if module == "awam_knowledge.wizard" {
                return Ok((2, "wizard failed".to_string()));
            }
            Ok((0, "should not run".to_string()))
        });
        assert!(!result.success);
        assert_eq!(result.exit_code, 2);
        assert!(result.log.contains("wizard failed"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn validate_requires_existing_source_dir() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::create_dir_all(dir.path()).ok();
        let req = KnowledgeBuildJobRequest {
            source_path: dir.path().join("missing").to_string_lossy().into_owned(),
            work_copy_path: dir.path().join("work").to_string_lossy().into_owned(),
            source_id: "a".into(),
            data_root: dir.path().to_string_lossy().into_owned(),
            apply: false,
        };
        assert!(validate_build_job_request(&req).is_err());
    }

    #[test]
    fn validate_rejects_source_same_as_data_root() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().to_path_buf();
        fs::create_dir_all(&root).expect("root");
        let req = KnowledgeBuildJobRequest {
            source_path: root.to_string_lossy().into_owned(),
            work_copy_path: dir.path().join("work").to_string_lossy().into_owned(),
            source_id: "demo".into(),
            data_root: root.to_string_lossy().into_owned(),
            apply: false,
        };
        assert!(validate_build_job_request(&req).is_err());
    }

    #[test]
    fn suggest_source_id_matches_km_config() {
        // 复刻 km_config.suggest_id：末两级路径段拼接后 slug。
        assert_eq!(
            suggest_source_id(r"G:\Data\knowledge\logseq\main"),
            "logseq-main"
        );
        assert_eq!(suggest_source_id("G:/Knowledge/logseq"), "Knowledge-logseq");
        // 连续非法字符压成单个 -，去首尾 -（对齐 Python selftest 的 a-b-c-d）。
        assert_eq!(suggest_source_id(r"C:\x\a b\c d!"), "a-b-c-d");
        // 全非法 → 兜底 source。
        assert_eq!(suggest_source_id("!!!"), "source");
        // 单级路径。
        assert_eq!(suggest_source_id("main"), "main");
    }

    #[test]
    fn derived_work_copy_joins_and_trims() {
        assert_eq!(derived_work_copy("G:/Knowledge/data", "logseq-main"), "G:/Knowledge/data/logseq-main");
        assert_eq!(derived_work_copy("G:/Knowledge/data/", "logseq-main"), "G:/Knowledge/data/logseq-main");
        assert_eq!(derived_work_copy("", "logseq-main"), "");
        assert_eq!(derived_work_copy("G:/d", ""), "");
    }

    #[test]
    fn classify_probe_update_when_id_exists() {
        let rows = vec![serde_json::json!({
            "id": "logseq-main", "source": r"G:\Data\knowledge\logseq\main", "work_dir": null
        })];
        let (status, mismatch, existing_id, _) =
            classify_probe("logseq-main", r"G:\Data\knowledge\logseq\main", &rows);
        assert_eq!(status, "update");
        assert!(!mismatch);
        assert_eq!(existing_id.as_deref(), Some("logseq-main"));
    }

    #[test]
    fn classify_probe_mismatch_when_same_source_other_id() {
        let rows = vec![serde_json::json!({
            "id": "old-id", "source": "G:/Data/logseq/main", "work_dir": "G:/Knowledge/data/old-id"
        })];
        // 新 id（按真源推导）不存在，但该真源已被别的 id 登记 → 新建 + 错配警告。
        let (status, mismatch, existing_id, existing_wd) =
            classify_probe("new-id", r"G:\Data\logseq\main", &rows);
        assert_eq!(status, "new");
        assert!(mismatch);
        assert_eq!(existing_id.as_deref(), Some("old-id"));
        assert_eq!(existing_wd.as_deref(), Some("G:/Knowledge/data/old-id"));
    }

    #[test]
    fn classify_probe_new_when_nothing_matches() {
        let rows = vec![serde_json::json!({
            "id": "other", "source": "G:/elsewhere/notes", "work_dir": null
        })];
        let (status, mismatch, existing_id, _) =
            classify_probe("fresh-id", "G:/Data/logseq/main", &rows);
        assert_eq!(status, "new");
        assert!(!mismatch);
        assert_eq!(existing_id, None);
    }
}