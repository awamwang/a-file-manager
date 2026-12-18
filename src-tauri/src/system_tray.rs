// SPDX-License-Identifier: GPL-3.0-or-later
//! System tray for restore-after-autostart-hide (AIA-60).
//! Single tray icon per process: replace-by-id on setup, destroy on exit (HMR-safe).
//! AIA-272: startup reveal gate — main window starts hidden; frontend shows after paint
//! unless launched autostart-hidden (tray restore only).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};

const TRAY_ID: &str = "main";
/// ADR 0035 §6：托盘常驻「检查更新」项。发现新版时只换标题（见 [`set_update_menu_state`]）。
const UPDATE_MENU_ID: &str = "check_update";
const UPDATE_MENU_IDLE_TEXT: &str = "Check for updates";

/// Compile-time AFM icon (same asset as `tauri.conf.json` / `npx tauri icon` output).
/// Prefer this over `default_window_icon()` so tray/taskbar do not keep a stale PE embed.
const APP_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

/// Keeps the tray handle alive for the process lifetime (dropping it can remove the icon).
/// Pinned to the default Wry runtime so managed state matches `AppHandle` at `run` time.
pub struct TrayState(pub Mutex<Option<TrayIcon>>);

/// Handle to the tray's update entry, so the label can follow update availability
/// without rebuilding the icon (a rebuild makes the shell icon flicker).
pub struct UpdateTrayItem(pub Mutex<Option<MenuItem<tauri::Wry>>>);

/// One-shot gate: frontend may reveal the main window after first paint (AIA-272).
/// `false` when OS login autostart + `core.launchAtStartupHidden` — stay in tray.
pub struct StartupReveal {
    should_reveal: AtomicBool,
}

impl StartupReveal {
    pub fn new(should_reveal: bool) -> Self {
        Self {
            should_reveal: AtomicBool::new(should_reveal),
        }
    }
}

/// Consume the startup reveal token. Returns true once; subsequent calls are false.
#[tauri::command]
pub fn afm_startup_should_reveal(state: State<'_, StartupReveal>) -> bool {
    state.should_reveal.swap(false, Ordering::SeqCst)
}

/// Load the bundled AFM app icon for tray + window (taskbar) use.
pub fn load_app_icon(app: &AppHandle) -> Option<Image<'_>> {
    match Image::from_bytes(APP_ICON_PNG) {
        Ok(icon) => Some(icon),
        Err(err) => {
            eprintln!("bundled app icon decode failed ({err}); falling back to default_window_icon");
            app.default_window_icon().cloned()
        }
    }
}

fn build_tray_menu(
    app: &AppHandle,
    update_item: &MenuItem<tauri::Wry>,
) -> tauri::Result<Menu<tauri::Wry>> {
    let version = app.package_info().version.to_string();
    let name = app.package_info().name.to_string();
    let title = format!("{name} – v{version}");

    let title_item = MenuItem::with_id(app, "title", &title, false, None::<&str>)?;
    let show_item = MenuItem::with_id(app, "show_main_window", "Open window", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &title_item,
            &PredefinedMenuItem::separator(app)?,
            &show_item,
            // 更新项紧跟在「打开窗口」下面：它是唯一一个「点了会改变应用版本」的动作，
            // 放在退出按钮旁边容易误触。
            update_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )
}

/// Drop any existing `main` tray then create one. Prevents stacked icons on re-setup / HMR.
pub fn setup_system_tray(app: &AppHandle) -> tauri::Result<()> {
    destroy_system_tray(app);

    let version = app.package_info().version.to_string();
    let name = app.package_info().name.to_string();
    let tooltip = format!("{name} – v{version}");
    let update_item = MenuItem::with_id(
        app,
        UPDATE_MENU_ID,
        UPDATE_MENU_IDLE_TEXT,
        true,
        None::<&str>,
    )?;
    let menu = build_tray_menu(app, &update_item)?;
    let Some(icon) = load_app_icon(app) else {
        eprintln!("system tray skipped: no app icon available");
        return Ok(());
    };

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(&tooltip)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            on_system_tray_event(tray.app_handle(), event);
        })
        .build(app)?;

    if let Some(state) = app.try_state::<TrayState>() {
        *state.0.lock().expect("tray state lock") = Some(tray);
    } else {
        app.manage(TrayState(Mutex::new(Some(tray))));
    }
    if let Some(state) = app.try_state::<UpdateTrayItem>() {
        *state.0.lock().expect("update tray item lock") = Some(update_item);
    } else {
        app.manage(UpdateTrayItem(Mutex::new(Some(update_item))));
    }

    Ok(())
}

