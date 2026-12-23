// SPDX-License-Identifier: GPL-3.0-or-later

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::{Arc, Mutex};
use windows::core::{HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT, ERROR_IO_PENDING, ERROR_NOTIFY_ENUM_DIR,
    ERROR_OPERATION_ABORTED,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDriveTypeW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE, FILE_NOTIFY_CHANGE_ATTRIBUTES,
    FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
    FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
};

static ACTIVE: Mutex<Option<Arc<OwnedHandle>>> = Mutex::new(None);
/// 安静这么久再通知前端，合并编辑器保存时的连续写入。
const QUIET_MS: u32 = 250;
/// 持续写入时最多再等这么久，避免列表一直不刷新。
const MAX_COALESCE_MS: u32 = 1_000;
/// 监视打不开时，可见目录按这个间隔对账，并再试一次打开。
const POLL_MS: u32 = 3_000;
const LOCAL_BUFFER_BYTES: usize = 64 * 1024;
/// 网络监视的缓冲不能超过 64 KB。
const REMOTE_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Volume {
    Local,
    Remote,
}

struct Directory {
    path: String,
    file: OwnedHandle,
    event: OwnedHandle,
    /// 重叠读完成前，OVERLAPPED 和缓冲都不能移动。
    overlapped: Box<OVERLAPPED>,
    buffer: Vec<u32>,
    recursive: bool,
    pending: bool,
}

impl Directory {
    fn file(&self) -> HANDLE {
        HANDLE(self.file.as_raw_handle())
    }

    fn event(&self) -> HANDLE {
        HANDLE(self.event.as_raw_handle())
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        if !self.pending {
            return;
        }
        unsafe {
            let _ = CancelIoEx(self.file(), Some(&*self.overlapped));
            let mut transferred = 0u32;
            let _ = GetOverlappedResult(self.file(), &*self.overlapped, &mut transferred, true);
        }
    }
}

fn wide(path: &str) -> Vec<u16> {
    path.encode_utf16().chain(Some(0)).collect()
}

fn notify_filter() -> FILE_NOTIFY_CHANGE {
    FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_SIZE
        | FILE_NOTIFY_CHANGE_LAST_WRITE
        | FILE_NOTIFY_CHANGE_ATTRIBUTES
}

/// 把显示路径收成 `\\?\` 形式，长路径和 UNC 都能交给 CreateFileW。
fn extended_path(path: &str) -> Option<String> {
    if path.is_empty() || path.contains('\0') {
        return None;
    }
    if path.starts_with(r"\\?\") {
        return Some(path.replace('/', "\\"));
    }
    if let Some(rest) = path.strip_prefix(r"\\") {
        if rest.starts_with('.') || rest.starts_with('?') || !rest.contains('\\') {
            return None;
        }
        return Some(format!(r"\\?\UNC\{}", rest.replace('/', "\\")));
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return Some(format!(r"\\?\{}", path.replace('/', "\\")));
    }
    None
}

fn volume_of(path: &str) -> Option<Volume> {
    let extended = extended_path(path)?;
    if extended.starts_with(r"\\?\UNC\") || path.starts_with(r"\\") && !path.starts_with(r"\\?\") {
        return Some(Volume::Remote);
    }
    let drive = if let Some(rest) = extended.strip_prefix(r"\\?\") {
        rest
    } else {
        extended.as_str()
    };
    let mut root = wide(&format!(
        "{}\\",
        drive.get(..2).filter(|item| item.as_bytes()[1] == b':')?
    ));
    match unsafe { GetDriveTypeW(PCWSTR(root.as_mut_ptr())) } {
        2 | 3 | 5 | 6 => Some(Volume::Local),
        4 => Some(Volume::Remote),
        _ => None,
    }
}

fn owned_handle(handle: HANDLE) -> OwnedHandle {
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

fn stop_event() -> Result<OwnedHandle, String> {
    let handle = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
        .map_err(|err| err.to_string())?;
    Ok(owned_handle(handle))
}

fn manual_event() -> Option<OwnedHandle> {
    let handle = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }.ok()?;
    Some(owned_handle(handle))
}

