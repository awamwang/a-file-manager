// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows adapter. Semantics are identical to the pre-port code: native `\`,
//! drive letters / UNC, case-insensitive comparison, HKCU Run, Win32 icons.

use super::{
    has_uri_scheme, ClipboardProvider, GlobalSearchEngine, LaunchTarget, Platform,
    PlatformCapabilities, PreviewProvider, RgbaIcon, SearchProbe, SearchQueryResult,
    volume_kind_ejectable, TerminalLaunchError, TrashProvider, Volume, VolumeInfo, VolumeKind,
    VolumeSpace, WindowChrome,
};
use std::ffi::c_void;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use windows::{
    core::HSTRING,
    Win32::Foundation::SIZE,
    Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
    },
    Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED},
    Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK,
        SIIGBF_INCACHEONLY, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY,
    },
};

pub struct WindowsPlatform;

/// uv 管理的 CPython 3.12。官方随包 wheel 钉在 cp312，PATH 上的裸 `python`
/// 经常是更新的 3.14，必须把这份解释器放进候选列表。
fn uv_python_312() -> Option<String> {
    static CACHED: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    CACHED
        .get_or_init(|| {
            if let Some(uv) = crate::win_process::resolve_on_path("uv") {
                let output = crate::win_process::command(&uv)
                    .args(["python", "find", "3.12"])
                    .output()
                    .ok();
                if let Some(output) = output {
                    if output.status.success() {
                        let found = String::from_utf8_lossy(&output.stdout).trim().to_string();
                        if Path::new(&found).is_file() {
                            return Some(found);
                        }
                    }
                }
            }
            let mut roots = Vec::new();
            if let Ok(dir) = std::env::var("UV_PYTHON_INSTALL_DIR") {
                roots.push(PathBuf::from(dir));
            }
            if let Ok(dir) = std::env::var("LOCALAPPDATA") {
                roots.push(PathBuf::from(dir).join("uv").join("python"));
            }
            for root in roots {
                let Ok(entries) = std::fs::read_dir(&root) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let name = entry.file_name();
                    let name = name.to_string_lossy();
                    if name.starts_with("cpython-3.12-") {
                        let exe = entry.path().join("python.exe");
                        if exe.is_file() {
                            return Some(exe.to_string_lossy().into_owned());
                        }
                    }
                }
            }
            None
        })
        .clone()
}

/// COM is thread-apartment scoped; do not CoUninitialize (the host may own it).
fn ensure_com_sta() {
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
}

fn hbitmap_to_rgba(hbitmap: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let mut bmp: BITMAP = std::mem::zeroed();
        if GetObjectW(
            hbitmap.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some((&raw mut bmp).cast::<c_void>()),
        ) == 0
        {
            let _ = DeleteObject(hbitmap.into());
            return None;
        }

        let width = bmp.bmWidth.max(0) as u32;
        let height = bmp.bmHeight.max(0) as u32;
        if width == 0 || height == 0 {
            let _ = DeleteObject(hbitmap.into());
            return None;
        }

        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = bmp.bmWidth;
        bi.bmiHeader.biHeight = -bmp.bmHeight;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB.0;

        let mut pixels_bgra = vec![0u8; (width * height * 4) as usize];
        let hdc = CreateCompatibleDC(None);
        if hdc.is_invalid() {
            let _ = DeleteObject(hbitmap.into());
            return None;
        }
        let lines = GetDIBits(
            hdc,
            hbitmap,
            0,
            height,
            Some(pixels_bgra.as_mut_ptr().cast::<c_void>()),
            &mut bi,
            DIB_RGB_COLORS,
        );
        let _ = DeleteDC(hdc);
        let _ = DeleteObject(hbitmap.into());
        if lines == 0 {
            return None;
        }

        for chunk in pixels_bgra.chunks_exact_mut(4) {
            chunk.swap(0, 2);
        }
        Some((width, height, pixels_bgra))
    }
}

