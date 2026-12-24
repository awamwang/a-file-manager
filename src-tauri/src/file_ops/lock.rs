// SPDX-License-Identifier: GPL-3.0-or-later
//! File / directory lock detection and release (Windows Restart Manager).
//!
//! 开源实现调研结论：Windows 上定位「谁占用了文件」有两条主流路线——
//!   1. Restart Manager (`rstrtmgr.dll`, Vista+)：微软文档化接口，与 Windows
//!      系统「文件正在使用」对话框同源；普通权限可用，能拿到 PID / 显示名 /
//!      服务名 / 应用类型，还能发现内存映射（section）占用（句柄枚举看不到）。
//!      缺点是不支持直接注册目录，需要先递归枚举其中的文件。
//!   2. `NtQuerySystemInformation` 系统句柄表枚举：覆盖面更广，但属于未公开
//!      API、需 SeDebugPrivilege、对命名管道调用 `NtQueryObject` 可能阻塞。
//!
//! 本项目采用 Restart Manager 作为检测主引擎（与 FileLockInspector / Rust
//! `restart-manager` crate 同源），复用已有 `windows` crate 的
//! `Win32_System_RestartManager` feature，零新增依赖；解除占用按用户确认的
//! PID 先优雅关闭（WM_CLOSE），未响应再由用户确认强制结束进程。
//! 绝不结束自身进程、关键系统进程或系统服务。

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;


