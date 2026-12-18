// SPDX-License-Identifier: GPL-3.0-or-later
//! Cross-platform lifetime supervision for AFM-launched sidecar processes.
//!
//! A managed sidecar (gateway / knowledge / Ditto / tool-runtime) is spawned in
//! "detached" fashion: AFM does not wait on it. Without supervision, exiting AFM
//! leaves the child alive holding its loopback port; the next launch then
//! *attaches* to the orphan (`spawnedPid = null`) and restart-on-save never takes
//! effect. Windows solves this with a `KILL_ON_JOB_CLOSE` job object
//! (`win_job.rs`); the OS closes the job handle when AFM dies and kills every
//! assigned process.
//!
//! Unix has no job object, so this module mirrors the guarantee with process
//! groups:
//!   1. [`configure_command`] spawns each sidecar as the leader of its own
//!      process group (`process_group(0)` → pgid == child pid);
//!   2. [`adopt_child`] records that pgid in a process-wide registry;
//!   3. [`terminate_all`] — called from the app exit hook — signals every
//!      registered group (SIGTERM, then SIGKILL), taking the whole tree
//!      (sidecar + any python children) with it.
//!
//! Why a group and not `Child::kill`: `Child` only knows the direct child. A
//! killed parent reparents its children to init, where they keep the port
//! occupied; a negative-pid group signal reaches all of them regardless.
//!
//! Limitation (honest): unlike a Windows job, a Unix process group is not
//! auto-killed if AFM is SIGKILLed or crashes — no userspace hook runs in that
//! case. Normal quits (Dock quit / tray quit / `app.exit`) all pass through the
//! `RunEvent::Exit{Requested}` hook and are covered.

use std::process::{Child, Command};
#[cfg(unix)]
use std::sync::{Mutex, OnceLock};

/// Grace between SIGTERM and SIGKILL so a cooperative sidecar can exit cleanly.
#[cfg(unix)]
const TERM_GRACE: std::time::Duration = std::time::Duration::from_millis(150);

#[cfg(unix)]
static SPAWNED_GROUPS: OnceLock<Mutex<Vec<i32>>> = OnceLock::new();

#[cfg(unix)]
fn registry() -> &'static Mutex<Vec<i32>> {
    SPAWNED_GROUPS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Prepare the command before `spawn()`. On Unix the child becomes the leader
/// of a fresh process group so a later group signal reaches it and its whole
/// descendant tree. Windows keeps its existing `CREATE_NO_WINDOW` handling
/// (`win_process::command`) and needs nothing here.
pub fn configure_command(_cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // 0 = "set the child's pgid to its own pid" (setpgid(0, 0) before exec).
        _cmd.process_group(0);
    }
}

/// Adopt a freshly spawned sidecar. Windows assigns it to the kill-on-close
/// job; Unix registers its process group for exit cleanup. Failure to register
/// is best-effort (the registry is an in-memory Vec behind a Mutex).
pub fn adopt_child(child: &Child) {
    #[cfg(windows)]
    crate::win_job::assign_child_to_kill_on_close_job(child);

    #[cfg(unix)]
    register_group(child.id() as i32);
}

#[cfg(unix)]
fn register_group(pgid: i32) {
    if let Ok(mut groups) = registry().lock() {
        if !groups.contains(&pgid) {
            groups.push(pgid);
        }
    }
}

/// Take and clear the registered groups. Idempotent: a second call is empty.
#[cfg(unix)]
fn drain_registered() -> Vec<i32> {
    registry()
        .lock()
        .map(|mut groups| std::mem::take(&mut *groups))
        .unwrap_or_default()
}

/// Called from the app exit hook. Best-effort: never panics; already-dead
/// groups (ESRCH) are a benign outcome. Empty on Windows, where the job object
/// handles teardown at process exit without any callback.
pub fn terminate_all() {
    #[cfg(unix)]
    {
        let groups = drain_registered();
        if groups.is_empty() {
            return;
        }
        // Signal all groups first, then one grace window for all of them, then
        // hard-kill — so N groups cost one sleep, not N.
        for &pgid in &groups {
            let _ = signal_group(pgid, libc::SIGTERM);
        }
        std::thread::sleep(TERM_GRACE);
        for &pgid in &groups {
            let _ = signal_group(pgid, libc::SIGKILL);
        }
    }
}

/// Send a signal to an entire process group (negative pid targets the group).
#[cfg(unix)]
fn signal_group(pgid: i32, sig: libc::c_int) -> Result<(), ()> {
    // SAFETY: kill(2) with a negative pid targets the process group whose id is
    // the absolute value. `pgid` comes from our own spawn registry. ESRCH when
    // the group already exited is harmless.
    let rc = unsafe { libc::kill(-pgid, sig) };
    if rc == 0 {
        Ok(())
    } else {
        Err(())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Stdio;

    #[test]
    fn sidecar_gets_own_group_and_exit_kill_removes_it() {
        // Single test owns the process-wide registry → no cross-test races.
        {
            let mut groups = registry().lock().unwrap();
            groups.clear();
        }

        let mut cmd = Command::new("sleep");
        cmd.arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        configure_command(&mut cmd);
        let mut child = cmd.spawn().expect("spawn sleep");
        let pid = child.id() as i32;

        // process_group(0) makes the child a group leader: pgid == pid.
        let pgid = unsafe { libc::getpgid(pid) };
        assert_eq!(pgid, pid, "sidecar must lead its own process group");

        adopt_child(&child);
        assert!(registry().lock().unwrap().contains(&pid));
        // Duplicate adoption must not create a second entry.
        adopt_child(&child);
        assert_eq!(registry().lock().unwrap().len(), 1);

        // Real exit path: drain registry + SIGTERM/SIGKILL the group.
        terminate_all();
        assert!(drain_registered().is_empty(), "drain must be one-shot");

        let _ = child.wait();
        // A reaped pid no longer exists: kill(pid, 0) must fail with ESRCH.
        let gone = unsafe { libc::kill(pid, 0) } != 0;
        assert!(gone, "process group must be gone after terminate_all");
    }
}