/// Point the tray update entry at (or away from) a runnable version.
///
/// `Some(version)` when a newer version is known; `None` resets it to the idle
/// label. No-op before the tray exists, so the check command stays callable in
/// tests / headless runs and never fails the update check itself.
pub fn set_update_menu_state(app: &AppHandle, available_version: Option<&str>) {
    let Some(state) = app.try_state::<UpdateTrayItem>() else {
        return;
    };
    let Ok(guard) = state.0.lock() else {
        return;
    };
    let Some(item) = guard.as_ref() else {
        return;
    };
    let text = match available_version {
        Some(version) => format!("Update to v{version}"),
        None => UPDATE_MENU_IDLE_TEXT.to_string(),
    };
    let _ = item.set_text(text);
}

/// Remove the tray icon from the shell (call on process exit / before recreate).
pub fn destroy_system_tray(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
    }
    if let Some(state) = app.try_state::<UpdateTrayItem>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
}

pub fn on_system_tray_event(app: &AppHandle, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
    } = event
    {
        focus_main_window(app);
    }
}

pub fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    match event.id().as_ref() {
        "show_main_window" => show_main_window(app),
        // 托盘点「检查更新 / 更新到 vX」：先把窗口叫到前台，再让前端查一次并跳到关于页。
        // 真正的检查与确认框都在前端（那里才有 i18n 与 notes 展示）。
        UPDATE_MENU_ID => {
            show_main_window(app);
            let _ = app.emit(crate::app_update::UPDATE_TRAY_CHECK_EVENT, ());
        }
        "quit" => {
            destroy_system_tray(app);
            app.exit(0);
        }
        _ => {}
    }
}

/// AIA-272 + FIL-72: show the main window and *activate* it from the host.
///
/// On a fresh install the process is launched by the NSIS installer and WebView2
/// cold-start takes seconds. By the time the frontend reveals the window the
/// process has lost Windows' startup foreground allowance, so a plain
/// `set_focus()` is refused: the maximized window appears but stays behind the
/// shell until the user clicks the taskbar icon again. Attaching to the current
/// foreground thread, with a transient topmost toggle as fallback, makes the
/// reveal land in the foreground. FIL-47 forbids raising *other* apps during
/// drag — this only ever raises our own main window.
///
/// The transient `HWND_TOPMOST` raise must never stick: the naive paired
/// `SetWindowPos(HWND_NOTOPMOST)` could lose a cold-start race and leave the
/// window always-on-top with zero trace (user-observed). The downgrade is now
/// verified against `WS_EX_TOPMOST`, retried, and logged — see
/// [`clear_transient_topmost`].
#[cfg(windows)]
fn force_main_window_foreground(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId,
        SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE,
        SWP_SHOWWINDOW,
    };

    unsafe {
        let fg = GetForegroundWindow();
        let fg_tid = GetWindowThreadProcessId(fg, None);
        let our_tid = GetCurrentThreadId();
        let attached = fg_tid != 0
            && fg_tid != our_tid
            && AttachThreadInput(our_tid, fg_tid, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if GetForegroundWindow() != hwnd {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            clear_transient_topmost(hwnd, flags);
            let _ = SetForegroundWindow(hwnd);
        }
        if attached {
            let _ = AttachThreadInput(our_tid, fg_tid, false);
        }
    }
}

/// Undo the transient `HWND_TOPMOST` raise from [`force_main_window_foreground`].
///
/// Fires `SetWindowPos(HWND_NOTOPMOST)` then *verifies* `WS_EX_TOPMOST` actually
/// cleared via `GWL_EXSTYLE` — a blind one-shot downgrade that lost a cold
/// WebView2 / focus race pinned the main window above everything until exit.
/// Retries give the window manager time to settle; `eprintln!` keeps a trace if
/// the pin refuses to clear. Returns true once the window is confirmed
/// non-topmost.
#[cfg(windows)]
fn clear_transient_topmost(
    hwnd: windows::Win32::Foundation::HWND,
    flags: windows::Win32::UI::WindowsAndMessaging::SET_WINDOW_POS_FLAGS,
) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, WS_EX_TOPMOST,
    };

    for attempt in 0..4u32 {
        let (pinned, sleep_ms) = unsafe {
            let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
            let style = GetWindowLongW(hwnd, GWL_EXSTYLE);
            (
                style == 0 || ((style as u32) & WS_EX_TOPMOST.0) != 0,
                10 * u64::from(attempt + 1),
            )
        };
        if !pinned {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(sleep_ms));
    }
    eprintln!(
        "force_main_window_foreground: TOPMOST downgrade refused; main window stays always-on-top"
    );
    false
}