impl Platform for WindowsPlatform {
    fn id(&self) -> &'static str {
        "windows"
    }

    fn primary_modifier(&self) -> &'static str {
        "ctrl"
    }

    fn path_separator(&self) -> char {
        '\\'
    }

    fn case_insensitive_paths(&self) -> bool {
        true
    }

    fn home_dir(&self) -> Option<PathBuf> {
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .or_else(|| directories::UserDirs::new().map(|d| d.home_dir().to_path_buf()))
    }

    fn to_native_fs_path(&self, path: &str) -> String {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let bytes = trimmed.as_bytes();
        let is_drive = bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes.len() == 2 || bytes[2] == b'/' || bytes[2] == b'\\');
        let is_unc = trimmed.starts_with("\\\\") || trimmed.starts_with("//");
        if is_drive || is_unc {
            let mut native = trimmed.replace('/', "\\");
            if native.len() == 3
                && native.as_bytes()[0].is_ascii_alphabetic()
                && native.as_bytes()[1] == b':'
                && native.as_bytes()[2] == b'\\'
            {
                return native;
            }
            while native.ends_with('\\') && native.len() > 3 {
                native.pop();
            }
            return native;
        }
        if has_uri_scheme(trimmed) {
            return trimmed.trim_end_matches('/').to_string();
        }
        let mut native = trimmed.replace('/', "\\");
        while native.ends_with('\\') {
            native.pop();
        }
        native
    }

    fn normalize_for_comparison(&self, path: &str) -> String {
        self.to_native_fs_path(path).to_ascii_lowercase()
    }

    fn capabilities(&self) -> PlatformCapabilities {
        let mut caps = PlatformCapabilities::neutral(
            self.id(),
            self.primary_modifier(),
            self.path_separator(),
        );
        caps.case_insensitive_paths = self.case_insensitive_paths();
        caps.shell_icons = true;
        caps.system_thumbnails = true;
        caps.native_open_with_dialog = true;
        caps.native_context_menu = true;
        caps.os_shell_verb = true;
        caps.registry_autostart = true;
        caps.single_instance = true;
        // Provider-backed bits (trash / clipboard / search) come from the
        // registered providers, not hand-written booleans (7.24).
        caps.apply_provider_capabilities(self);
        caps.global_search_engine = "everything".to_string();
        caps.quick_look_preview = true;
        caps.peek_preview = true;
        caps.ole_drag_out = true;
        caps.hidden_file_attributes = true;
        caps.drive_letters = true;
        caps.volume_list = true; // volumes() enumerates the drive-letter bitmap
        caps.volume_eject = true; // ADR 0045: CM_Request_Device_Eject on removable volumes
        caps.system_tray = true;
        caps.webview2_required = true;
        // Windows exposes a synchronous ConsentStore pre-check for the
        // microphone and the managed feed publishes native .exe sidecars.
        caps.microphone_permission_precheck = true;
        caps.sidecar_native_artifacts = true;
        caps
    }

    fn trash_provider(&self) -> Option<&dyn TrashProvider> {
        Some(&super::NATIVE_TRASH)
    }

    fn clipboard_provider(&self) -> Option<&dyn ClipboardProvider> {
        Some(&super::NATIVE_CLIPBOARD)
    }

    fn preview_provider(&self) -> Option<&dyn PreviewProvider> {
        // The Windows bridge talks to resident QuickLook via a named pipe and
        // spawns Peek itself; there is no single host-owned preview process.
        None
    }

    /// Moved verbatim from `navigator::places::list_drives` (7.16): the
    /// `GetLogicalDrives` bitmap avoids stat-ing offline mapped drives.
    fn volumes(&self) -> Result<Vec<Volume>, String> {
        use windows::Win32::Storage::FileSystem::GetLogicalDrives;

        let mask = unsafe { GetLogicalDrives() };
        let mut drives = Vec::new();
        for i in 0..26u32 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = ((b'A' + i as u8) as char).to_string();
            let path = format!("{letter}:\\");
            let kind = drive_kind_for_root(&path);
            let present = match kind {
                VolumeKind::Remote | VolumeKind::Cdrom | VolumeKind::Ramdisk => true,
                _ => Path::new(&path).is_dir(),
            };
            if !present {
                continue;
            }
            let label = match kind {
                VolumeKind::Fixed | VolumeKind::Removable => volume_label_for_root(&path),
                _ => String::new(),
            };
            drives.push(Volume {
                letter,
                path,
                label,
                kind,
            });
        }
        Ok(drives)
    }

    /// ADR 0026: live computers from the Shell Network folder (WS-Discovery),
    /// the same source Explorer's 网络 pane reads. Delegates to the module-level
    /// `network_computers` COM helper.
    fn network_computers(&self) -> Vec<String> {
        network_computers()
    }

    /// Moved verbatim from `navigator::disk_space` (7.16).
    fn volume_space(&self, path: &str) -> Result<VolumeSpace, String> {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

        let root = volume_root(path).ok_or_else(|| "Path has no volume root".to_string())?;
        let wide: Vec<u16> = std::ffi::OsStr::new(&root)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_available = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide.as_ptr()),
                Some(&mut free_available),
                Some(&mut total),
                Some(&mut total_free),
            )
            .map_err(|err| format!("GetDiskFreeSpaceExW failed: {err}"))?;
        }
        Ok(VolumeSpace {
            path: root,
            free_bytes: free_available,
            total_bytes: total,
        })
    }

    /// ADR 0045: filesystem + recyclability + ejectability of a volume root.
    fn volume_info(&self, path: &str) -> Result<VolumeInfo, String> {
        let root = volume_root(path).ok_or_else(|| "Path has no volume root".to_string())?;
        if root.starts_with(r"\\") {
            return Ok(VolumeInfo {
                file_system: String::new(),
                supports_recycle_bin: false,
                ejectable: false,
            });
        }
        let fs = filesystem_name_for_root(&root);
        let kind = drive_kind_for_root(&root);
        Ok(VolumeInfo {
            file_system: fs.clone(),
            supports_recycle_bin: filesystem_supports_recycle_bin(
                if fs.is_empty() { None } else { Some(&fs) },
            ),
            ejectable: volume_kind_ejectable(&kind),
        })
    }

    /// ADR 0045: safely eject a removable/CDROM volume. Maps the drive root to
    /// its physical disk `DEVINST` via `IOCTL_STORAGE_GET_DEVICE_NUMBER` +
    /// SetupAPI, then calls `CM_Request_Device_EjectW`. System API result is
    /// authoritative: a veto (outstanding open, busy app) is returned verbatim
    /// as a human-readable reason, never force-unmounted.
    fn eject_volume(&self, path: &str) -> Result<(), String> {
        let root = volume_root(path).ok_or_else(|| "Path has no volume root".to_string())?;
        if root.starts_with(r"\\") {
            return Err("Network volumes cannot be ejected".to_string());
        }
        let kind = drive_kind_for_root(&root);
        if !volume_kind_ejectable(&kind) {
            return Err("Only removable volumes and CD drives can be ejected".to_string());
        }
        eject_volume_win(&root)
    }

    fn is_hidden(&self, _name: &str, metadata: &Metadata) -> bool {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 2;
        metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
    }

    fn window_chrome(&self) -> WindowChrome {
        WindowChrome::FluentSelfDrawn
    }

    /// Moved from `terminal/mod.rs` (7.20): all five presets are returned so
    /// the Settings / context menu can still show unavailable rows.
    fn terminal_targets(&self) -> Vec<LaunchTarget> {
        TERMINAL_DEFS
            .iter()
            .map(|(id, name)| LaunchTarget {
                id: (*id).to_string(),
                name: (*name).to_string(),
                resolved_path: resolve_terminal_exe(id).map(|p| p.to_string_lossy().into_owned()),
                supports_elevation: true,
            })
            .collect()
    }

    /// Moved from `ide_launch/mod.rs` (7.20).
    fn ide_targets(&self) -> Vec<LaunchTarget> {
        IDE_DEFS
            .iter()
            .map(|(id, name, _)| LaunchTarget {
                id: (*id).to_string(),
                name: (*name).to_string(),
                resolved_path: resolve_auto(id).map(|p| p.to_string_lossy().into_owned()),
                supports_elevation: false,
            })
            .collect()
    }

    fn configured_launch_target(&self, id: &str, path: &str) -> Option<LaunchTarget> {
        let trimmed = path.trim();
        if trimmed.is_empty() || !Path::new(trimmed).is_file() {
            return None;
        }
        Some(LaunchTarget {
            id: id.to_string(),
            name: ide_name(id),
            resolved_path: Some(trimmed.to_string()),
            supports_elevation: false,
        })
    }

    fn launch_terminal(
        &self,
        target: &LaunchTarget,
        dir: &Path,
        elevated: bool,
    ) -> Result<(), TerminalLaunchError> {
        let exe = target
            .resolved_path
            .as_ref()
            .map(PathBuf::from)
            .ok_or_else(|| {
                TerminalLaunchError::Failed(format!("Terminal not available: {}", target.id))
            })?;
        let dir_str = dir.to_string_lossy().replace('/', "\\");
        let args = terminal_args(&target.id, &dir_str);
        // Terminal UIs must remain visible — do not apply CREATE_NO_WINDOW here.
        let launched = if elevated {
            match spawn_elevated(&exe, &args, dir) {
                ElevateOutcome::Launched => true,
                ElevateOutcome::Cancelled => return Err(TerminalLaunchError::Cancelled),
                ElevateOutcome::Failed => false,
            }
        } else {
            std::process::Command::new(&exe)
                .args(&args)
                .current_dir(dir)
                .spawn()
                .is_ok()
        };
        if launched {
            Ok(())
        } else {
            Err(TerminalLaunchError::Failed(format!(
                "Could not launch {} for {}",
                target.name,
                dir.display()
            )))
        }
    }

    fn launch_ide(
        &self,
        target: &LaunchTarget,
        path: &Path,
        extra_args: &[String],
    ) -> Result<(), String> {
        let exe = target
            .resolved_path
            .as_ref()
            .ok_or_else(|| format!("IDE not found: {}", target.id))?;
        // .cmd/.bat shims (code.cmd, cursor.cmd, …) are console hosts — hide them.
        // Project-specific flags precede the target path (`prog [flags] <path>`).
        let mut cmd = crate::win_process::command(exe);
        cmd.args(extra_args);
        cmd.arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("Failed to launch IDE: {err}"))
    }

    fn kill_process_tree(&self, pid: u32) {
        // `/T` kills descendants too; CREATE_NO_WINDOW keeps the console hidden.
        let _ = crate::win_process::command("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    fn python_command(&self) -> &'static str {
        "python"
    }

    fn python_commands(&self) -> Vec<String> {
        // GUI 启动时 PATH 里的裸 `python` 可能是 3.14，而官方包随包 wheel 钉在
        // cp312。候选里显式纳入 uv 管理的 3.12 与 `python3.12`，由按包解析器挑选。
        let mut list = Vec::new();
        if let Some(found) = uv_python_312() {
            list.push(found);
        }
        list.push("python3.12".to_string());
        list.push(self.python_command().to_string());
        list
    }

    fn node_command(&self) -> &'static str {
        // Windows installers put node.exe on PATH; CREATE_NO_WINDOW is applied
        // by the shared spawn helper in tool_runtime::sidecar.
        "node"
    }

    fn make_executable(&self, _path: &Path, _mode: Option<u32>) -> Result<(), String> {
        // Windows has no execute bit; PE artifacts need no chmod.
        Ok(())
    }

    fn file_icon(&self, path: &Path, size: u16) -> Result<RgbaIcon, String> {
        ensure_com_sta();
        let icon = file_icon_provider::get_file_icon(path, size)
            .map_err(|err| format!("shell icon failed: {err:?}"))?;
        Ok(RgbaIcon {
            width: icon.width,
            height: icon.height,
            pixels: icon.pixels,
        })
    }

    /// Prefer Explorer's thumbnail cache / installed handlers (AIA-143), then
    /// let callers fall back to `file_icon`. Never self-decode file bytes.
    fn system_thumbnail(&self, path: &Path, size: u16) -> Result<RgbaIcon, String> {
        let hstring = HSTRING::from(path.as_os_str());
        let edge = i32::from(size);
        let sz = SIZE { cx: edge, cy: edge };

        unsafe {
            ensure_com_sta();
            let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&hstring, None)
                .map_err(|err| format!("SHCreateItemFromParsingName: {err}"))?;
            let attempts = [
                SIIGBF_INCACHEONLY | SIIGBF_THUMBNAILONLY | SIIGBF_RESIZETOFIT,
                SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK | SIIGBF_RESIZETOFIT,
            ];
            let mut last_err = String::from("no thumbnail");
            for flags in attempts {
                match factory.GetImage(sz, flags) {
                    Ok(hbmp) => {
                        if let Some((w, h, pixels)) = hbitmap_to_rgba(hbmp) {
                            return Ok(RgbaIcon {
                                width: w,
                                height: h,
                                pixels,
                            });
                        }
                        last_err = "HBITMAP convert failed".into();
                    }
                    Err(err) => last_err = format!("GetImage: {err}"),
                }
            }
            Err(last_err)
        }
    }

    fn global_search_engine(&self) -> GlobalSearchEngine {
        // Everything IPC stays in `discovery/everything_ipc.rs`; this adapter
        // only declares the choice, it does not implement a second index.
        GlobalSearchEngine::EverythingIpc
    }

    fn probe_global_search(&self) -> SearchProbe {
        SearchProbe {
            available: true,
            detail: "Everything IPC backend (see discovery::everything_ipc)".to_string(),
        }
    }

    fn global_search(
        &self,
        _query: &str,
        _max_results: u32,
        _offset: u32,
    ) -> Result<SearchQueryResult, String> {
        Err(
            "Windows global search goes through Everything IPC, not the platform adapter"
                .to_string(),
        )
    }
}

