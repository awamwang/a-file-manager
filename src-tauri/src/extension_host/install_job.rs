// SPDX-License-Identifier: GPL-3.0-or-later
//! 异步安装 job：enqueue 立即返回 + 后台执行 + 进度事件（全链路异步安装）。
//!
//! 旧的 `extension_host_install_pack_from_feed` 仍保留（webview 白名单外的宿主调用方、
//! 同步语义的调用点），本模块在它之上加一层 job 编排：
//! - `extension_host_install_pack_from_feed_async`：登记 job → 后台线程执行
//!   「下载 → 安装 → （启用时）ensure」→ 每次阶段变化 emit [`EXTENSION_INSTALL_EVENT`]；
//! - `extension_host_install_jobs`：查询当前 job 快照——事件是 fire-and-forget，
//!   页面刷新后靠它恢复「装到一半」的行状态。
//!
//! 语义与同步路径一致：ensure 失败不算安装失败（安装已完成，服务起不来另有提示）。

use crate::extension_host::types::{
    InstallJobSnapshot, InstallJobStatus, InstallPhase, PackInstallResult,
};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

/// 安装 job 进度事件名（前端 `src/state/packInstallJobs.ts` 同名常量成对）。
pub const EXTENSION_INSTALL_EVENT: &str = "extension-host:install-job";

fn registry() -> &'static Mutex<Vec<InstallJobSnapshot>> {
    static REGISTRY: OnceLock<Mutex<Vec<InstallJobSnapshot>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

/// 同 pack 是否已有运行中的 job（enqueue 去重：重复点击返回现有 job，不开第二个）。
fn running_job_for_pack(jobs: &[InstallJobSnapshot], pack_id: &str) -> Option<InstallJobSnapshot> {
    jobs.iter()
        .find(|job| job.pack_id == pack_id && job.status == InstallJobStatus::Running)
        .cloned()
}

/// 就地落一条快照：同 `job_id` 覆盖；同 pack 的旧终态 job 先清掉（注册表按 pack 有界，
/// 终态快照只保留最近一次，供查询/事件恢复用）。
fn upsert_job(jobs: &mut Vec<InstallJobSnapshot>, snapshot: InstallJobSnapshot) {
    jobs.retain(|job| {
        job.job_id != snapshot.job_id
            && !(job.pack_id == snapshot.pack_id && job.status != InstallJobStatus::Running)
    });
    jobs.push(snapshot);
}

/// 核心 job 执行（纯逻辑，安装/ensure/进度回调全部注入，单测离线可跑）。
///
/// 返回终态快照；`update` 在每次阶段/状态变化时被调用（生产实现 = 更新注册表 + emit）。
pub(crate) fn execute_install_job(
    initial: InstallJobSnapshot,
    install: impl FnOnce(&dyn Fn(InstallPhase)) -> Result<PackInstallResult, String>,
    ensure: impl FnOnce() -> Result<(), String>,
    update: impl FnMut(InstallJobSnapshot),
) -> InstallJobSnapshot {
    // RefCell：install 收到的是 `&dyn Fn`，而 update 是 FnMut——用 RefCell 把可变借用
    // 藏进不可变闭包（update 不重入，borrow 不会冲突）。
    let update = std::cell::RefCell::new(update);
    let running = |phase: InstallPhase| InstallJobSnapshot {
        job_id: initial.job_id.clone(),
        pack_id: initial.pack_id.clone(),
        phase,
        status: InstallJobStatus::Running,
        error: None,
        ensure_error: None,
        result: None,
    };
    let emit = |snapshot: InstallJobSnapshot| (update.borrow_mut())(snapshot);
    emit(running(InstallPhase::Downloading));
    let final_snapshot = match install(&|phase| emit(running(phase))) {
        Err(error) => InstallJobSnapshot {
            status: InstallJobStatus::Failed,
            error: Some(error),
            ..running(InstallPhase::Installing)
        },
        Ok(result) if !result.success => InstallJobSnapshot {
            status: InstallJobStatus::Failed,
            error: Some(
                result
                    .error
                    .clone()
                    .unwrap_or_else(|| "pack install failed".to_string()),
            ),
            result: Some(result),
            ..running(InstallPhase::Installing)
        },
        Ok(result) => {
            // 装完且启用 → 后台服务重启（ensure）；失败只记录，不改安装成败。
            let enabled = result
                .pack
                .as_ref()
                .map(|pack| pack.state == crate::extension_host::types::ExtensionRuntimeState::Enabled)
                .unwrap_or(false);
            let (phase, ensure_error) = if enabled {
                emit(running(InstallPhase::Ensuring));
                (InstallPhase::Ensuring, ensure().err())
            } else {
                (InstallPhase::Installing, None)
            };
            InstallJobSnapshot {
                status: InstallJobStatus::Done,
                ensure_error,
                result: Some(result),
                ..running(phase)
            }
        }
    };
    emit(final_snapshot.clone());
    final_snapshot
}

