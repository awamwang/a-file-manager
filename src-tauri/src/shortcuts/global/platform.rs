// SPDX-License-Identifier: GPL-3.0-or-later
//! OS-facing glue for global shortcuts: platform kind, Wayland detection,
//! foreground probe, window activation and macOS system-reserved enumeration.
//!
//! Business logic lives in `mod.rs`; everything OS-specific that touches a
//! window, a native API or an environment variable is isolated here so the
//! coordinator can be unit-tested with a fake backend and fake events.

use serde::Serialize;
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
use super::macos_symbolic;

/// Platform buckets that change global-shortcut behaviour.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlatformKind {
    Windows,
    MacOs,
    LinuxX11,
    LinuxWayland,
}

/// Pure Wayland detection: Linux only, based on session environment.
///
/// `XDG_SESSION_TYPE=wayland` or (when the session type is unknown) a
/// non-empty `WAYLAND_DISPLAY` means native global hotkeys are unavailable:
/// `global-hotkey` only implements X11 `XGrabKey`, and XWayland does not let
/// an app grab keys globally across native Wayland clients.
#[allow(dead_code)]
pub fn session_is_wayland(
    xdg_session_type: Option<&str>,
    wayland_display: Option<&str>,
) -> bool {
    let session = xdg_session_type.unwrap_or("").trim();
    if session.eq_ignore_ascii_case("wayland") {
        return true;
    }
    if session.is_empty() && !wayland_display.unwrap_or("").trim().is_empty() {
        return true;
    }
    false
}

impl PlatformKind {
    pub fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(windows)]
        {
            Self::Windows
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let session_type = std::env::var("XDG_SESSION_TYPE").ok();
            let wayland_display = std::env::var("WAYLAND_DISPLAY").ok();
            if session_is_wayland(session_type.as_deref(), wayland_display.as_deref()) {
                Self::LinuxWayland
            } else {
                Self::LinuxX11
            }
        }
        #[cfg(not(any(windows, unix)))]
        {
            Self::LinuxX11
        }
    }

    pub fn supports_global_shortcuts(self) -> bool {
        !matches!(self, Self::LinuxWayland)
    }

    pub fn requires_press_test(self) -> bool {
        matches!(self, Self::MacOs)
    }
}

/// Window raise + app activation. The Windows path reuses the tray reveal
/// helper (AttachThreadInput + SetForegroundWindow + transient topmost); on
/// macOS the helper additionally unhides and activates the NSApplication.
pub fn activate_to_foreground(app: &AppHandle) {
    crate::system_tray::show_main_window(app);
}

/// macOS: bring the application itself (not just the window) to the front.
/// Called from `system_tray::show_main_window` so tray reveals, second-instance
/// wake-ups and global-hotkey triggers all share the same activation path.
#[cfg(target_os = "macos")]
pub fn macos_activate_app() {
    use objc2::MainThreadMarker;
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
    // NSApplication 的 selector 是 `unhide:`（带 sender 参数）；此前直接发无参
    // `unhide` 会触发 ObjC unrecognized selector 异常，跨 extern "C" 边界变成
    // `panic in a function that cannot unwind` 并 SIGABRT（0.6.0/0.6.1 启动崩溃）。
    app.unhide(None);
    app.activateIgnoringOtherApps(true);
}

/// `(is_foreground, window_visible)` for the main window.
pub fn foreground_state(app: &AppHandle) -> (bool, bool) {
    let Some(window) = app.get_webview_window("main") else {
        return (false, false);
    };
    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    let visible = visible && !minimized;

    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        if let Some(mtm) = MainThreadMarker::new() {
            let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            let active = app.isActive();
            return (active && visible, visible);
        }
        (window.is_focused().unwrap_or(false) && visible, visible)
    }
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsIconic};
        let Ok(hwnd) = window.hwnd() else {
            return (false, visible);
        };
        let foreground = unsafe {
            let fg = GetForegroundWindow();
            fg == hwnd && !IsIconic(hwnd).as_bool()
        };
        (foreground && visible, visible)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        (window.is_focused().unwrap_or(false) && visible, visible)
    }
    #[cfg(not(any(windows, unix, target_os = "macos")))]
    {
        (false, visible)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemReservedResult {
    pub chords: Vec<crate::shortcuts::ShortcutChord>,
    /// "symbolic" when macOS enumerated the live system symbolic hotkeys,
    /// "static" when the dynamic read failed and the frontend should fall back
    /// to its built-in reserved table.
    pub source: String,
}

/// System-reserved combinations for this platform.
///
/// macOS: best-effort `CopySymbolicHotKeys` enumeration; any failure (symbol
/// missing, non-zero OSStatus, empty/invalid payload) degrades to an empty
/// static list, leaving the frontend's static reserved table as the primary
/// gate. Other platforms return the static source (frontend table).
pub fn system_reserved() -> SystemReservedResult {
    #[cfg(target_os = "macos")]
    {
        if let Some(entries) = macos_symbolic::read_symbolic_hotkeys() {
            let chords = macos_symbolic::parse_symbolic_hotkeys(&entries);
            if !chords.is_empty() {
                return SystemReservedResult {
                    chords,
                    source: "symbolic".to_string(),
                };
            }
        }
    }
    SystemReservedResult {
        chords: Vec::new(),
        source: "static".to_string(),
    }
}