/// 7.20: moved verbatim from `terminal/mod.rs` / `ide_launch/mod.rs`. No new
/// Windows behaviour — the business modules now only map neutral targets.
const TERMINAL_DEFS: &[(&str, &str)] = &[
    ("wt", "Windows Terminal"),
    ("powershell", "Windows PowerShell"),
    ("pwsh", "PowerShell"),
    ("cmd", "Command Prompt"),
    ("gitbash", "Git Bash"),
];

/// Preset IDE/Agent launchers. Candidates mirror Sigma-style discovery:
/// PATH shims first, then per-user Local\Programs, then Program Files.
/// Qoder CN also accepts Coder CN / Corder CN install-folder spellings.
const IDE_DEFS: &[(&str, &str, &[&str])] = &[
    (
        "vscode",
        "Visual Studio Code",
        &[
            "code.cmd",
            "code",
            r"C:\Users\{user}\AppData\Local\Programs\Microsoft VS Code\Code.exe",
            r"C:\Program Files\Microsoft VS Code\Code.exe",
        ],
    ),
    (
        "cursor",
        "Cursor",
        &[
            "cursor.cmd",
            "cursor",
            r"C:\Users\{user}\AppData\Local\Programs\cursor\Cursor.exe",
            r"C:\Program Files\Cursor\Cursor.exe",
        ],
    ),
    (
        "trae",
        "Trae",
        &[
            "trae.cmd",
            "trae",
            r"C:\Users\{user}\AppData\Local\Programs\Trae\Trae.exe",
            r"C:\Program Files\Trae\Trae.exe",
        ],
    ),
    (
        "qoder",
        "Qoder CN",
        &[
            "qoder.cmd",
            "qoder",
            "coder.cmd",
            "corder.cmd",
            r"C:\Users\{user}\AppData\Local\Programs\Qoder CN\Qoder CN.exe",
            r"C:\Users\{user}\AppData\Local\Programs\Coder CN\Coder CN.exe",
            r"C:\Users\{user}\AppData\Local\Programs\Corder CN\Corder CN.exe",
            r"C:\Users\{user}\AppData\Local\Programs\Qoder\Qoder.exe",
            r"C:\Program Files\Qoder CN\Qoder CN.exe",
            r"C:\Program Files\Coder CN\Coder CN.exe",
            r"C:\Program Files\Corder CN\Corder CN.exe",
        ],
    ),
    (
        // QwenWork installs into a versioned folder (C:\Program Files\QwenWorkCN\<ver>/);
        // the candidate list only covers an optional PATH shim. The version scan in
        // `resolve_auto` handles the real per-version executable.
        "qwenwork",
        "QwenWork",
        &["qwenwork.cmd", "qwenwork"],
    ),
    (
        "sublime",
        "Sublime Text",
        &[
            "subl",
            r"C:\Users\{user}\AppData\Local\Programs\Sublime Text\sublime_text.exe",
            r"C:\Program Files\Sublime Text\sublime_text.exe",
        ],
    ),
    (
        "notepadpp",
        "Notepad++",
        &[
            "notepad++",
            r"C:\Program Files\Notepad++\notepad++.exe",
            r"C:\Program Files (x86)\Notepad++\notepad++.exe",
        ],
    ),
    (
        "windsurf",
        "Windsurf",
        &[
            "windsurf.cmd",
            "windsurf",
            r"C:\Users\{user}\AppData\Local\Programs\Windsurf\Windsurf.exe",
            r"C:\Program Files\Windsurf\Windsurf.exe",
        ],
    ),
    (
        // Toolbox/standalone layouts are versioned; `resolve_jetbrains_exe`
        // scans them. Candidates only cover the optional PATH shim.
        "idea",
        "IntelliJ IDEA",
        &["idea"],
    ),
    (
        "pycharm",
        "PyCharm",
        &["pycharm"],
    ),
    (
        "webstorm",
        "WebStorm",
        &["webstorm"],
    ),
    (
        // 7zFM.exe is the GUI file manager that browses/extracts archives;
        // 7z.exe is a console tool and never a good "open with" target.
        "sevenzip",
        "7-Zip File Manager",
        &[
            "7zFM",
            r"C:\Program Files\7-Zip\7zFM.exe",
            r"C:\Program Files (x86)\7-Zip\7zFM.exe",
        ],
    ),
    (
        "chrome",
        "Google Chrome",
        &[
            "chrome",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Users\{user}\AppData\Local\Google\Chrome\Application\chrome.exe",
        ],
    ),
    (
        "edge",
        "Microsoft Edge",
        &[
            "msedge",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ],
    ),
    (
        "vlc",
        "VLC media player",
        &[
            "vlc",
            r"C:\Program Files\VideoLAN\VLC\vlc.exe",
            r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe",
        ],
    ),
];