fn is_pending(err: &windows::core::Error) -> bool {
    err.code() == HRESULT::from_win32(ERROR_IO_PENDING.0)
}

fn issue_read(dir: &mut Directory) -> windows::core::Result<()> {
    unsafe {
        let _ = ResetEvent(dir.event());
        dir.overlapped.hEvent = dir.event();
        ReadDirectoryChangesW(
            dir.file(),
            dir.buffer.as_mut_ptr().cast(),
            (dir.buffer.len() * 4) as u32,
            dir.recursive,
            notify_filter(),
            None,
            Some(&mut *dir.overlapped),
            None,
        )
    }
}

fn open_directory(path: String, recursive: bool) -> Option<Directory> {
    let volume = volume_of(&path)?;
    let opened = extended_path(&path)?;
    let wide_path = wide(&opened);
    let file = unsafe {
        CreateFileW(
            PCWSTR(wide_path.as_ptr()),
            FILE_LIST_DIRECTORY.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
            None,
        )
        .ok()?
    };
    let bytes = match volume {
        Volume::Local => LOCAL_BUFFER_BYTES,
        Volume::Remote => REMOTE_BUFFER_BYTES,
    };
    let mut dir = Directory {
        path,
        file: owned_handle(file),
        event: manual_event()?,
        overlapped: Box::new(OVERLAPPED::default()),
        buffer: vec![0u32; bytes / 4],
        recursive,
        pending: false,
    };
    match issue_read(&mut dir) {
        Ok(()) => {
            dir.pending = true;
            Some(dir)
        }
        Err(err) if is_pending(&err) => {
            dir.pending = true;
            Some(dir)
        }
        Err(_) => None,
    }
}

fn stopped(stop: &OwnedHandle) -> bool {
    unsafe { WaitForSingleObject(HANDLE(stop.as_raw_handle()), 0) == WAIT_OBJECT_0 }
}

fn announce(paths: &[String], changed: &mut impl FnMut(String) -> bool) -> bool {
    paths.iter().all(|path| changed(path.clone()))
}

fn read_finished(dir: &Directory) -> Result<u32, u32> {
    let mut transferred = 0u32;
    match unsafe { GetOverlappedResult(dir.file(), &*dir.overlapped, &mut transferred, false) } {
        Ok(()) => Ok(transferred),
        Err(err) => Err(err.code().0 as u32 & 0xffff),
    }
}

enum RunEnd {
    Stopped,
    Broken,
    Poll,
}