/// 单个占用进程的基础信息，供占用弹框展示。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LockHolder {
    pub pid: u32,
    /// 进程显示名（Restart Manager 的 strAppName，可能是产品显示名而非 exe 名）
    pub name: String,
    /// 可执行文件完整路径（QueryFullProcessImageNameW；失败时为空）
    pub exe_path: String,
    /// 仅当占用者是 Windows 服务时有值
    pub service_short_name: Option<String>,
    /// "application" | "service" | "console" | "explorer" | "unknown"
    pub app_type: String,
    pub restartable: bool,
    /// 该进程实际占用的文件（绝对路径）
    pub locked_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockersResult {
    pub ok: bool,
    pub holders: Vec<LockHolder>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseLocksResult {
    pub ok: bool,
    /// 本次成功关闭的 PID
    pub closed_pids: Vec<u32>,
    /// 关闭后仍占用目标文件的进程
    pub remaining: Vec<LockHolder>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForceUnlockResult {
    pub ok: bool,
    /// 本次远程关闭的文件句柄数量（不结束进程）
    pub closed_handles: u32,
    /// 关闭句柄后仍占用目标文件的进程
    pub remaining: Vec<LockHolder>,
    pub error: Option<String>,
}

/// Restart Manager 一次会话最多注册的文件数（目录可能很大，超过则截断以免卡死）。
const MAX_REGISTERED_FILES: usize = 2000;

/// 逐文件查询 RM 的精确映射上限；超过后剩余文件整批查询。
const MAX_PRECISE_FILES: usize = 32;

/// 关键系统进程 PID（System / Idle），永不结束。
const PROTECTED_PIDS: [u32; 2] = [0, 4];

/// 是否为受保护的进程：自身、关键系统 PID、或系统服务（服务只能优雅停止）。
pub fn is_protected_pid(pid: u32, self_pid: u32, app_type: &str) -> bool {
    pid == self_pid || PROTECTED_PIDS.contains(&pid) || app_type == "service"
}

/// 按 PID 合并占用者记录，汇总每个进程占用的文件并去重、排序。
pub fn merge_holders(mut rows: Vec<LockHolder>) -> Vec<LockHolder> {
    let mut by_pid: HashMap<u32, LockHolder> = HashMap::new();
    for row in rows.drain(..) {
        by_pid
            .entry(row.pid)
            .and_modify(|existing| {
                for file in &row.locked_files {
                    if !existing.locked_files.contains(file) {
                        existing.locked_files.push(file.clone());
                    }
                }
                if existing.name.is_empty() {
                    existing.name = row.name.clone();
                }
                if existing.exe_path.is_empty() {
                    existing.exe_path = row.exe_path.clone();
                }
                if existing.service_short_name.is_none() {
                    existing.service_short_name = row.service_short_name.clone();
                }
                existing.restartable |= row.restartable;
            })
            .or_insert(row);
    }
    let mut holders: Vec<LockHolder> = by_pid.into_values().collect();
    for holder in &mut holders {
        holder.locked_files.sort();
    }
    holders.sort_by_key(|h| h.pid);
    holders
}

/// 递归收集 paths 下的所有普通文件；目录不跟随 junction / 符号链接。
/// 纯路径逻辑，非 Windows 也可单测。
pub fn collect_files_for_paths(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for path in paths {
        if path.is_file() {
            files.push(path.clone());
            continue;
        }
        if !path.is_dir() {
            continue;
        }
        for entry in walkdir::WalkDir::new(path)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                // 不跟随重解析点，也不深入其子树（与删除只卸链接的语义一致）。
                !e.file_type().is_symlink()
            })
            .filter_map(Result::ok)
        {
            if entry.file_type().is_file() {
                files.push(entry.into_path());
            }
            if files.len() >= MAX_REGISTERED_FILES {
                return files;
            }
        }
    }
    files
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use windows::core::{BOOL, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, DuplicateHandle, ERROR_MORE_DATA, ERROR_SUCCESS, FILETIME, HANDLE, HWND,
        LPARAM, WPARAM, DUPLICATE_CLOSE_SOURCE, DUPLICATE_SAME_ACCESS,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, GetFinalPathNameByHandleW, FILE_ATTRIBUTE_NORMAL, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, GETFINALPATHNAMEBYHANDLE_FLAGS,
        OPEN_EXISTING,
    };
    use windows::Win32::System::RestartManager::{
        RmEndSession, RmGetList, RmRegisterResources, RmStartSession, RM_APP_TYPE,
        RM_PROCESS_INFO, RmConsole, RmExplorer, RmMainWindow, RmOtherWindow, RmService,
        RmUnknownApp, CCH_RM_SESSION_KEY,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
        TerminateProcess, PROCESS_DUP_HANDLE, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_TERMINATE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
    };

    fn to_wide(path: &std::path::Path) -> Vec<u16> {
        OsStr::new(path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn wide_to_string(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    // -----------------------------------------------------------------------
    // 强制解除占用（不关闭进程）：枚举系统句柄表 → 在目标进程内关闭文件句柄。
    // 仅对「普通文件句柄且未带 FILE_SHARE_DELETE」的占用有效；内存映射
    // （section / 已加载的 DLL/EXE）无法用这种方式解除。
    // -----------------------------------------------------------------------

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQuerySystemInformation(
            class: u32,
            info: *mut core::ffi::c_void,
            length: u32,
            return_length: *mut u32,
        ) -> i32;
    }

    const SYSTEM_EXTENDED_HANDLE_INFORMATION: u32 = 64;
    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;

    #[repr(C)]
    #[derive(Clone, Copy)]
    #[allow(dead_code)]
    struct SystemHandleTableEntryInfoEx {
        object: *mut core::ffi::c_void,
        unique_process_id: usize,
        handle_value: usize,
        granted_access: u32,
        creator_back_trace_index: u16,
        object_type_index: u16,
        handle_attributes: u32,
        reserved: u32,
    }

    /// 查询系统句柄表（`SystemExtendedHandleInformation`），返回全部句柄项。
    fn enumerate_system_handles() -> Result<Vec<SystemHandleTableEntryInfoEx>, String> {
        let mut size: usize = 1 << 20;
        for _ in 0..8 {
            let words = size.div_ceil(8);
            let mut buf: Vec<u64> = vec![0u64; words];
            let mut needed: u32 = 0;
            let status = unsafe {
                NtQuerySystemInformation(
                    SYSTEM_EXTENDED_HANDLE_INFORMATION,
                    buf.as_mut_ptr() as *mut core::ffi::c_void,
                    (words * 8) as u32,
                    &mut needed,
                )
            };
            if status == STATUS_INFO_LENGTH_MISMATCH {
                size = (needed as usize).saturating_mul(2).max(size * 2);
                continue;
            }
            if status != 0 {
                return Err(format!(
                    "NtQuerySystemInformation failed (status 0x{:08x})",
                    status as u32
                ));
            }
            let header = 2 * std::mem::size_of::<usize>();
            let total = words * 8;
            let entry_size = std::mem::size_of::<SystemHandleTableEntryInfoEx>();
            if total <= header {
                return Ok(Vec::new());
            }
            let count = unsafe { *(buf.as_ptr() as *const usize) };
            // 以缓冲区实际容量为上限，避免内核返回值异常时越界读。
            let count = count.min((total - header) / entry_size);
            let entries =
                unsafe { (buf.as_ptr() as *const u8).add(header) as *const SystemHandleTableEntryInfoEx };
            let mut out = Vec::with_capacity(count);
            for i in 0..count {
                out.push(unsafe { std::ptr::read(entries.add(i)) });
            }
            return Ok(out);
        }
        Err("NtQuerySystemInformation: handle table grew repeatedly".to_string())
    }

    /// 把句柄对应的最终路径转成小写规范形式，用于与目标文件比对。
    fn canonical_path_lower(handle: HANDLE) -> Option<String> {
        let mut buf = [0u16; 2048];
        let len = unsafe {
            GetFinalPathNameByHandleW(handle, &mut buf, GETFINALPATHNAMEBYHANDLE_FLAGS(0))
        };
        if len == 0 || len as usize >= buf.len() {
            return None;
        }
        Some(wide_to_string(&buf[..len as usize]).to_lowercase())
    }

    fn canonical_file_path(path: &PathBuf) -> Option<String> {
        let wide = to_wide(path);
        unsafe {
            let handle = CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_READ_ATTRIBUTES.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
            .ok()?;
            let out = canonical_path_lower(handle);
            let _ = CloseHandle(handle);
            out
        }
    }

    /// 在 `allowed_pids` 指定的进程里，关闭所有打开着 `files` 中文件的文件句柄。
    /// 返回实际关闭的句柄数。只关闭文件句柄，不动内存映射；调用方负责保护自身/系统/服务进程。
    pub fn close_handles_for_files(files: &[PathBuf], allowed_pids: &HashSet<u32>) -> usize {
        if files.is_empty() || allowed_pids.is_empty() {
            return 0;
        }
        let targets: HashSet<String> = files.iter().filter_map(canonical_file_path).collect();
        if targets.is_empty() {
            return 0;
        }
        let Ok(entries) = enumerate_system_handles() else {
            return 0;
        };
        let null_handle = HANDLE(std::ptr::null_mut());
        let current = unsafe { GetCurrentProcess() };
        let mut proc_handles: HashMap<u32, HANDLE> = HashMap::new();
        let mut closed = 0usize;
        for entry in entries {
            let pid = entry.unique_process_id as u32;
            if !allowed_pids.contains(&pid) || entry.handle_value == 0 {
                continue;
            }
            let proc = *proc_handles.entry(pid).or_insert_with(|| unsafe {
                OpenProcess(PROCESS_DUP_HANDLE, false, pid).unwrap_or(null_handle)
            });
            if proc.0.is_null() {
                continue;
            }
            let src = HANDLE(entry.handle_value as *mut core::ffi::c_void);
            let mut dup = null_handle;
            // 先复制出来查路径，避免对非文件句柄调用路径 API。
            if unsafe {
                DuplicateHandle(proc, src, current, &mut dup, 0, false, DUPLICATE_SAME_ACCESS)
                    .is_ok()
            } {
                let matched = canonical_path_lower(dup)
                    .is_some_and(|path| targets.contains(&path));
                if matched {
                    let mut closed_dup = null_handle;
                    // 在目标进程里关闭源句柄（DUPLICATE_CLOSE_SOURCE），再关掉我们的副本。
                    if unsafe {
                        DuplicateHandle(
                            proc,
                            src,
                            current,
                            &mut closed_dup,
                            0,
                            false,
                            DUPLICATE_CLOSE_SOURCE,
                        )
                        .is_ok()
                    } {
                        let _ = unsafe { CloseHandle(closed_dup) };
                        closed += 1;
                    }
                }
                let _ = unsafe { CloseHandle(dup) };
            }
        }
        for proc in proc_handles.values() {
            if !proc.0.is_null() {
                let _ = unsafe { CloseHandle(*proc) };
            }
        }
        closed
    }

    fn app_type_label(kind: RM_APP_TYPE) -> &'static str {
        if kind == RmMainWindow || kind == RmOtherWindow {
            "application"
        } else if kind == RmService {
            "service"
        } else if kind == RmConsole {
            "console"
        } else if kind == RmExplorer {
            "explorer"
        } else if kind == RmUnknownApp {
            "unknown"
        } else {
            "application"
        }
    }

    fn exe_path_for_pid(pid: u32) -> String {
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            let result = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            );
            let _ = CloseHandle(handle);
            match result {
                Ok(()) => wide_to_string(&buf[..(size as usize).min(buf.len())]),
                Err(_) => String::new(),
            }
        }
    }

    /// RM 查询单个文件集合返回的占用进程（不含 locked_files）。
    fn rm_holders_for_files(files: &[PathBuf]) -> Result<Vec<LockHolder>, String> {
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let wide: Vec<Vec<u16>> = files.iter().map(|file| to_wide(file)).collect();
        let ptrs: Vec<PCWSTR> = wide
            .iter()
            .map(|w| PCWSTR::from_raw(w.as_ptr()))
            .collect();

        let mut handle = 0u32;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        let status = unsafe {
            RmStartSession(&mut handle, Some(0), PWSTR(key.as_mut_ptr()))
        };
        // 注意：部分 Windows 环境 RmStartSession 成功时会话句柄就是 0，
        // 只以返回码判断成功（会话密钥非空即已建立）。
        if status != ERROR_SUCCESS {
            return Err(format!("Restart Manager session failed (code {status:?})"));
        }
        struct Session(u32);
        impl Drop for Session {
            fn drop(&mut self) {
                unsafe {
                    let _ = RmEndSession(self.0);
                }
            }
        }
        let session = Session(handle);

        let status = unsafe {
            RmRegisterResources(session.0, Some(&ptrs), None, None)
        };
        if status != ERROR_SUCCESS {
            return Err(format!("Restart Manager register failed (code {status:?})"));
        }

        let mut needed = 0u32;
        let mut count = 0u32;
        let mut reboot_reasons = 0u32;
        let status = unsafe {
            RmGetList(
                session.0,
                &mut needed,
                &mut count,
                None,
                &mut reboot_reasons,
            )
        };
        if status != ERROR_SUCCESS && status != ERROR_MORE_DATA {
            return Err(format!("Restart Manager list failed (code {status:?})"));
        }
        if needed == 0 {
            return Ok(Vec::new());
        }
        let mut infos = vec![RM_PROCESS_INFO::default(); needed as usize];
        count = needed;
        let status = unsafe {
            RmGetList(
                session.0,
                &mut needed,
                &mut count,
                Some(infos.as_mut_ptr()),
                &mut reboot_reasons,
            )
        };
        if status != ERROR_SUCCESS && status != ERROR_MORE_DATA {
            return Err(format!("Restart Manager list failed (code {status:?})"));
        }
        infos.truncate(count.min(needed) as usize);

        let holders = infos
            .iter()
            .map(|info| {
                let pid = info.Process.dwProcessId;
                let name = wide_to_string(&info.strAppName);
                let service = wide_to_string(&info.strServiceShortName);
                LockHolder {
                    pid,
                    name: if name.is_empty() {
                        exe_path_for_pid(pid)
                            .rsplit(['\\', '/'])
                            .next()
                            .unwrap_or("")
                            .to_string()
                    } else {
                        name
                    },
                    exe_path: exe_path_for_pid(pid),
                    service_short_name: if service.is_empty() {
                        None
                    } else {
                        Some(service)
                    },
                    app_type: app_type_label(info.ApplicationType).to_string(),
                    restartable: info.bRestartable == BOOL(1),
                    locked_files: Vec::new(),
                }
            })
            .collect();
        Ok(holders)
    }

    /// 当前正在优雅关闭的目标 PID 与是否已投递 WM_CLOSE（EnumWindows 回调入口）。
    static CLOSE_TARGET_PID: AtomicU32 = AtomicU32::new(0);
    static CLOSE_SENT: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn enum_close_proc(hwnd: HWND, _lparam: LPARAM) -> BOOL {
        let target = CLOSE_TARGET_PID.load(Ordering::SeqCst);
        if target != 0 {
            let mut owner = 0u32;
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut owner));
            if owner == target {
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                CLOSE_SENT.store(true, Ordering::SeqCst);
            }
        }
        BOOL(1)
    }

    /// 用「请求 DELETE 权限 + 允许他人读写删」探测这个文件是否真的挡住删除。
    /// 与 `delete_to_recycle` / `remove_dir_all` 的共享冲突语义一致：
    /// 只要其他进程打开时未给 `FILE_SHARE_DELETE`，这里就会得到
    /// `ERROR_SHARING_VIOLATION(32)` / `ERROR_LOCK_VIOLATION(33)`，即真正的占用。
    /// 纯权限问题（ERROR_ACCESS_DENIED=5）不当作占用，避免误报。
    pub(super) fn is_delete_blocked(path: &PathBuf) -> bool {
        const DELETE_ACCESS: u32 = 0x0001_0000;
        let wide = to_wide(path);
        unsafe {
            let handle = CreateFileW(
                PCWSTR(wide.as_ptr()),
                DELETE_ACCESS,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            );
            match handle {
                Ok(h) => {
                    let _ = CloseHandle(h);
                    false
                }
                Err(err) => {
                    // windows crate 把 Win32 错误包成 HRESULT_FROM_WIN32(0x8007xxxx)，
                    // 低 16 位才是真实的 Win32 错误码。
                    let raw = err.code().0 as u32;
                    let code = if raw & 0xFFFF_0000 == 0x8007_0000 {
                        raw & 0xFFFF
                    } else {
                        raw
                    };
                    code == 32 || code == 33 // ERROR_SHARING_VIOLATION / ERROR_LOCK_VIOLATION
                }
            }
        }
    }

    /// 检测目标文件/目录的占用者，并精确到「哪个进程占用了哪个文件」。
    pub fn find_lockers_core(paths: &[PathBuf]) -> Result<Vec<LockHolder>, String> {
        let files = collect_files_for_paths(paths);
        // 先找出真正挡住删除的文件，再只对这些文件逐个查询 RM，避免大目录全量查询。
        let blocked: Vec<PathBuf> = files
            .iter()
            .filter(|f| is_delete_blocked(f))
            .take(MAX_REGISTERED_FILES)
            .cloned()
            .collect();
        if blocked.is_empty() {
            // 兜底：内存映射（section）占用不会触发共享冲突，但 RM 能发现。
            // 整批一次会话查询，避免逐文件开大量 RM 会话拖慢失败弹框。
            if files.is_empty() {
                return Ok(Vec::new());
            }
            return Ok(merge_holders(rm_holders_for_files(&files)?));
        }
        let mut rows = Vec::new();
        // 逐文件查询以获得精确的 file → pid 映射；超过上限的文件整批兜底。
        let precise = blocked.len().min(MAX_PRECISE_FILES);
        for file in &blocked[..precise] {
            if let Ok(holders) = rm_holders_for_files(std::slice::from_ref(file)) {
                for mut h in holders {
                    h.locked_files.push(file.to_string_lossy().into_owned());
                    rows.push(h);
                }
            }
        }
        if blocked.len() > precise {
            if let Ok(holders) = rm_holders_for_files(&blocked[precise..]) {
                rows.extend(holders);
            }
        }
        Ok(merge_holders(rows))
    }

    /// 对确认的 PID 关闭进程：先优雅（WM_CLOSE），`force=true` 时强制结束。
    /// `holders` 用于二次核验：系统服务与关键进程永不结束（即使前端误传）。
    /// 返回实际执行了关闭动作的 PID。
    pub fn terminate_pids(pids: &[u32], holders: &[LockHolder], force: bool) -> Vec<u32> {
        let self_pid = std::process::id();
        let mut closed = Vec::new();
        for &pid in pids {
            // 只关闭本次重新核验仍在占用目标路径的进程；不在清单里的 PID 直接跳过，
            // 防止 PID 复用或被前端误传时误杀无关进程。
            let Some(holder) = holders.iter().find(|h| h.pid == pid) else {
                continue;
            };
            if is_protected_pid(pid, self_pid, &holder.app_type) {
                continue;
            }
            if !force {
                // 优雅关闭：向该进程的顶层窗口发送 WM_CLOSE，让程序保存数据。
                // EnumWindows 回调是 extern "system" fn，无法捕获环境，用静态目标 PID 传递。
                CLOSE_TARGET_PID.store(pid, Ordering::SeqCst);
                CLOSE_SENT.store(false, Ordering::SeqCst);
                unsafe {
                    let _ = EnumWindows(Some(enum_close_proc), LPARAM(0));
                }
                if CLOSE_SENT.load(Ordering::SeqCst) {
                    closed.push(pid);
                }
                continue;
            }
            unsafe {
                // 同时申请 QUERY_LIMITED_INFORMATION：下面校验进程启动时间要用。
                let Ok(handle) = OpenProcess(
                    PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                    false,
                    pid,
                ) else {
                    continue;
                };
                // 再次核验句柄有效（GetProcessTimes 成功）后才结束进程，
                // 降低 PID 复用误杀风险。
                let mut creation = FILETIME::default();
                let mut exit = FILETIME::default();
                let mut kernel = FILETIME::default();
                let mut user = FILETIME::default();
                let ok = GetProcessTimes(
                    handle,
                    &mut creation,
                    &mut exit,
                    &mut kernel,
                    &mut user,
                )
                .is_ok();
                if ok && TerminateProcess(handle, 1).is_ok() {
                    closed.push(pid);
                }
                let _ = CloseHandle(handle);
            }
        }
        closed
    }

    /// 确认关闭后，重新检测剩余占用者。
    pub fn release_locks_core(
        paths: &[PathBuf],
        pids: &[u32],
        force: bool,
    ) -> Result<(Vec<u32>, Vec<LockHolder>), String> {
        // 先拿一份当前占用者清单：既用于保护服务/关键进程，也避免关闭已不占用的 PID。
        let holders = find_lockers_core(paths)?;
        let closed = terminate_pids(pids, &holders, force);
        if force {
            std::thread::sleep(std::time::Duration::from_millis(150));
        } else {
            // 给窗口程序一点时间响应 WM_CLOSE 并释放句柄。
            std::thread::sleep(std::time::Duration::from_millis(600));
        }
        let remaining = find_lockers_core(paths)?;
        Ok((closed, remaining))
    }

    /// 强制解除占用（不关闭进程）：远程关闭占用者打开目标文件的句柄。
    /// 只处理普通文件句柄；内存映射占用（无共享冲突但删不掉）返回错误说明。
    pub fn force_unlock_core(paths: &[PathBuf]) -> Result<(u32, Vec<LockHolder>), String> {
        let holders = find_lockers_core(paths)?;
        let files = collect_files_for_paths(paths);
        let blocked: Vec<PathBuf> = files.iter().filter(|f| is_delete_blocked(f)).cloned().collect();
        if holders.is_empty() {
            return if blocked.is_empty() {
                Ok((0, Vec::new()))
            } else {
                Err("no locking process was detected for the blocked file".to_string())
            };
        }
        let self_pid = std::process::id();
        let allowed: HashSet<u32> = holders
            .iter()
            .filter(|h| !is_protected_pid(h.pid, self_pid, &h.app_type))
            .map(|h| h.pid)
            .collect();
        if allowed.is_empty() {
            // 只有受保护进程（自身 / 系统 / 服务）占用，不远程关它们的句柄。
            return Ok((0, holders));
        }
        if blocked.is_empty() {
            return Err(
                "the item is held without an open file handle (it may be memory-mapped)".to_string(),
            );
        }
        let closed = close_handles_for_files(&blocked, &allowed) as u32;
        std::thread::sleep(std::time::Duration::from_millis(150));
        let remaining = find_lockers_core(paths)?;
        if remaining.is_empty() && blocked.iter().any(|f| is_delete_blocked(f)) {
            return Err(
                "the file is still locked after closing handles (it may be memory-mapped)"
                    .to_string(),
            );
        }
        Ok((closed, remaining))
    }
}