fn ide_name(id: &str) -> String {
    IDE_DEFS
        .iter()
        .find(|(ide_id, _, _)| *ide_id == id)
        .map(|(_, name, _)| (*name).to_string())
        .unwrap_or_else(|| id.to_string())
}

fn expand_user(path: &str) -> String {
    if let Ok(user) = std::env::var("USERNAME") {
        return path.replace("{user}", &user);
    }
    path.to_string()
}

/// PATH lookup without spawning where.exe (avoids console flashes on GUI builds).
fn resolve_candidate(candidate: &str) -> Option<PathBuf> {
    let expanded = expand_user(candidate);
    crate::win_process::resolve_on_path(&expanded)
}

fn resolve_terminal_exe(id: &str) -> Option<PathBuf> {
    match id {
        "wt" => resolve_candidate("wt.exe").or_else(|| resolve_candidate("wt")),
        "powershell" => resolve_candidate("powershell.exe"),
        "pwsh" => resolve_candidate("pwsh.exe").or_else(|| {
            resolve_candidate(r"C:\Program Files\PowerShell\7\pwsh.exe")
                .or_else(|| resolve_candidate(r"C:\Program Files\PowerShell\7-preview\pwsh.exe"))
        }),
        "cmd" => resolve_candidate("cmd.exe"),
        "gitbash" => [
            r"C:\Program Files\Git\git-bash.exe",
            r"C:\Program Files (x86)\Git\git-bash.exe",
            r"C:\Users\{user}\AppData\Local\Programs\Git\git-bash.exe",
        ]
        .into_iter()
        .find_map(resolve_candidate),
        _ => None,
    }
}

fn resolve_auto(id: &str) -> Option<PathBuf> {
    let def = IDE_DEFS.iter().find(|(ide_id, _, _)| *ide_id == id)?;
    let from_candidates = def.2.iter().find_map(|candidate| resolve_candidate(candidate));
    if id == "qwenwork" {
        // Prefer an explicit PATH shim, else the newest versioned install.
        return from_candidates.or_else(resolve_qwenwork_exe);
    }
    if matches!(id, "idea" | "pycharm" | "webstorm") {
        // Prefer an explicit PATH shim, else the newest Toolbox/standalone install.
        return from_candidates.or_else(|| resolve_jetbrains_exe(id));
    }
    from_candidates
}

