// SPDX-License-Identifier: GPL-3.0-or-later
//! ADR 0045: native removable-volume hotplug watcher.
//!
//! Windows: a message-only window receives `WM_DEVICECHANGE` for
//! `GUID_DEVINTERFACE_VOLUME`. macOS: a kqueue vnode watch on `/Volumes`.
//! Both debounce bursts (a single drive arrival fires several volume
//! notifications) and emit `navigator:volumes-changed` with a monotonic `seq`,
//! so the frontend can invalidate its `drivesList` single-flight cache and
//! re-enumerate without polling. Failure to start the watcher is non-fatal:
//! the manual refresh paths still work.

use serde::Serialize;

/// Event name shared with `src/state/volumeLifecycle.ts`.
pub const VOLUMES_CHANGED_EVENT: &str = "navigator:volumes-changed";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumesChangedPayload {
    /// `"arrival"` | `"removal"` | `"changed"` (macOS vnode watch).
    pub reason: &'static str,
    /// Monotonic per-process sequence so bursts stay ordered end to end.
    pub seq: u64,
}

#[cfg(windows)]
mod imp {
    use super::{VolumesChangedPayload, VOLUMES_CHANGED_EVENT};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::Emitter;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Ioctl::GUID_DEVINTERFACE_VOLUME;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer,
        RegisterClassExW, RegisterDeviceNotificationW, SetTimer, TranslateMessage,
        DEV_BROADCAST_DEVICEINTERFACE_W, DBT_DEVICEARRIVAL, DBT_DEVICEREMOVECOMPLETE,
        DBT_DEVTYP_DEVICEINTERFACE, DEVICE_NOTIFY_WINDOW_HANDLE, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
        WM_DEVICECHANGE, WM_TIMER, WNDCLASSEXW, WS_OVERLAPPED,
    };

    const CLASS_NAME: &str = "AFM_VOLUME_WATCHER";
    /// A multi-partition drive fires several notifications in a row; re-arming
    /// the same timer id coalesces them into one refresh.
    const DEBOUNCE_MS: u32 = 350;
    const TIMER_ID: usize = 1;

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    static PENDING_REASON: Mutex<Option<&'static str>> = Mutex::new(None);
    static SEQ: AtomicU64 = AtomicU64::new(0);

    /// Map a `WM_DEVICECHANGE` wParam to a refresh reason. Query-remove,
    /// config-changed and devnodes-changed messages must NOT refresh: they
    /// fire for unrelated devices or before the volume is actually mounted.
    pub(crate) fn refresh_reason(wparam: usize) -> Option<&'static str> {
        if wparam == DBT_DEVICEARRIVAL as usize {
            Some("arrival")
        } else if wparam == DBT_DEVICEREMOVECOMPLETE as usize {
            Some("removal")
        } else {
            None
        }
    }

    fn emit_changed(reason: &'static str) {
        let Some(app) = APP.get() else {
            return;
        };
        let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = app.emit(
            VOLUMES_CHANGED_EVENT,
            VolumesChangedPayload { reason, seq },
        );
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_DEVICECHANGE => {
                if let Some(reason) = refresh_reason(wparam.0) {
                    if let Ok(mut pending) = PENDING_REASON.lock() {
                        *pending = Some(reason);
                    }
                    SetTimer(Some(hwnd), TIMER_ID, DEBOUNCE_MS, None);
                }
                LRESULT(0)
            }
            WM_TIMER => {
                if wparam.0 == TIMER_ID {
                    let _ = KillTimer(Some(hwnd), TIMER_ID);
                    let reason = PENDING_REASON
                        .lock()
                        .ok()
                        .and_then(|mut guard| guard.take())
                        .unwrap_or("changed");
                    emit_changed(reason);
                }
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn spawn(app: tauri::AppHandle) {
        if APP.set(app).is_err() {
            return; // already started
        }
        let _ = std::thread::Builder::new()
            .name("afm-volume-watcher".to_string())
            .spawn(run_message_loop);
    }

    fn run_message_loop() {
        let class_wide: Vec<u16> = CLASS_NAME
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let wnd_class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(wnd_proc),
            lpszClassName: PCWSTR(class_wide.as_ptr()),
            ..Default::default()
        };
        unsafe {
            let _ = RegisterClassExW(&wnd_class);
            let hwnd = match CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PCWSTR(class_wide.as_ptr()),
                PCWSTR(class_wide.as_ptr()),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            ) {
                Ok(hwnd) if !hwnd.0.is_null() => hwnd,
                _ => return,
            };
            let filter = DEV_BROADCAST_DEVICEINTERFACE_W {
                dbcc_size: std::mem::size_of::<DEV_BROADCAST_DEVICEINTERFACE_W>() as u32,
                dbcc_devicetype: DBT_DEVTYP_DEVICEINTERFACE.0,
                dbcc_classguid: GUID_DEVINTERFACE_VOLUME,
                ..Default::default()
            };
            if RegisterDeviceNotificationW(
                HANDLE(hwnd.0),
                &filter as *const _ as *const c_void,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            )
            .is_err()
            {
                return;
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::refresh_reason;
        use windows::Win32::UI::WindowsAndMessaging::{
            DBT_DEVICEARRIVAL, DBT_DEVICEQUERYREMOVE, DBT_DEVICEREMOVECOMPLETE, DBT_DEVNODES_CHANGED,
        };

        #[test]
        fn only_volume_arrival_and_removal_trigger_refresh() {
            assert_eq!(refresh_reason(DBT_DEVICEARRIVAL as usize), Some("arrival"));
            assert_eq!(
                refresh_reason(DBT_DEVICEREMOVECOMPLETE as usize),
                Some("removal")
            );
            assert_eq!(refresh_reason(DBT_DEVICEQUERYREMOVE as usize), None);
            assert_eq!(refresh_reason(DBT_DEVNODES_CHANGED as usize), None);
            assert_eq!(refresh_reason(0), None);
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{VolumesChangedPayload, VOLUMES_CHANGED_EVENT};
    use std::ffi::CString;
    use std::mem;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;
    use tauri::Emitter;

    const WATCH_DIR: &str = "/Volumes";
    const DEBOUNCE: Duration = Duration::from_millis(350);
    /// kqueue wait timeout — debounce only, no periodic refresh.
    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn emit_changed(app: &tauri::AppHandle) {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = app.emit(
            VOLUMES_CHANGED_EVENT,
            VolumesChangedPayload {
                reason: "changed",
                seq,
            },
        );
    }

    pub fn spawn(app: tauri::AppHandle) {
        let _ = std::thread::Builder::new()
            .name("afm-volume-watcher".to_string())
            .spawn(move || run(app));
    }

    fn run(app: tauri::AppHandle) {
        let path = match CString::new(WATCH_DIR) {
            Ok(path) => path,
            Err(_) => return,
        };
        unsafe {
            let kq = libc::kqueue();
            if kq < 0 {
                return;
            }
            // O_EVTONLY: watch without blocking unmount; no read access needed.
            let fd = libc::open(path.as_ptr(), libc::O_EVTONLY);
            if fd < 0 {
                libc::close(kq);
                return;
            }
            let change = libc::kevent {
                ident: fd as libc::uintptr_t,
                filter: libc::EVFILT_VNODE,
                flags: libc::EV_ADD | libc::EV_CLEAR,
                fflags: libc::NOTE_WRITE
                    | libc::NOTE_DELETE
                    | libc::NOTE_RENAME
                    | libc::NOTE_REVOKE,
                data: 0,
                udata: std::ptr::null_mut(),
                ext: [0; 4],
            };
            if libc::kevent(
                kq,
                &change,
                1,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
            ) < 0
            {
                libc::close(fd);
                libc::close(kq);
                return;
            }
            let mut events: [libc::kevent; 4] = mem::zeroed();
            loop {
                // Block until /Volumes changes (mount point added/removed).
                let count = libc::kevent(
                    kq,
                    std::ptr::null(),
                    0,
                    events.as_mut_ptr(),
                    events.len() as i32,
                    std::ptr::null(),
                );
                if count < 0 {
                    if std::io::Error::last_os_error().kind()
                        == std::io::ErrorKind::Interrupted
                    {
                        continue;
                    }
                    break;
                }
                // Coalesce bursts: wait for a quiet window before notifying.
                loop {
                    let quiet = libc::timespec {
                        tv_sec: DEBOUNCE.as_secs() as libc::time_t,
                        tv_nsec: DEBOUNCE.subsec_nanos() as libc::c_long,
                    };
                    let burst = libc::kevent(
                        kq,
                        std::ptr::null(),
                        0,
                        events.as_mut_ptr(),
                        events.len() as i32,
                        &quiet,
                    );
                    if burst <= 0 {
                        break;
                    }
                }
                emit_changed(&app);
            }
            libc::close(fd);
            libc::close(kq);
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn spawn(_app: tauri::AppHandle) {}
}

pub(crate) use imp::spawn;