fn publish(app: &AppHandle, snapshot: InstallJobSnapshot) {
    if let Ok(mut jobs) = registry().lock() {
        upsert_job(&mut jobs, snapshot.clone());
    }
    let _ = app.emit(EXTENSION_INSTALL_EVENT, &snapshot);
}

/// 登记并启动一个安装 job；立即返回初始快照（后台线程继续执行）。
/// 同 pack 已在装 → 返回现有 job（幂等 enqueue，不开第二个）。
pub(crate) fn enqueue_install_job(
    app: &AppHandle,
    pack_id: &str,
) -> Result<InstallJobSnapshot, String> {
    if let Ok(jobs) = registry().lock() {
        if let Some(running) = running_job_for_pack(&jobs, pack_id) {
            return Ok(running);
        }
    }
    let job_id = format!(
        "{pack_id}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    let snapshot = InstallJobSnapshot {
        job_id,
        pack_id: pack_id.to_string(),
        phase: InstallPhase::Downloading,
        status: InstallJobStatus::Running,
        error: None,
        ensure_error: None,
        result: None,
    };
    publish(app, snapshot.clone());
    let app = app.clone();
    let pack_id = pack_id.to_string();
    tauri::async_runtime::spawn_blocking(move || run_job(&app, &pack_id));
    Ok(snapshot)
}

fn run_job(app: &AppHandle, pack_id: &str) {
    let dir = match app.path().app_config_dir() {
        Ok(dir) => dir,
        Err(err) => {
            let failed = InstallJobSnapshot {
                job_id: format!("{pack_id}-failed"),
                pack_id: pack_id.to_string(),
                phase: InstallPhase::Downloading,
                status: InstallJobStatus::Failed,
                error: Some(format!("app config dir: {err}")),
                ensure_error: None,
                result: None,
            };
            publish(app, failed);
            return;
        }
    };
    let initial = {
        // run_job 在 enqueue 之后执行：注册表里必有该 job 的 Running 快照，取回作 initial。
        let jobs = registry().lock();
        jobs.ok()
            .and_then(|jobs| running_job_for_pack(&jobs, pack_id))
            .unwrap_or_else(|| InstallJobSnapshot {
                job_id: format!("{pack_id}-unknown"),
                pack_id: pack_id.to_string(),
                phase: InstallPhase::Downloading,
                status: InstallJobStatus::Running,
                error: None,
                ensure_error: None,
                result: None,
            })
    };
    let app = app.clone();
    let _ = execute_install_job(
        initial,
        |progress: &dyn Fn(InstallPhase)| {
            super::commands::host().install_pack_from_feed_with_progress(pack_id, progress)
        },
        || {
            // 按需加载（ADR 0037）：安装/更新后不替惰性 pack 预热服务，等首次按需事件。
            if !super::pack_auto_start_allowed(pack_id) {
                return Ok(());
            }
            crate::managed_dependency::commands::ensure_record_full(&app, &dir, pack_id)
                .map(|_| ())
        },
        |snapshot| publish(&app, snapshot),
    );
}

