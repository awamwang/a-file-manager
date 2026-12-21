// SPDX-License-Identifier: GPL-3.0-or-later

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::{Arc, Mutex};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Storage::FileSystem::{
    FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
    GetDriveTypeW, FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME,
    FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
};
use windows::Win32::System::Threading::{
    CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
};

static ACTIVE: Mutex<Option<Arc<OwnedHandle>>> = Mutex::new(None);
const MERGE_MS: u32 = 450;

struct Directory {
    path: String,
    /// `HANDLE` 非 Send；通知句柄以 isize 跨线程传递。
    handle: isize,
}

impl Directory {
    fn raw(&self) -> HANDLE {
        HANDLE(self.handle as *mut core::ffi::c_void)
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        unsafe {
            let _ = FindCloseChangeNotification(self.raw());
        }
    }
}

fn drive_root(path: &str) -> Option<[u16; 4]> {
    let [drive, b':', b'\\' | b'/', ..] = *path.as_bytes() else {
        return None;
    };
    if !drive.is_ascii_alphabetic() || path.contains('\0') {
        return None;
    }
    Some([drive as u16, b':' as u16, b'\\' as u16, 0])
}

fn open_directory(path: String) -> Option<Directory> {
    let root = drive_root(&path)?;
    // 仅本地可移动盘、固定盘、内存盘；映射盘与 UNC 不交给文件系统通知接口。
    if !matches!(unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) }, 2 | 3 | 6) {
        return None;
    }
    let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
    let handle = unsafe {
        FindFirstChangeNotificationW(
            PCWSTR(wide.as_ptr()),
            // 穿透列表会展示子目录，可见目录的变更通知包含子树。
            true,
            FILE_NOTIFY_CHANGE_FILE_NAME
                | FILE_NOTIFY_CHANGE_DIR_NAME
                | FILE_NOTIFY_CHANGE_SIZE
                | FILE_NOTIFY_CHANGE_LAST_WRITE
                | FILE_NOTIFY_CHANGE_ATTRIBUTES,
        )
        .ok()?
    };
    Some(Directory {
        path,
        handle: handle.0 as isize,
    })
}

fn stop_event() -> Result<OwnedHandle, String> {
    let handle = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
        .map_err(|err| err.to_string())?;
    Ok(unsafe { OwnedHandle::from_raw_handle(handle.0) })
}

fn run(dirs: Vec<Directory>, stop: &OwnedHandle, mut changed: impl FnMut(String) -> bool) {
    if dirs.is_empty() {
        return;
    }
    let cancel = HANDLE(stop.as_raw_handle());
    let handles: Vec<_> = std::iter::once(cancel)
        .chain(dirs.iter().map(Directory::raw))
        .collect();
    loop {
        // 空闲时只等待系统通知；先重新布防，再合并突发写入，避免未监听间隙丢事件。
        let signaled = unsafe { WaitForMultipleObjects(&handles, false, INFINITE) }.0;
        if signaled == WAIT_OBJECT_0.0 || signaled as usize >= handles.len() {
            break;
        }
        let mut dirty = vec![false; dirs.len()];
        let first = signaled as usize - 1;
        if first < dirty.len() {
            dirty[first] = true;
        }
        for (index, dir) in dirs.iter().enumerate() {
            if !dirty[index] && unsafe { WaitForSingleObject(dir.raw(), 0) } != WAIT_OBJECT_0 {
                continue;
            }
            dirty[index] = true;
            if unsafe { FindNextChangeNotification(dir.raw()) }.is_err() {
                return;
            }
        }
        if unsafe { WaitForSingleObject(cancel, MERGE_MS) } != WAIT_TIMEOUT {
            break;
        }
        for (index, dir) in dirs.iter().enumerate() {
            if unsafe { WaitForSingleObject(dir.raw(), 0) } == WAIT_OBJECT_0 {
                dirty[index] = true;
                if unsafe { FindNextChangeNotification(dir.raw()) }.is_err() {
                    return;
                }
            }
            if dirty[index] && !changed(dir.path.clone()) {
                return;
            }
        }
    }
}

pub(super) fn replace(
    paths: Vec<String>,
    on_change: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    let mut active = ACTIVE.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(previous) = active.take() {
        unsafe {
            SetEvent(HANDLE(previous.as_raw_handle())).map_err(|err| err.to_string())?;
        }
    }
    let stop = Arc::new(stop_event()?);
    let paths: Vec<String> = paths.into_iter().take(2).collect();
    let worker_stop = stop.clone();
    *active = Some(stop);
    drop(active);
    tauri::async_runtime::spawn_blocking(move || {
        // 变更句柄留在工作线程打开，避免把不可跨线程的 HANDLE 送进 blocking 池。
        let dirs: Vec<_> = paths.into_iter().filter_map(open_directory).collect();
        run(dirs, &worker_stop, |path| on_change.send(path).is_ok());
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn only_windows_local_drive_paths_are_watch_candidates() {
        assert!(drive_root(r"C:\Temp").is_some());
        assert!(drive_root("d:/data").is_some());
        assert!(drive_root(r"\\server\share").is_none());
        assert!(drive_root("awam://local/foo").is_none());
        assert!(drive_root("").is_none());
        assert!(open_directory(r"\\server\share".into()).is_none());
    }

    #[test]
    fn local_directory_change_and_cancel_wake_without_polling() {
        let temp = tempfile::tempdir().expect("temp dir");
        let path = temp.path().to_string_lossy().into_owned();
        let stop = Arc::new(stop_event().expect("stop event"));
        let worker_stop = stop.clone();
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            let dir = open_directory(path).expect("local dir");
            ready_tx.send(()).expect("watch armed");
            run(vec![dir], &worker_stop, |path| tx.send(path).is_ok());
        });
        // 先确认通知句柄已打开，再写入，避免布防前的变更被漏掉。
        ready_rx
            .recv_timeout(Duration::from_secs(8))
            .expect("watch armed");
        fs::write(temp.path().join("added.txt"), b"x").expect("write");
        let changed = rx.recv_timeout(Duration::from_secs(8));
        // 停止事件必须能立刻唤醒空闲等待，不依赖目录是否继续变化。
        let started = Instant::now();
        unsafe {
            SetEvent(HANDLE(stop.as_raw_handle())).expect("signal");
        }
        handle.join().expect("watcher thread");
        assert!(changed.is_ok(), "directory change must notify");
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