/// QwenWork install root — `C:\Program Files\QwenWorkCN` (or the relocated
/// `PROGRAMFILES` sibling). The optional override lets a non-default install be
/// discovered without a configured path.
fn qwenwork_install_base() -> Option<PathBuf> {
    let base = match std::env::var("PROGRAMFILES") {
        Ok(root) if !root.trim().is_empty() => PathBuf::from(root).join("QwenWorkCN"),
        _ => PathBuf::from(r"C:\Program Files\QwenWorkCN"),
    };
    if base.is_dir() {
        Some(base)
    } else {
        None
    }
}

/// Resolve the executable used to LAUNCH QwenWork with a path argument.
///
/// QwenWork uses an NSIS + `updater.cfg` versioned layout:
/// `…\QwenWorkCN\Launcher.exe` reads `updater.cfg` (`currentVersion`,
/// `appExecutableName`) and starts the current version's `QwenWorkCN.exe`.
/// We launch the version-stable `Launcher.exe`, NOT the versioned app exe
/// directly: an already-running Electron instance forwards a second process's
/// argv over its single-instance IPC, so the versioned exe only appears to work
/// when the app is already open and does nothing on a cold start. `Launcher.exe`
/// is the supported entry that bootstraps a new instance either way and still
/// passes the folder/file path through. Falls back to the highest-versioned
/// `QwenWorkCN.exe` only when no Launcher is present.
fn resolve_qwenwork_exe() -> Option<PathBuf> {
    let base = qwenwork_install_base()?;
    let launcher = base.join("Launcher.exe");
    if launcher.is_file() {
        return Some(launcher);
    }
    newest_versioned_exe(&base, Path::new("QwenWorkCN.exe"))
}

/// Per-SKU JetBrains discovery data: Toolbox app folder names (2.x full
/// product names first, 1.x uppercase codes last — first hit wins, so the
/// Professional/Ultimate edition is preferred when several are installed)
/// and the launcher stem (`idea` → `bin\idea64.exe`).
struct JetBrainsSku {
    id: &'static str,
    stem: &'static str,
    toolbox_dirs: &'static [&'static str],
}

const JETBRAINS_SKUS: &[JetBrainsSku] = &[
    JetBrainsSku {
        id: "idea",
        stem: "idea",
        toolbox_dirs: &[
            "IntelliJ IDEA Ultimate",
            "IntelliJ IDEA Community",
            "IDEA-U",
            "IDEA-C",
        ],
    },
    JetBrainsSku {
        id: "pycharm",
        stem: "pycharm",
        toolbox_dirs: &["PyCharm Professional", "PyCharm Community", "PYCHARM-P", "PYCHARM-C"],
    },
    JetBrainsSku {
        id: "webstorm",
        stem: "webstorm",
        toolbox_dirs: &["WebStorm", "WEBSTORM"],
    },
];

/// Resolve a JetBrains IDE: newest Toolbox-managed install, else the newest
/// standalone install.
///
/// Toolbox layout (1.x and 2.x):
/// `%LOCALAPPDATA%\JetBrains\Toolbox\apps\<app>\ch-0\<version>\bin\<stem>64.exe`.
/// Standalone layout: `<ProgramFiles>\JetBrains\<Product <ver>>\bin\<stem>64.exe`
/// — the `bin\<stem>64.exe` existence check alone discriminates products, so
/// sibling products in the same root never shadow each other.
fn resolve_jetbrains_exe(id: &str) -> Option<PathBuf> {
    let sku = JETBRAINS_SKUS.iter().find(|sku| sku.id == id)?;
    let rel_exe = Path::new("bin").join(format!("{}64.exe", sku.stem));
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let apps = PathBuf::from(local).join(r"JetBrains\Toolbox\apps");
        for app_dir in sku.toolbox_dirs {
            let channel_dir = apps.join(app_dir).join("ch-0");
            if let Some(exe) = newest_versioned_exe(&channel_dir, &rel_exe) {
                return Some(exe);
            }
        }
    }
    let standalone_root = match std::env::var("PROGRAMFILES") {
        Ok(root) if !root.trim().is_empty() => PathBuf::from(root).join("JetBrains"),
        _ => PathBuf::from(r"C:\Program Files\JetBrains"),
    };
    newest_versioned_exe(&standalone_root, &rel_exe)
}

/// Pick the highest-versioned child directory of `base` (folder names compared
/// via [`parse_version_key`]) that contains `rel_exe`. Shared by the QwenWork
/// fallback and the JetBrains Toolbox/standalone scans.
fn newest_versioned_exe(base: &Path, rel_exe: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(base).ok()?;
    let mut best: Option<(Vec<u64>, PathBuf)> = None;
    for entry in entries.flatten() {
        let dir = entry.path();
        let exe = dir.join(rel_exe);
        if !exe.is_file() {
            continue;
        }
        let folder = dir.file_name()?.to_string_lossy().to_string();
        let version = parse_version_key(&folder);
        let better = match &best {
            Some((current, _)) => version > *current,
            None => true,
        };
        if better {
            best = Some((version, exe));
        }
    }
    best.map(|(_, exe)| exe)
}

/// Turn a release folder name like `2.1.0-26111315` into a comparable numeric
/// key `[2, 1, 0, 26111315]`. Non-numeric segments are skipped; a longer key
/// with equal prefix sorts higher (`2.1.0-26111315` > `2.1.0`).
fn parse_version_key(raw: &str) -> Vec<u64> {
    raw.split(|c| c == '.' || c == '-' || c == '_')
        .filter_map(|token| token.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse::<u64>().ok())
        .collect()
}

fn terminal_args(terminal_id: &str, dir_str: &str) -> Vec<String> {
    match terminal_id {
        "wt" => vec!["-d".into(), dir_str.into()],
        "powershell" | "pwsh" => vec![
            "-NoExit".into(),
            "-Command".into(),
            format!(
                "Set-Location -LiteralPath '{}'",
                dir_str.replace('\'', "''")
            ),
        ],
        "cmd" => vec!["/K".into(), format!("cd /d {dir_str}")],
        "gitbash" => vec![format!("--cd={dir_str}")],
        _ => Vec::new(),
    }
}

/// `spawn_elevated` 的三种结局：成功 / 用户在 UAC 弹窗取消 / 失败。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ElevateOutcome {
    Launched,
    Cancelled,
    Failed,
}