/// Startup reveal (FIL-72): one atomic host-side show + foreground raise.
#[tauri::command]
pub fn afm_reveal_main_window(app: AppHandle) {
    show_main_window(&app);
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        crate::drag_focus::begin_forced_activation();
        // macOS: unhide + activate the NSApplication itself; show/set_focus
        // only orders the window and does not make a background app active
        // (required when a global hotkey fires from another app).
        #[cfg(target_os = "macos")]
        crate::shortcuts::global::platform::macos_activate_app();
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        #[cfg(windows)]
        if let Ok(hwnd) = window.hwnd() {
            force_main_window_foreground(hwnd);
        }
    }
}

pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        show_main_window(app);
    }
}

/// Hide main window (tray-only). Startup uses `visible: false` + reveal gate (AIA-272);
/// close-to-tray currently calls `Window.hide` from the frontend.
#[allow(dead_code)]
pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

/// Named event used to wake the primary instance when a second process starts
/// (taskbar pinned launch, "reopen file", …) while the main window is hidden.
#[cfg(windows)]
const INSTANCE_SHOW_EVENT: windows::core::PCWSTR =
    windows::core::w!("Local\\com.a-file-manager.app.show");

/// Called by a second process that failed to acquire the single-instance lock:
/// signal the primary instance to reveal its (possibly hidden) main window.
#[cfg(windows)]
pub fn signal_existing_instance() -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenEventW, SetEvent, EVENT_MODIFY_STATE};

    unsafe {
        match OpenEventW(EVENT_MODIFY_STATE, false, INSTANCE_SHOW_EVENT) {
            Ok(handle) => {
                let signaled = SetEvent(handle).is_ok();
                let _ = CloseHandle(handle);
                signaled
            }
            Err(err) => {
                eprintln!("signal existing instance failed ({err}); exiting");
                false
            }
        }
    }
}

#[cfg(not(windows))]
pub fn signal_existing_instance() -> bool {
    false
}

/// Primary instance: watch [`INSTANCE_SHOW_EVENT`] in the background and reveal
/// the main window whenever a second process signals it. The event handle is
/// intentionally kept open for the process lifetime (same as the mutex).
#[cfg(windows)]
pub fn spawn_second_instance_listener(app: AppHandle) {
    use windows::Win32::Foundation::{WAIT_OBJECT_0, WAIT_EVENT};
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};

    std::thread::Builder::new()
        .name("afm-second-instance".into())
        .spawn(move || {
            // Create the event inside the thread: HANDLE is not `Send`, and the
            // thread outlives everything else in the process anyway.
            let Ok(handle) = (unsafe { CreateEventW(None, false, false, INSTANCE_SHOW_EVENT) })
            else {
                eprintln!("second-instance event create failed; taskbar relaunch will not reveal");
                return;
            };
            loop {
                let wait: WAIT_EVENT = unsafe { WaitForSingleObject(handle, INFINITE) };
                if wait != WAIT_OBJECT_0 {
                    break;
                }
                let main_app = app.clone();
                let _ = app.run_on_main_thread(move || show_main_window(&main_app));
            }
        })
        .ok();
}

#[cfg(not(windows))]
pub fn spawn_second_instance_listener(_app: AppHandle) {}

/// Named mutex so a second GUI process does not stack another tray icon.
/// Returns false when another AFM instance already holds the lock.
#[cfg(windows)]
pub fn try_acquire_single_instance_lock() -> bool {
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    // Keep the mutex handle for process lifetime (leaked on purpose).
    static mut HOLD: Option<windows::Win32::Foundation::HANDLE> = None;

    unsafe {
        match CreateMutexW(None, true, w!("Local\\com.a-file-manager.app.single")) {
            Ok(handle) => {
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    let _ = CloseHandle(handle);
                    false
                } else {
                    HOLD = Some(handle);
                    true
                }
            }
            Err(err) => {
                eprintln!("single-instance mutex failed ({err}); continuing");
                true
            }
        }
    }
}

#[cfg(not(windows))]
pub fn try_acquire_single_instance_lock() -> bool {
    true
}