/// 当前全部 job 快照（Running + 各 pack 最近一次终态），页面刷新后恢复状态用。
pub(crate) fn list_install_jobs() -> Vec<InstallJobSnapshot> {
    registry().lock().map(|jobs| jobs.clone()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extension_host::types::{ExtensionRuntimeState, InstalledPackRecord, PackInstallResult};

    fn snapshot(pack_id: &str) -> InstallJobSnapshot {
        InstallJobSnapshot {
            job_id: format!("{pack_id}-job"),
            pack_id: pack_id.to_string(),
            phase: InstallPhase::Downloading,
            status: InstallJobStatus::Running,
            error: None,
            ensure_error: None,
            result: None,
        }
    }

    fn result(success: bool, state: ExtensionRuntimeState) -> PackInstallResult {
        PackInstallResult {
            success,
            pack: Some(InstalledPackRecord {
                id: "pack-a".to_string(),
                name: "Pack A".to_string(),
                version: "0.1.0".to_string(),
                state,
                permissions: vec![],
                install_path: "/tmp/pack-a".to_string(),
                last_error: None,
                lazy_activation: false,
            }),
            error: if success { None } else { Some("boom".to_string()) },
            updated: false,
            previous_version: None,
        }
    }

    fn record_phases(
        events: &std::cell::RefCell<Vec<InstallPhase>>,
    ) -> impl Fn(InstallPhase) + use<'_> {
        |phase: InstallPhase| events.borrow_mut().push(phase)
    }

    #[test]
    fn upsert_replaces_same_job_and_bounds_terminal_jobs_per_pack() {
        let mut jobs = vec![snapshot("pack-a")];
        let mut done = snapshot("pack-a");
        done.status = InstallJobStatus::Done;
        upsert_job(&mut jobs, done.clone());
        assert_eq!(jobs.len(), 1, "same job_id overwrites in place");
        assert_eq!(jobs[0].status, InstallJobStatus::Done);

        // 同 pack 新 job 入队 → 旧终态清除。
        let mut next = snapshot("pack-a");
        next.job_id = "pack-a-job-2".to_string();
        upsert_job(&mut jobs, next.clone());
        assert_eq!(jobs.len(), 1, "old terminal job of same pack is dropped");
        assert_eq!(jobs[0].job_id, "pack-a-job-2");

        // 其他 pack 的终态 job 不受影响。
        let other = snapshot("pack-b");
        upsert_job(&mut jobs, other.clone());
        assert_eq!(jobs.len(), 2);
    }

    #[test]
    fn running_job_dedup_matches_only_running_same_pack() {
        let running = snapshot("pack-a");
        let mut done = snapshot("pack-b");
        done.status = InstallJobStatus::Done;
        assert_eq!(
            running_job_for_pack(&[running.clone(), done.clone()], "pack-a"),
            Some(running.clone()),
            "running same-pack job is returned"
        );
        assert_eq!(
            running_job_for_pack(&[running, done], "pack-b"),
            None,
            "terminal job is not treated as running"
        );
    }

    #[test]
    fn execute_job_success_enabled_runs_ensure_and_finishes_done() {
        let events = std::cell::RefCell::new(Vec::new());
        let ensured = std::cell::RefCell::new(false);
        let final_snapshot = execute_install_job(
            snapshot("pack-a"),
            |progress| {
                // 初始 Downloading 由 execute_install_job 自己发出；安装闭包只报后续阶段。
                progress(InstallPhase::Installing);
                Ok(result(true, ExtensionRuntimeState::Enabled))
            },
            || {
                *ensured.borrow_mut() = true;
                Ok(())
            },
            |snap| {
                if snap.status == InstallJobStatus::Running {
                    record_phases(&events)(snap.phase);
                }
            },
        );
        assert!(*ensured.borrow(), "enabled pack must be ensured after install");
        assert_eq!(final_snapshot.status, InstallJobStatus::Done);
        assert_eq!(final_snapshot.ensure_error, None);
        assert_eq!(final_snapshot.result.as_ref().unwrap().success, true);
        assert_eq!(
            events.borrow().as_slice(),
            &[InstallPhase::Downloading, InstallPhase::Installing, InstallPhase::Ensuring],
            "phases must flow downloading → installing → ensuring"
        );
    }

    #[test]
    fn execute_job_ensure_failure_is_not_install_failure() {
        let final_snapshot = execute_install_job(
            snapshot("pack-a"),
            |_| Ok(result(true, ExtensionRuntimeState::Enabled)),
            || Err("ensure blew up".to_string()),
            |_| {},
        );
        assert_eq!(final_snapshot.status, InstallJobStatus::Done, "install finished");
        assert_eq!(
            final_snapshot.ensure_error.as_deref(),
            Some("ensure blew up"),
            "ensure failure is reported separately"
        );
    }

    #[test]
    fn execute_job_disabled_pack_skips_ensure() {
        let ensured = std::cell::RefCell::new(false);
        let final_snapshot = execute_install_job(
            snapshot("pack-a"),
            |_| Ok(result(true, ExtensionRuntimeState::Disabled)),
            || {
                *ensured.borrow_mut() = true;
                Ok(())
            },
            |_| {},
        );
        assert!(!*ensured.borrow(), "disabled pack must not be ensured");
        assert_eq!(final_snapshot.status, InstallJobStatus::Done);
        assert_eq!(final_snapshot.phase, InstallPhase::Installing);
    }

    #[test]
    fn execute_job_install_error_fails_without_ensure() {
        let ensured = std::cell::RefCell::new(false);
        let final_snapshot = execute_install_job(
            snapshot("pack-a"),
            |_| Err("network down".to_string()),
            || {
                *ensured.borrow_mut() = true;
                Ok(())
            },
            |_| {},
        );
        assert_eq!(final_snapshot.status, InstallJobStatus::Failed);
        assert_eq!(final_snapshot.error.as_deref(), Some("network down"));
        assert!(!*ensured.borrow());
    }

    #[test]
    fn execute_job_unsuccessful_result_carries_result_error() {
        let final_snapshot = execute_install_job(
            snapshot("pack-a"),
            |_| Ok(result(false, ExtensionRuntimeState::Installed)),
            || Ok(()),
            |_| {},
        );
        assert_eq!(final_snapshot.status, InstallJobStatus::Failed);
        assert_eq!(final_snapshot.error.as_deref(), Some("boom"));
        assert!(final_snapshot.result.is_some(), "failed result still carries the record");
    }
}
