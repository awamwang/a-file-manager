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
}