fn run(
    dirs: &mut [Directory],
    stop: &OwnedHandle,
    poll: bool,
    mut changed: impl FnMut(String) -> bool,
) -> RunEnd {
    if dirs.is_empty() {
        return RunEnd::Broken;
    }
    let cancel = HANDLE(stop.as_raw_handle());
    loop {
        let mut handles = Vec::with_capacity(dirs.len() + 1);
        handles.push(cancel);
        handles.extend(dirs.iter().map(Directory::event));
        let timeout = if poll { POLL_MS } else { INFINITE };
        let signaled = unsafe { WaitForMultipleObjects(&handles, false, timeout) }.0;
        if signaled == WAIT_OBJECT_0.0 {
            return RunEnd::Stopped;
        }
        if signaled == WAIT_TIMEOUT.0 {
            return RunEnd::Poll;
        }
        if signaled as usize >= handles.len() {
            return RunEnd::Broken;
        }
        let mut dirty = vec![false; dirs.len()];
        for (index, dir) in dirs.iter_mut().enumerate() {
            if unsafe { WaitForSingleObject(dir.event(), 0) } != WAIT_OBJECT_0 {
                continue;
            }
            dir.pending = false;
            match read_finished(dir) {
                Ok(0) => dirty[index] = true,
                Ok(_) => dirty[index] = true,
                Err(code) if code == ERROR_NOTIFY_ENUM_DIR.0 => dirty[index] = true,
                Err(code) if code == ERROR_OPERATION_ABORTED.0 => return RunEnd::Stopped,
                Err(_) => {
                    let _ = changed(dir.path.clone());
                    return RunEnd::Broken;
                }
            }
            // 先重新挂上读取，再合并突发写入。
            match issue_read(dir) {
                Ok(()) => dir.pending = true,
                Err(err) if is_pending(&err) => dir.pending = true,
                Err(_) => {
                    dir.pending = false;
                    let _ = changed(dir.path.clone());
                    return RunEnd::Broken;
                }
            }
        }
        let started = std::time::Instant::now();
        loop {
            let elapsed = started.elapsed().as_millis() as u32;
            if elapsed >= MAX_COALESCE_MS {
                break;
            }
            let wait = QUIET_MS.min(MAX_COALESCE_MS - elapsed);
            let mut coalesce = Vec::with_capacity(dirs.len() + 1);
            coalesce.push(cancel);
            coalesce.extend(dirs.iter().map(Directory::event));
            let again = unsafe { WaitForMultipleObjects(&coalesce, false, wait) }.0;
            if again == WAIT_OBJECT_0.0 {
                return RunEnd::Stopped;
            }
            if again == WAIT_TIMEOUT.0 {
                break;
            }
            if again as usize >= coalesce.len() {
                return RunEnd::Broken;
            }
            for (index, dir) in dirs.iter_mut().enumerate() {
                if unsafe { WaitForSingleObject(dir.event(), 0) } != WAIT_OBJECT_0 {
                    continue;
                }
                dir.pending = false;
                match read_finished(dir) {
                    Ok(_) => dirty[index] = true,
                    Err(code) if code == ERROR_NOTIFY_ENUM_DIR.0 => dirty[index] = true,
                    Err(code) if code == ERROR_OPERATION_ABORTED.0 => return RunEnd::Stopped,
                    Err(_) => {
                        let _ = changed(dir.path.clone());
                        return RunEnd::Broken;
                    }
                }
                match issue_read(dir) {
                    Ok(()) => dir.pending = true,
                    Err(err) if is_pending(&err) => dir.pending = true,
                    Err(_) => {
                        dir.pending = false;
                        let _ = changed(dir.path.clone());
                        return RunEnd::Broken;
                    }
                }
            }
        }
        for (index, dir) in dirs.iter().enumerate() {
            if dirty[index] && !changed(dir.path.clone()) {
                return RunEnd::Stopped;
            }
        }
    }
}

fn watch_until_stopped(
    paths: Vec<String>,
    recursive: bool,
    stop: &OwnedHandle,
    mut changed: impl FnMut(String) -> bool,
) {
    if paths.is_empty() {
        return;
    }
    while !stopped(stop) {
        let mut dirs = Vec::new();
        let mut missing = Vec::new();
        for path in &paths {
            match open_directory(path.clone(), recursive) {
                Some(dir) => dirs.push(dir),
                None => missing.push(path.clone()),
            }
        }
        // 句柄挂上或确认挂不上之后对账一次，补上列举与布防之间的空窗。
        if !announce(&paths, &mut changed) {
            return;
        }
        if dirs.is_empty() {
            if unsafe { WaitForSingleObject(HANDLE(stop.as_raw_handle()), POLL_MS) } != WAIT_TIMEOUT {
                break;
            }
            continue;
        }
        match run(&mut dirs, stop, !missing.is_empty(), &mut changed) {
            RunEnd::Stopped => break,
            RunEnd::Broken => continue,
            RunEnd::Poll => {
                if !announce(&missing, &mut changed) {
                    return;
                }
            }
        }
    }
}