fn spawn_elevated(exe: &Path, args: &[String], dir: &Path) -> ElevateOutcome {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{GetLastError, ERROR_CANCELLED};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb: Vec<u16> = OsStr::new("runas")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let file: Vec<u16> = exe
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // lpParameters 引号规则：参数内的 `"` 翻倍转义；含空格/引号的参数整体加引号。
    let params_owned = args
        .iter()
        .map(|a| {
            let escaped = a.replace('"', "\"\"");
            if escaped.contains(' ') || escaped.contains('"') {
                format!("\"{escaped}\"")
            } else {
                escaped
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    let params: Vec<u16> = OsStr::new(&params_owned)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dir_wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let mut sei: SHELLEXECUTEINFOW = std::mem::zeroed();
        sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        sei.lpVerb = PCWSTR(verb.as_ptr());
        sei.lpFile = PCWSTR(file.as_ptr());
        sei.lpParameters = PCWSTR(params.as_ptr());
        sei.lpDirectory = PCWSTR(dir_wide.as_ptr());
        sei.nShow = SW_SHOWNORMAL.0;
        // 不传 SEE_MASK_NOCLOSEPROCESS：返回的 hProcess 无人关闭，只会泄漏句柄。
        if ShellExecuteExW(&mut sei).is_ok() {
            return ElevateOutcome::Launched;
        }
        // runas 被拒绝时 GetLastError() == ERROR_CANCELLED（用户点了“否”）。
        if GetLastError() == ERROR_CANCELLED {
            ElevateOutcome::Cancelled
        } else {
            ElevateOutcome::Failed
        }
    }
}

fn drive_kind_for_root(path: &str) -> VolumeKind {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;

    // Win32 DRIVE_* constants (avoid extra Cargo feature for WindowsProgramming).
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;
    const DRIVE_CDROM: u32 = 5;
    const DRIVE_RAMDISK: u32 = 6;

    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    match unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) } {
        DRIVE_REMOVABLE => VolumeKind::Removable,
        DRIVE_FIXED => VolumeKind::Fixed,
        DRIVE_REMOTE => VolumeKind::Remote,
        DRIVE_CDROM => VolumeKind::Cdrom,
        DRIVE_RAMDISK => VolumeKind::Ramdisk,
        _ => VolumeKind::Unknown,
    }
}

fn volume_label_for_root(path: &str) -> String {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetVolumeInformationW;

    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut name = [0u16; 64];
    let ok = unsafe {
        GetVolumeInformationW(
            PCWSTR(wide.as_ptr()),
            Some(&mut name),
            None,
            None,
            None,
            None,
        )
    };
    if ok.is_err() {
        return String::new();
    }
    let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
    String::from_utf16_lossy(&name[..end]).trim().to_string()
}

/// DEL-003: only NTFS exposes a per-drive Recycle Bin on Windows. FAT32 / exFAT
/// volumes (common on USB) have none, so `trash::delete` there erases the file
/// outright with no confirmation. Kept pure over the file-system name so it is
/// cargo-testable without mounting a real FAT volume; an unknown name defers to
/// `trash::delete`'s own best effort.
pub(crate) fn filesystem_supports_recycle_bin(file_system_name: Option<&str>) -> bool {
    match file_system_name {
        Some(fs) => fs.eq_ignore_ascii_case("NTFS"),
        None => true,
    }
}

/// Read the volume file-system name for a local root such as `C:\`; empty on
/// failure. Shared by DEL-003 recyclability and ADR 0045 volume info.
fn filesystem_name_for_root(root: &str) -> String {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetVolumeInformationW;

    let wide: Vec<u16> = std::ffi::OsStr::new(root)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut fs_name = [0u16; 32];
    let ok = unsafe {
        GetVolumeInformationW(
            PCWSTR(wide.as_ptr()),
            None,
            None,
            None,
            None,
            Some(&mut fs_name),
        )
    };
    if ok.is_err() {
        return String::new();
    }
    let end = fs_name.iter().position(|&c| c == 0).unwrap_or(fs_name.len());
    String::from_utf16_lossy(&fs_name[..end]).trim().to_string()
}

/// Read the volume file-system name for `path` and fold it into the
/// recyclability decision. `path` is expected to be a non-UNC local path (the
/// platform entry filters UNC before calling here).
pub(crate) fn volume_supports_recycle_bin(path: &str) -> bool {
    let Some(root) = volume_root(path) else {
        return filesystem_supports_recycle_bin(None);
    };
    let fs = filesystem_name_for_root(&root);
    filesystem_supports_recycle_bin(if fs.is_empty() { None } else { Some(&fs) })
}

/// Map a PNP_VETO_TYPE to a human-readable reason. Pure over the integer value
/// so it is cargo-testable without a real USB device (ADR 0045 / ADR 0025).
fn veto_reason(veto: i32) -> &'static str {
    match veto {
        1 => "Legacy device vetoed ejection",
        2 => "Device is still closing",
        3 => "A Windows app is using the device",
        4 => "A Windows service is using the device",
        5 => "The device has an open handle",
        6 => "The device itself vetoed ejection",
        7 => "The device driver vetoed ejection",
        8 => "Illegal device request",
        9 => "Insufficient power to eject",
        10 => "Device cannot be disabled",
        11 => "Legacy driver vetoed ejection",
        12 => "Insufficient rights to eject",
        13 => "Device was already removed",
        _ => "Windows refused to eject the device",
    }
}

fn storage_device_number(handle: windows::Win32::Foundation::HANDLE) -> Option<(u32, u32)> {
    use windows::Win32::System::Ioctl::{IOCTL_STORAGE_GET_DEVICE_NUMBER, STORAGE_DEVICE_NUMBER};
    let mut number = STORAGE_DEVICE_NUMBER::default();
    let mut returned = 0u32;
    let ok = unsafe {
        windows::Win32::System::IO::DeviceIoControl(
            handle,
            IOCTL_STORAGE_GET_DEVICE_NUMBER,
            None,
            0,
            Some(&mut number as *mut _ as *mut std::ffi::c_void),
            std::mem::size_of::<STORAGE_DEVICE_NUMBER>() as u32,
            Some(&mut returned),
            None,
        )
    };
    (ok.is_ok() && returned >= std::mem::size_of::<STORAGE_DEVICE_NUMBER>() as u32)
        .then_some((number.DeviceType, number.DeviceNumber))
}