#[cfg(not(windows))]
mod win {
    use super::*;
    pub fn find_lockers_core(_paths: &[PathBuf]) -> Result<Vec<LockHolder>, String> {
        Ok(Vec::new())
    }
    pub fn terminate_pids(_pids: &[u32], _holders: &[LockHolder], _force: bool) -> Vec<u32> {
        Vec::new()
    }
    pub fn release_locks_core(
        _paths: &[PathBuf],
        _pids: &[u32],
        _force: bool,
    ) -> Result<(Vec<u32>, Vec<LockHolder>), String> {
        Ok((Vec::new(), Vec::new()))
    }
    pub fn force_unlock_core(_paths: &[PathBuf]) -> Result<(u32, Vec<LockHolder>), String> {
        Ok((0, Vec::new()))
    }
}

#[tauri::command]
pub async fn file_ops_find_lockers(paths: Vec<String>) -> LockersResult {
    match tauri::async_runtime::spawn_blocking(move || {
        let pb: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        match win::find_lockers_core(&pb) {
            Ok(holders) => LockersResult {
                ok: true,
                holders,
                error: None,
            },
            Err(error) => LockersResult {
                ok: false,
                holders: Vec::new(),
                error: Some(error),
            },
        }
    })
    .await
    {
        Ok(result) => result,
        Err(error) => LockersResult {
            ok: false,
            holders: Vec::new(),
            error: Some(format!("file_ops_find_lockers worker failed: {error}")),
        },
    }
}

