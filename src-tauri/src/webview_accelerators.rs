// SPDX-License-Identifier: GPL-3.0-or-later
//! WebView2 browser accelerator keys: disabled at the source.
//!
//! With `AreBrowserAcceleratorKeysEnabled` left at its TRUE default, WebView2
//! consumes browser-family chords before the page can act on them: Ctrl+F/F3
//! open the WebView find bar, Ctrl+P the print dialog, Ctrl+R/F5 reload the
//! webview, Ctrl+Plus/Minus zoom (and the zoom factor persists in the WebView2
//! profile), F12/Ctrl+Shift+C open DevTools. Any chord the app does not bind
//! then leaks into that browser UI (the Ctrl+F find-bar bug).
//!
//! Tauri 2 exposes no config for this: `tauri.conf.json` cannot express wry's
//! `WebViewBuilderExtWindows::with_browser_accelerator_keys`, and no browser
//! argument maps to it. The only root switch is the COM setting
//! `ICoreWebView2Settings3::AreBrowserAcceleratorKeysEnabled` (same call wry
//! itself makes when the builder flag is used). Disabling it routes the keys
//! to the DOM, where the shortcut registry binds what it wants (Ctrl+F →
//! folder search, Ctrl+R → refresh) and debug builds re-wire F12 /
//! Ctrl+Shift+I through the `open_devtools` command (see AppShell.vue).
//! Movement/text-editing keys (Ctrl+C/X/V/A/Z, Home/End/PgUp/PgDn) are not
//! affected by this setting.

#![cfg(windows)]

use tauri::{AppHandle, Manager, Runtime};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2Settings3,
};
use windows_core::Interface;

/// Disable WebView2's browser accelerator keys on the main webview.
/// Non-fatal: an old WebView2 runtime without settings3 simply keeps defaults.
pub fn disable_browser_accelerator_keys<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let result = window.with_webview(|webview| {
        // SAFETY: COM pointers owned by the still-alive WebView2 controller.
        let outcome = unsafe { disable_via_settings(webview.controller()) };
        if let Err(err) = outcome {
            eprintln!("disable WebView2 browser accelerator keys failed: {err}");
        }
    });
    if let Err(err) = result {
        eprintln!("disable_browser_accelerator_keys dispatch failed: {err}");
    }
}

unsafe fn disable_via_settings(
    controller: ICoreWebView2Controller,
) -> windows_core::Result<()> {
    let core = controller.CoreWebView2()?;
    let settings = core.Settings()?;
    let settings3 = settings.cast::<ICoreWebView2Settings3>()?;
    settings3.SetAreBrowserAcceleratorKeysEnabled(false)?;
    Ok(())
}