/// Resolve a drive root (`X:\`) to the physical disk `DEVINST` by matching
/// `STORAGE_DEVICE_NUMBER` against SetupAPI's `GUID_DEVINTERFACE_DISK` set.
fn devinst_for_root(root: &str) -> Result<u32, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW,
        SetupDiGetDeviceInterfaceDetailW, SP_DEVICE_INTERFACE_DATA, SP_DEVINFO_DATA,
        DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
    };
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows::Win32::System::Ioctl::GUID_DEVINTERFACE_DISK;

    let dos_device = format!(r"\\.\{}", root.trim_end_matches('\\'));
    let wide: Vec<u16> = std::ffi::OsStr::new(&dos_device)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let vol_handle = unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            GENERIC_READ.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
            None,
        )
    }
    .map_err(|err| format!("Cannot open {dos_device}: {err}"))?;
    let target = storage_device_number(vol_handle);
    unsafe { let _ = CloseHandle(vol_handle); }
    let Some(target) = target else {
        return Err("Volume has no storage device number".to_string());
    };

    let set = unsafe {
        SetupDiGetClassDevsW(
            Some(&GUID_DEVINTERFACE_DISK),
            None,
            None,
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        )
    }
    .map_err(|err| format!("SetupDiGetClassDevsW failed: {err}"))?;

    let mut found = Err("No matching storage device found for volume".to_string());
    let mut index = 0u32;
    loop {
        let mut iface = SP_DEVICE_INTERFACE_DATA {
            cbSize: std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32,
            ..Default::default()
        };
        if unsafe { SetupDiEnumDeviceInterfaces(set, None, &GUID_DEVINTERFACE_DISK, index, &mut iface) }.is_err() {
            break;
        }
        index += 1;
        let mut required = 0u32;
        let _ = unsafe {
            SetupDiGetDeviceInterfaceDetailW(set, &iface, None, 0, Some(&mut required), None)
        };
        if required == 0 {
            continue;
        }
        let mut buf = vec![0u8; required as usize];
        let detail = buf.as_mut_ptr() as *mut windows::Win32::Devices::DeviceAndDriverInstallation::SP_DEVICE_INTERFACE_DETAIL_DATA_W;
        // cbSize is the size of the fixed header, not the variable-length path.
        unsafe {
            (*detail).cbSize = std::mem::size_of::<
                windows::Win32::Devices::DeviceAndDriverInstallation::SP_DEVICE_INTERFACE_DETAIL_DATA_W,
            >() as u32;
        }
        let mut dev_info = SP_DEVINFO_DATA {
            cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        if unsafe {
            SetupDiGetDeviceInterfaceDetailW(
                set,
                &iface,
                Some(detail),
                required,
                None,
                Some(&mut dev_info),
            )
        }
        .is_err()
        {
            continue;
        }
        let path_len = (required as usize)
            .saturating_sub(std::mem::offset_of!(
                windows::Win32::Devices::DeviceAndDriverInstallation::SP_DEVICE_INTERFACE_DETAIL_DATA_W,
                DevicePath
            ))
            / 2;
        let device_path = unsafe {
            std::slice::from_raw_parts((*detail).DevicePath.as_ptr(), path_len)
        };
        let path_str = String::from_utf16_lossy(device_path);
        let path_wide: Vec<u16> = path_str.encode_utf16().chain(std::iter::once(0)).collect();
        let disk_handle: HANDLE = unsafe {
            CreateFileW(
                PCWSTR(path_wide.as_ptr()),
                GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .unwrap_or_default();
        if !disk_handle.is_invalid() {
            if storage_device_number(disk_handle) == Some(target) {
                found = Ok(dev_info.DevInst);
            }
            unsafe { let _ = CloseHandle(disk_handle); }
        }
        if found.is_ok() {
            break;
        }
    }
    unsafe { let _ = SetupDiDestroyDeviceInfoList(set); }
    found
}

fn eject_volume_win(root: &str) -> Result<(), String> {
    use windows::Win32::Devices::DeviceAndDriverInstallation::{
        CM_Request_Device_EjectW, PNP_VETO_TYPE, CR_SUCCESS,
    };

    let devinst = devinst_for_root(root)?;
    let mut veto = PNP_VETO_TYPE(0);
    let mut veto_name = [0u16; 256];
    let code = unsafe {
        CM_Request_Device_EjectW(
            devinst,
            Some(&mut veto),
            Some(&mut veto_name),
            0,
        )
    };
    if code == CR_SUCCESS {
        return Ok(());
    }
    let end = veto_name.iter().position(|&c| c == 0).unwrap_or(veto_name.len());
    let name = String::from_utf16_lossy(&veto_name[..end]).trim().to_string();
    let reason = veto_reason(veto.0);
    Err(if name.is_empty() {
        format!("{reason} (code {})", code.0)
    } else {
        format!("{reason}: {name} (code {})", code.0)
    })
}

fn volume_root(path: &str) -> Option<String> {
    let trimmed = path.trim().replace('/', "\\");
    if trimmed.starts_with("\\\\") {
        let parts: Vec<&str> = trimmed.trim_start_matches('\\').split('\\').collect();
        if parts.len() >= 2 {
            return Some(format!(r"\\{}\{}\", parts[0], parts[1]));
        }
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        let letter = trimmed.chars().next()?.to_ascii_uppercase();
        return Some(format!(r"{letter}:\"));
    }
    None
}

/// Enumerate live computers from the Shell **Network** folder
/// (`FOLDERID_NetworkFolder`, populated by WS-Discovery / Function Discovery —
/// the same source Windows Explorer's 网络 pane reads). This replaces the legacy
/// SMB1 `net view` browser, which is disabled by default on Win10/11 and hangs
/// (ADR 0026). Returns bare server names (no `\\` prefix); empty on any failure.
pub(crate) fn network_computers() -> Vec<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
    use windows::Win32::UI::Shell::{
        SHBindToObject, SHCONTF_FOLDERS, SHCONTF_NONFOLDERS, SHCreateShellItem,
        SHGetKnownFolderIDList, SIGDN_DESKTOPABSOLUTEPARSING, FOLDERID_NetworkFolder, IEnumIDList,
        IShellFolder, KF_FLAG_DEFAULT,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;

    ensure_com_sta();
    let mut servers: Vec<String> = Vec::new();
    unsafe {
        let Ok(root_pidl) =
            SHGetKnownFolderIDList(&FOLDERID_NetworkFolder, KF_FLAG_DEFAULT.0 as u32, None)
        else {
            return servers;
        };
        let folder: IShellFolder = match SHBindToObject(
            None::<&IShellFolder>,
            root_pidl as *const ITEMIDLIST,
            None::<&IBindCtx>,
        ) {
            Ok(folder) => folder,
            Err(_) => {
                CoTaskMemFree(Some(root_pidl as *const _));
                return servers;
            }
        };

        let mut enumerator: Option<IEnumIDList> = None;
        let flags = (SHCONTF_FOLDERS.0 | SHCONTF_NONFOLDERS.0) as u32;
        if folder.EnumObjects(HWND::default(), flags, &mut enumerator).is_err() {
            CoTaskMemFree(Some(root_pidl as *const _));
            return servers;
        }
        let Some(enumerator) = enumerator else {
            CoTaskMemFree(Some(root_pidl as *const _));
            return servers;
        };

        loop {
            let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
            let mut fetched: u32 = 0;
            if enumerator
                .Next(std::slice::from_mut(&mut child), Some(&mut fetched))
                .is_err()
                || fetched == 0
                || child.is_null()
            {
                break;
            }
            if let Ok(item) =
                SHCreateShellItem(None, Some(&folder), child as *const ITEMIDLIST)
            {
                if let Ok(PWSTR(buf)) = item.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING) {
                    if !buf.is_null() {
                        let text = PWSTR(buf).to_string().unwrap_or_default();
                        CoTaskMemFree(Some(buf as *const _));
                        if let Some(rest) = text.strip_prefix(r"\\") {
                            if let Some(server) = rest.split('\\').next() {
                                let server = server.trim();
                                if !server.is_empty() {
                                    servers.push(server.to_string());
                                }
                            }
                        }
                    }
                }
            }
            CoTaskMemFree(Some(child as *const _));
        }
        CoTaskMemFree(Some(root_pidl as *const _));
    }
    servers.sort();
    servers.dedup();
    servers
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 7.2x open-tool expansion: the shared versioned scan must compare
    /// numerically (`2.10.0` > `2.9.0`, not lexicographically) and skip
    /// child dirs without the expected executable.
    #[test]
    fn newest_versioned_exe_prefers_highest_numeric_version() {
        use std::fs;
        use std::time::{SystemTime, UNIX_EPOCH};
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let base = std::env::temp_dir().join(format!("afm-ver-scan-{stamp}"));
        for (folder, with_exe) in [("2.1.0", true), ("2.10.0", true), ("2.9.0", true), ("notes", false)] {
            let dir = base.join(folder);
            fs::create_dir_all(&dir).unwrap();
            if with_exe {
                fs::write(dir.join("app.exe"), b"x").unwrap();
            }
        }
        let best = newest_versioned_exe(&base, Path::new("app.exe")).unwrap();
        assert_eq!(best, base.join("2.10.0").join("app.exe"));
        // No matching child → None, never panic.
        assert_eq!(newest_versioned_exe(&base, Path::new("missing.exe")), None);
        let _ = fs::remove_dir_all(&base);
    }

    /// ADR 0026 host probe (run manually): `cargo test -- --ignored --nocapture
    /// probe_network_computers`. Enumerates the Shell Network folder
    /// (`::{Network}` / WS-Discovery, the same source Explorer's 网络 pane uses)
    /// to confirm it returns the live computers instead of hanging like the
    /// legacy SMB1 `net view` browser.
    #[test]
    #[ignore]
    fn probe_network_computers() {
        println!("network_computers = {:?}", network_computers());
    }

    #[test]
    fn windows_adapter_honours_the_shared_provider_contract() {
        super::super::assert_provider_capability_contract(&WindowsPlatform);
    }

    /// 7.2x open-tool expansion: Windows ships exactly the fifteen presets in
    /// IDE_DEFS order (5 legacy + 10 new). The macOS list and the static gate
    /// (`check-launch-targets.mjs` §3b) pin the other platform.
    #[test]
    fn ide_targets_list_the_fifteen_open_tool_presets() {
        let targets = WindowsPlatform.ide_targets();
        let ids: Vec<_> = targets.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "vscode", "cursor", "trae", "qoder", "qwenwork", "sublime", "notepadpp",
                "windsurf", "idea", "pycharm", "webstorm", "sevenzip", "chrome", "edge", "vlc",
            ]
        );
        assert!(targets.iter().all(|t| !t.supports_elevation));
    }

    #[test]
    fn windows_drive_and_uri() {
        let p = WindowsPlatform;
        assert_eq!(p.to_native_fs_path("G:/Projects/A"), r"G:\Projects\A");
        assert_eq!(p.to_native_fs_path(r"C:\"), r"C:\");
        assert_eq!(p.to_native_fs_path("afm://guide"), "afm://guide");
        assert_eq!(
            p.normalize_for_comparison("g:/projects/a"),
            r"g:\projects\a"
        );
    }

    #[test]
    fn volume_root_drive_and_unc() {
        assert_eq!(
            volume_root(r"C:\Temp\afm-fixture\a").as_deref(),
            Some(r"C:\")
        );
        assert_eq!(
            volume_root(r"\\server\share\folder").as_deref(),
            Some(r"\\server\share\")
        );
        assert_eq!(volume_root("afm://guide"), None);
    }

    #[test]
    fn only_ntfs_recycles() {
        assert!(filesystem_supports_recycle_bin(Some("NTFS")));
        assert!(filesystem_supports_recycle_bin(Some("ntfs")));
    }

    #[test]
    fn fat_and_exfat_do_not_recycle() {
        for fs in ["FAT", "FAT32", "FAT16", "exFAT", "EXFAT", "ReFS"] {
            assert!(
                !filesystem_supports_recycle_bin(Some(fs)),
                "{fs} must not report a recycle bin"
            );
        }
    }

    #[test]
    fn unknown_filesystem_defers_to_trash() {
        assert!(filesystem_supports_recycle_bin(None));
    }

    /// ADR 0045: every PNP veto code maps to a distinct non-empty reason.
    #[test]
    fn eject_veto_codes_map_to_readable_reasons() {
        assert!(veto_reason(5).contains("open handle"));
        assert!(veto_reason(3).contains("app"));
        for code in 0..=13 {
            assert!(!veto_reason(code).is_empty(), "missing veto reason for {code}");
        }
    }
}