#[tauri::command]
pub async fn file_ops_release_locks(
    paths: Vec<String>,
    pids: Vec<u32>,
    force: bool,
) -> ReleaseLocksResult {
    match tauri::async_runtime::spawn_blocking(move || {
        let pb: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        match win::release_locks_core(&pb, &pids, force) {
            Ok((closed_pids, remaining)) => ReleaseLocksResult {
                ok: remaining.is_empty(),
                closed_pids,
                remaining,
                error: None,
            },
            Err(error) => ReleaseLocksResult {
                ok: false,
                closed_pids: Vec::new(),
                remaining: Vec::new(),
                error: Some(error),
            },
        }
    })
    .await
    {
        Ok(result) => result,
        Err(error) => ReleaseLocksResult {
            ok: false,
            closed_pids: Vec::new(),
            remaining: Vec::new(),
            error: Some(format!("file_ops_release_locks worker failed: {error}")),
        },
    }
}

/// 强制解除占用（不关闭占用程序）：远程关闭占用者打开目标文件的句柄。
/// 仅对普通文件句柄有效；内存映射占用会返回错误说明。
#[tauri::command]
pub async fn file_ops_force_unlock(paths: Vec<String>) -> ForceUnlockResult {
    match tauri::async_runtime::spawn_blocking(move || {
        let pb: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        match win::force_unlock_core(&pb) {
            Ok((closed_handles, remaining)) => ForceUnlockResult {
                ok: remaining.is_empty(),
                closed_handles,
                remaining,
                error: None,
            },
            Err(error) => ForceUnlockResult {
                ok: false,
                closed_handles: 0,
                remaining: Vec::new(),
                error: Some(error),
            },
        }
    })
    .await
    {
        Ok(result) => result,
        Err(error) => ForceUnlockResult {
            ok: false,
            closed_handles: 0,
            remaining: Vec::new(),
            error: Some(format!("file_ops_force_unlock worker failed: {error}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn holder(pid: u32, name: &str, files: &[&str]) -> LockHolder {
        LockHolder {
            pid,
            name: name.to_string(),
            exe_path: String::new(),
            service_short_name: None,
            app_type: "application".to_string(),
            restartable: false,
            locked_files: files.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn merge_holders_deduplicates_files_and_sorts_by_pid() {
        let merged = merge_holders(vec![
            holder(20, "B", &["b.dll", "a.dll"]),
            holder(10, "A", &["a.dll"]),
            holder(20, "B", &["a.dll", "c.dll"]),
        ]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].pid, 10);
        assert_eq!(merged[1].pid, 20);
        assert_eq!(merged[1].locked_files, vec!["a.dll", "b.dll", "c.dll"]);
    }

    #[test]
    fn protected_pid_never_terminated() {
        let self_pid = std::process::id();
        assert!(is_protected_pid(self_pid, self_pid, "application"));
        assert!(is_protected_pid(4, self_pid, "application"));
        assert!(is_protected_pid(999, self_pid, "service"));
        assert!(!is_protected_pid(999, self_pid, "application"));
    }

    #[test]
    fn collect_files_handles_file_and_missing_path() {
        let root = std::env::temp_dir().join(format!("afm-lock-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&root);
        let file = root.join("a.txt");
        let _ = std::fs::write(&file, b"x");
        assert_eq!(collect_files_for_paths(&[file.clone()]), vec![file.clone()]);
        assert!(collect_files_for_paths(&[root.join("does-not-exist")]).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn terminate_pids_skips_pids_not_locking_target() {
        // 不在占用清单里的 PID（哪怕就是自身）绝不能被关闭。
        let self_pid = std::process::id();
        let closed = win::terminate_pids(&[self_pid], &[], false);
        assert!(closed.is_empty());
        let closed = win::terminate_pids(&[self_pid], &[], true);
        assert!(closed.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn find_lockers_detects_process_holding_exclusive_handle() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("afm-lock-excl-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&root);
        let file = root.join("locked.bin");
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .share_mode(0)
            .open(&file)
            .expect("create exclusive handle");
        let holders = win::find_lockers_core(&[file.clone()]).expect("find lockers");
        assert!(
            holders.iter().any(|h| h.pid == std::process::id()
                && h.locked_files.contains(&file.to_string_lossy().into_owned())),
            "expected current process to be reported as holder: {holders:?}"
        );
        drop(handle);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn close_handles_for_files_releases_handle_without_terminating_process() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("afm-lock-force-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&root);
        let file = root.join("held.bin");
        std::fs::write(&file, b"x").expect("write file");
        // share_mode = READ|WRITE，缺 FILE_SHARE_DELETE：与 asar 被占用时完全一致。
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0x3)
            .open(&file)
            .expect("open without delete share");
        assert!(win::is_delete_blocked(&file), "file should block delete");

        let allowed: HashSet<u32> = [std::process::id()].into_iter().collect();
        let closed = win::close_handles_for_files(std::slice::from_ref(&file), &allowed);
        assert_eq!(closed, 1, "expected to close the single file handle");
        // 句柄已在进程内被远程关闭，不能让 File 析构时重复关闭复用的句柄号。
        std::mem::forget(handle);

        assert!(
            !win::is_delete_blocked(&file),
            "delete should no longer be blocked after closing the handle"
        );
        std::fs::remove_file(&file).expect("file should be deletable");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn force_unlock_core_skips_self_held_handle() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("afm-lock-force-self-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&root);
        let file = root.join("self.bin");
        std::fs::write(&file, b"x").expect("write file");
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0x3)
            .open(&file)
            .expect("open without delete share");
        assert!(win::is_delete_blocked(&file));

        let (closed, remaining) = win::force_unlock_core(std::slice::from_ref(&file))
            .expect("force unlock should not error for a self-held file");
        assert_eq!(closed, 0, "self process must never have its handle closed");
        assert!(
            remaining.iter().any(|h| h.pid == std::process::id()),
            "self holder should remain reported: {remaining:?}"
        );
        assert!(win::is_delete_blocked(&file), "file must still be locked");

        drop(handle);
        let _ = std::fs::remove_dir_all(&root);
    }
}