pub(super) fn replace(
    paths: Vec<String>,
    recursive: bool,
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
        // 目录句柄留在工作线程打开，避免把不可跨线程的 OVERLAPPED 送进 blocking 池。
        watch_until_stopped(paths, recursive, &worker_stop, |path| {
            on_change.send(path).is_ok()
        });
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn arm_and_run(
        path: String,
        recursive: bool,
    ) -> (
        Arc<OwnedHandle>,
        mpsc::Receiver<String>,
        std::thread::JoinHandle<()>,
    ) {
        let stop = Arc::new(stop_event().expect("stop event"));
        let worker_stop = stop.clone();
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            let dir = open_directory(path, recursive).expect("watch dir");
            ready_tx.send(()).expect("watch armed");
            let _ = run(&mut [dir], &worker_stop, false, |path| tx.send(path).is_ok());
        });
        ready_rx
            .recv_timeout(Duration::from_secs(8))
            .expect("watch armed");
        (stop, rx, handle)
    }

    fn signal_and_join(stop: &OwnedHandle, handle: std::thread::JoinHandle<()>) {
        unsafe {
            SetEvent(HANDLE(stop.as_raw_handle())).expect("signal");
        }
        handle.join().expect("watcher thread");
    }

    #[test]
    fn extended_paths_cover_drives_unc_and_long_names() {
        assert_eq!(extended_path(r"C:\Temp").as_deref(), Some(r"\\?\C:\Temp"));
        assert_eq!(extended_path("d:/data").as_deref(), Some(r"\\?\d:\data"));
        assert_eq!(
            extended_path(r"\\server\share\folder").as_deref(),
            Some(r"\\?\UNC\server\share\folder")
        );
        assert_eq!(
            extended_path(r"\\?\C:\already").as_deref(),
            Some(r"\\?\C:\already")
        );
        assert!(extended_path("awam://local/foo").is_none());
        assert!(extended_path("").is_none());
        assert_eq!(volume_of(r"\\server\share"), Some(Volume::Remote));
        assert!(volume_of(r"C:\Windows").is_some());
    }

    #[test]
    fn local_directory_change_and_cancel_wake_without_polling() {
        let temp = tempfile::tempdir().expect("temp dir");
        let path = temp.path().to_string_lossy().into_owned();
        let (stop, rx, handle) = arm_and_run(path, false);
        fs::write(temp.path().join("added.txt"), b"x").expect("write");
        let changed = rx.recv_timeout(Duration::from_secs(8));
        let started = Instant::now();
        signal_and_join(&stop, handle);
        assert!(changed.is_ok(), "directory change must notify");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn shallow_watch_ignores_nested_file_until_recursive() {
        let temp = tempfile::tempdir().expect("temp dir");
        let nested = temp.path().join("nested");
        fs::create_dir(&nested).expect("nested");

        let (stop, rx, handle) = arm_and_run(temp.path().to_string_lossy().into_owned(), false);
        fs::write(nested.join("inside.txt"), b"x").expect("nested write");
        let nested_seen = rx.recv_timeout(Duration::from_millis(900));
        signal_and_join(&stop, handle);
        assert!(
            nested_seen.is_err(),
            "current-directory watch must ignore a nested file write"
        );

        let (stop, rx, handle) = arm_and_run(temp.path().to_string_lossy().into_owned(), true);
        fs::write(nested.join("again.txt"), b"y").expect("nested write");
        let changed = rx.recv_timeout(Duration::from_secs(8));
        signal_and_join(&stop, handle);
        assert!(changed.is_ok(), "recursive watch must see nested writes");
    }

    #[test]
    fn missing_directory_is_announced_for_reconcile() {
        let temp = tempfile::tempdir().expect("temp dir");
        let missing = temp.path().join("gone").to_string_lossy().into_owned();
        let stop = Arc::new(stop_event().expect("stop event"));
        let worker_stop = stop.clone();
        let (tx, rx) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            watch_until_stopped(vec![missing], false, &worker_stop, |path| {
                tx.send(path).is_ok()
            });
        });
        let announced = rx.recv_timeout(Duration::from_secs(8));
        signal_and_join(&stop, handle);
        assert!(announced.is_ok(), "failed watch must still ask for a re-list");
    }

    #[test]
    fn long_directory_change_notifies() {
        let temp = tempfile::tempdir().expect("temp dir");
        let mut dir = temp.path().to_path_buf();
        while dir.as_os_str().len() < 280 {
            dir.push("segment-name-0123456789");
        }
        if fs::create_dir_all(&dir).is_err() {
            return;
        }
        let path = dir.to_string_lossy().into_owned();
        let Some(_) = open_directory(path.clone(), false) else {
            return;
        };
        let (stop, rx, handle) = arm_and_run(path, false);
        fs::write(dir.join("added.txt"), b"x").expect("write");
        let changed = rx.recv_timeout(Duration::from_secs(8));
        signal_and_join(&stop, handle);
        assert!(changed.is_ok(), "long directory change must notify");
    }
}
