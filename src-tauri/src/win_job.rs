// SPDX-License-Identifier: GPL-3.0-or-later
//! 把 AFM 托管拉起的常驻 sidecar 纳入一个 `KILL_ON_JOB_CLOSE` 的 Windows Job Object。
//!
//! 背景（DEV 模式孤儿问题）：AFM 以脱离方式 spawn 网关 / 知识库 / Ditto / 工具运行时
//! 等常驻服务，AFM 退出后它们仍存活；下次启动端口被孤儿占用，`attach_or_spawn` 选择
//! 附着而非接管 → 记录里 `spawnedPid=null`；而 `managed_dependency_stop` 按 Q8 拒绝杀
//! 非自启进程 → 重启-on-save 永远失效，改配置（如 Prowlarr 密钥）不生效。
//!
//! 解法：spawn 后立即把子进程分配到本进程唯一的 job，并设 `KILL_ON_JOB_CLOSE`。
//! job 句柄全程不关闭，随 AFM 进程退出被 OS 关闭 → 连带杀掉所有已分配子进程，杜绝孤儿。
//! 非 Windows 平台为 no-op。

use std::sync::OnceLock;

#[cfg(windows)]
static SIDE_CAR_JOB: OnceLock<isize> = OnceLock::new();

/// 把刚 spawn 的 sidecar 分配到 kill-on-close job。失败仅记日志，绝不阻断 spawn。
#[cfg(windows)]
pub fn assign_child_to_kill_on_close_job(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    let Some(job) = sidecar_job_handle() else {
        return;
    };
    unsafe {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::AssignProcessToJobObject;
        let job_handle = HANDLE(job as *mut core::ffi::c_void);
        let proc_handle = HANDLE(child.as_raw_handle());
        if AssignProcessToJobObject(job_handle, proc_handle).is_err() {
            eprintln!(
                "win_job: AssignProcessToJobObject failed for pid {}",
                child.id()
            );
        }
    }
}

/// 进程级唯一 job 句柄（以 isize 存，规避 HANDLE 非 Send/Sync）；首次调用创建。
/// 创建失败缓存为 0（后续直接降级，不再重试）。
#[cfg(windows)]
fn sidecar_job_handle() -> Option<isize> {
    let handle = SIDE_CAR_JOB.get_or_init(|| create_kill_on_close_job().unwrap_or(0));
    (*handle != 0).then_some(*handle)
}

#[cfg(windows)]
fn create_kill_on_close_job() -> Result<isize, ()> {
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).map_err(|_| ())?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if set.is_err() {
            let _ = CloseHandle(job);
            return Err(());
        }
        // 句柄刻意保持打开（存进 static），随 AFM 进程退出被 OS 关闭以触发 KILL_ON_JOB_CLOSE。
        Ok(job.0 as isize)
    }
}

/// 非 Windows：sidecar 由父进程直接管理，无需 job。
#[cfg(not(windows))]
pub fn assign_child_to_kill_on_close_job(_child: &std::process::Child) {}
