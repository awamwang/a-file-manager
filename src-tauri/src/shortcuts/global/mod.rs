// SPDX-License-Identifier: GPL-3.0-or-later
//! System-wide (OS-level) global shortcut for the Command Panel toggle.
//!
//! Design: `docs/superpowers/specs/2026-12-18-global-shortcut-registration-design.md`.
//!
//! Invariants:
//! - Only `commandPanel.toggle` may be registered globally; one binding max.
//! - Default document is empty (no seeded global shortcuts).
//! - Setting a shortcut is transactional: static validation + a real OS
//!   registration; on macOS a press-once verification must succeed before the
//!   document is written to disk (timeout/cancel rolls back).
//! - Triggering checks whether the app is foreground first; if not, activates
//!   the window before emitting the frontend `triggered` event.
//! - Wayland degrades to `unsupported` (X11 only backend); existing config is
//!   preserved but never registered.
//! - macOS cross-application conflicts cannot be detected through registration
//!   (both apps succeed and both fire); the press-once verification and the UI
//!   copy cover that gap.

pub mod macos_symbolic;
pub mod platform;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

use crate::shortcuts::ShortcutChord;
use platform::{PlatformKind, SystemReservedResult};

pub const GLOBAL_SHORTCUTS_FILE_NAME: &str = "global-shortcuts.json";
pub const GLOBAL_ACTION_ID: &str = "commandPanel.toggle";
pub const GLOBAL_BINDING_ID: &str = "g:commandPanel.toggle";
pub const MAX_GLOBAL_BINDINGS: usize = 1;
pub const VERIFICATION_TIMEOUT_MS: u64 = 15_000;
pub const TRIGGER_DEBOUNCE_MS: u64 = 300;
const MAX_KEY_LEN: usize = 24;
const MAX_CODE_LEN: usize = 25;

pub const EVENT_TRIGGERED: &str = "global-shortcuts://triggered";
pub const EVENT_STATUS: &str = "global-shortcuts://status";
pub const EVENT_VERIFICATION: &str = "global-shortcuts://verification";

fn default_true() -> bool {
    true
}

/* -------------------------------------------------------------------------- *
 * Wire types (camelCase, FE↔BE names pinned by scripts/check-global-shortcuts.mjs)
 * -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutBinding {
    pub id: String,
    pub action_id: String,
    pub chord: ShortcutChord,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutsDocument {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub bindings: Vec<GlobalShortcutBinding>,
}

fn default_version() -> u32 {
    1
}

impl Default for GlobalShortcutsDocument {
    fn default() -> Self {
        Self {
            version: 1,
            bindings: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum GlobalShortcutStatus {
    Active,
    Verifying,
    Conflict,
    Invalid { detail: String },
    Unsupported { detail: String },
    Error { detail: String },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutCapabilities {
    pub supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires_press_test: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutSnapshot {
    pub document: GlobalShortcutsDocument,
    pub statuses: BTreeMap<String, GlobalShortcutStatus>,
    pub capabilities: GlobalShortcutCapabilities,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutVerification {
    pub binding_id: String,
    pub chord: ShortcutChord,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RejectedBinding {
    pub binding_id: String,
    pub state: GlobalShortcutStatus,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum GlobalShortcutApplyResult {
    Applied {
        snapshot: GlobalShortcutSnapshot,
    },
    Rejected {
        snapshot: GlobalShortcutSnapshot,
        rejected: RejectedBinding,
    },
    VerificationRequired {
        snapshot: GlobalShortcutSnapshot,
        verification: GlobalShortcutVerification,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggeredPayload {
    pub binding_id: String,
    pub action_id: String,
    pub activated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerificationPayload {
    pub binding_id: String,
    pub result: String,
    pub snapshot: GlobalShortcutSnapshot,
}

/* -------------------------------------------------------------------------- *
 * Sanitize / persistence
 * -------------------------------------------------------------------------- */

fn normalize_chord(chord: &ShortcutChord) -> ShortcutChord {
    ShortcutChord {
        key: chord.key.trim().to_ascii_lowercase(),
        ctrl: chord.ctrl.filter(|v| *v),
        shift: chord.shift.filter(|v| *v),
        alt: chord.alt.filter(|v| *v),
        meta: chord.meta.filter(|v| *v),
    }
}

fn valid_code(code: &str) -> bool {
    let mut chars = code.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_uppercase() && code.len() <= MAX_CODE_LEN && chars.all(|c| c.is_ascii_alphanumeric())
}

fn chord_equal(a: &ShortcutChord, b: &ShortcutChord) -> bool {
    a.key == b.key
        && a.ctrl.unwrap_or(false) == b.ctrl.unwrap_or(false)
        && a.shift.unwrap_or(false) == b.shift.unwrap_or(false)
        && a.alt.unwrap_or(false) == b.alt.unwrap_or(false)
        && a.meta.unwrap_or(false) == b.meta.unwrap_or(false)
}

/// Keep only search-panel bindings, normalize fields, cap at one binding.
/// Unknown action ids and duplicate chords are dropped (first wins).
pub fn sanitize_document(raw: &GlobalShortcutsDocument) -> GlobalShortcutsDocument {
    let mut bindings: Vec<GlobalShortcutBinding> = Vec::new();
    for binding in &raw.bindings {
        if bindings.len() >= MAX_GLOBAL_BINDINGS {
            break;
        }
        if binding.action_id != GLOBAL_ACTION_ID {
            continue;
        }
        let chord = normalize_chord(&binding.chord);
        if chord.key.is_empty() || chord.key.len() > MAX_KEY_LEN {
            continue;
        }
        if bindings.iter().any(|existing| chord_equal(&existing.chord, &chord)) {
            continue;
        }
        let code = binding
            .code
            .as_deref()
            .map(str::trim)
            .filter(|code| valid_code(code))
            .map(|code| code.to_string());
        bindings.push(GlobalShortcutBinding {
            id: GLOBAL_BINDING_ID.to_string(),
            action_id: GLOBAL_ACTION_ID.to_string(),
            chord,
            code,
            enabled: binding.enabled,
        });
    }
    GlobalShortcutsDocument {
        version: 1,
        bindings,
    }
}

pub fn global_shortcuts_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(GLOBAL_SHORTCUTS_FILE_NAME)
}

/// Missing file means the default empty document (never seeds a binding).
pub fn load_global_shortcuts_from_path(
    config_dir: &Path,
) -> Result<GlobalShortcutsDocument, String> {
    let path = global_shortcuts_file_path(config_dir);
    if !path.exists() {
        return Ok(GlobalShortcutsDocument::default());
    }
    let text = fs::read_to_string(&path)
        .map_err(|err| format!("Failed to read global shortcuts: {err}"))?;
    let document: GlobalShortcutsDocument = serde_json::from_str(&text)
        .map_err(|err| format!("Failed to parse global shortcuts JSON: {err}"))?;
    Ok(sanitize_document(&document))
}

pub fn save_global_shortcuts_to_path(
    config_dir: &Path,
    document: &GlobalShortcutsDocument,
) -> Result<(), String> {
    fs::create_dir_all(config_dir)
        .map_err(|err| format!("Failed to create global shortcuts directory: {err}"))?;
    let text = serde_json::to_string_pretty(document)
        .map_err(|err| format!("Failed to serialize global shortcuts: {err}"))?;
    let path = global_shortcuts_file_path(config_dir);
    fs::write(&path, text).map_err(|err| format!("Failed to write global shortcuts: {err}"))
}

/* -------------------------------------------------------------------------- *
 * Chord → native accelerator mapping (platform-aware)
 * -------------------------------------------------------------------------- */

const CODE_TABLE: &[(&str, Code)] = &[
    ("KeyA", Code::KeyA),
    ("KeyB", Code::KeyB),
    ("KeyC", Code::KeyC),
    ("KeyD", Code::KeyD),
    ("KeyE", Code::KeyE),
    ("KeyF", Code::KeyF),
    ("KeyG", Code::KeyG),
    ("KeyH", Code::KeyH),
    ("KeyI", Code::KeyI),
    ("KeyJ", Code::KeyJ),
    ("KeyK", Code::KeyK),
    ("KeyL", Code::KeyL),
    ("KeyM", Code::KeyM),
    ("KeyN", Code::KeyN),
    ("KeyO", Code::KeyO),
    ("KeyP", Code::KeyP),
    ("KeyQ", Code::KeyQ),
    ("KeyR", Code::KeyR),
    ("KeyS", Code::KeyS),
    ("KeyT", Code::KeyT),
    ("KeyU", Code::KeyU),
    ("KeyV", Code::KeyV),
    ("KeyW", Code::KeyW),
    ("KeyX", Code::KeyX),
    ("KeyY", Code::KeyY),
    ("KeyZ", Code::KeyZ),
    ("Digit0", Code::Digit0),
    ("Digit1", Code::Digit1),
    ("Digit2", Code::Digit2),
    ("Digit3", Code::Digit3),
    ("Digit4", Code::Digit4),
    ("Digit5", Code::Digit5),
    ("Digit6", Code::Digit6),
    ("Digit7", Code::Digit7),
    ("Digit8", Code::Digit8),
    ("Digit9", Code::Digit9),
    ("F1", Code::F1),
    ("F2", Code::F2),
    ("F3", Code::F3),
    ("F4", Code::F4),
    ("F5", Code::F5),
    ("F6", Code::F6),
    ("F7", Code::F7),
    ("F8", Code::F8),
    ("F9", Code::F9),
    ("F10", Code::F10),
    ("F11", Code::F11),
    ("F12", Code::F12),
    ("F13", Code::F13),
    ("F14", Code::F14),
    ("F15", Code::F15),
    ("F16", Code::F16),
    ("F17", Code::F17),
    ("F18", Code::F18),
    ("F19", Code::F19),
    ("F20", Code::F20),
    ("Backquote", Code::Backquote),
    ("Minus", Code::Minus),
    ("Equal", Code::Equal),
    ("BracketLeft", Code::BracketLeft),
    ("BracketRight", Code::BracketRight),
    ("Backslash", Code::Backslash),
    ("Semicolon", Code::Semicolon),
    ("Quote", Code::Quote),
    ("Comma", Code::Comma),
    ("Period", Code::Period),
    ("Slash", Code::Slash),
    ("Space", Code::Space),
    ("Tab", Code::Tab),
    ("Enter", Code::Enter),
    ("Backspace", Code::Backspace),
    ("Delete", Code::Delete),
    ("Escape", Code::Escape),
    ("Insert", Code::Insert),
    ("Home", Code::Home),
    ("End", Code::End),
    ("PageUp", Code::PageUp),
    ("PageDown", Code::PageDown),
    ("ArrowUp", Code::ArrowUp),
    ("ArrowDown", Code::ArrowDown),
    ("ArrowLeft", Code::ArrowLeft),
    ("ArrowRight", Code::ArrowRight),
];

/// Map a W3C `KeyboardEvent.code` (same spelling as `keyboard-types::Code`)
/// to the plugin's physical key enum.
pub fn code_from_w3c(code: &str) -> Option<Code> {
    CODE_TABLE
        .iter()
        .find(|(name, _)| *name == code)
        .map(|(_, value)| *value)
}

/// Fallback when no `code` was recorded: map our lowercase chord key to a
/// physical key. Deliberately omits browser-only / media keys.
pub fn code_from_chord_key(key: &str) -> Option<Code> {
    if key.len() == 1 {
        let ch = key.chars().next()?;
        if ch.is_ascii_lowercase() {
            return code_from_w3c(&format!("Key{}", ch.to_ascii_uppercase()));
        }
        if ch.is_ascii_digit() {
            return code_from_w3c(&format!("Digit{ch}"));
        }
        let named = match ch {
            ',' => "Comma",
            '.' => "Period",
            '/' => "Slash",
            ';' => "Semicolon",
            '\'' => "Quote",
            '[' => "BracketLeft",
            ']' => "BracketRight",
            '\\' => "Backslash",
            '-' => "Minus",
            '=' => "Equal",
            '`' => "Backquote",
            _ => return None,
        };
        return code_from_w3c(named);
    }
    if let Some(rest) = key.strip_prefix('f') {
        if let Ok(number) = rest.parse::<u8>() {
            if (1..=20).contains(&number) {
                return code_from_w3c(&format!("F{number}"));
            }
        }
    }
    let named = match key {
        "space" => "Space",
        "tab" => "Tab",
        "enter" => "Enter",
        "backspace" => "Backspace",
        "delete" => "Delete",
        "escape" => "Escape",
        "insert" => "Insert",
        "home" => "Home",
        "end" => "End",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        "arrowup" => "ArrowUp",
        "arrowdown" => "ArrowDown",
        "arrowleft" => "ArrowLeft",
        "arrowright" => "ArrowRight",
        _ => return None,
    };
    code_from_w3c(named)
}

fn has_primary_modifier(chord: &ShortcutChord) -> bool {
    chord.ctrl.unwrap_or(false) || chord.alt.unwrap_or(false) || chord.meta.unwrap_or(false)
}

/// Build the OS accelerator for a binding. macOS mirrors the frontend
/// `effectiveCtrlMeta`: canonical `ctrl` is ⌘ (SUPER), canonical `meta` is the
/// literal Control key. Windows/X11 keep `ctrl` as Control and `meta` as SUPER.
pub fn accelerator_for(
    binding: &GlobalShortcutBinding,
    platform: PlatformKind,
) -> Result<Shortcut, GlobalShortcutStatus> {
    if binding.action_id != GLOBAL_ACTION_ID {
        return Err(GlobalShortcutStatus::Invalid {
            detail: "notCapable".to_string(),
        });
    }
    let chord = &binding.chord;
    if !has_primary_modifier(chord) {
        return Err(GlobalShortcutStatus::Invalid {
            detail: "modifierRequired".to_string(),
        });
    }
    let mut mods = Modifiers::empty();
    let primary = chord.ctrl.unwrap_or(false);
    let literal_control = chord.meta.unwrap_or(false);
    if platform == PlatformKind::MacOs {
        // ctrl -> ⌘ (SUPER), meta -> Control
        if primary {
            mods |= Modifiers::SUPER;
        }
        if literal_control {
            mods |= Modifiers::CONTROL;
        }
    } else {
        if primary {
            mods |= Modifiers::CONTROL;
        }
        if literal_control {
            mods |= Modifiers::SUPER;
        }
    }
    if chord.shift.unwrap_or(false) {
        mods |= Modifiers::SHIFT;
    }
    if chord.alt.unwrap_or(false) {
        mods |= Modifiers::ALT;
    }
    let code = match binding.code.as_deref().and_then(code_from_w3c) {
        Some(code) => code,
        None => code_from_chord_key(&chord.key).ok_or_else(|| GlobalShortcutStatus::Invalid {
            detail: "unsupportedKey".to_string(),
        })?,
    };
    Ok(Shortcut::new(Some(mods), code))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendError {
    Conflict(String),
    Invalid(String),
    Unsupported,
    Other(String),
}

/// Classify a backend error string across platforms.
pub fn classify_backend_error(platform: PlatformKind, message: &str) -> BackendError {
    let lower = message.to_ascii_lowercase();
    if lower.contains("already registered")
        || lower.contains("alreadyregistered")
        || lower.contains("badaccess")
        || lower.contains("1409")
        || (platform == PlatformKind::MacOs && lower.contains("registereventhotkey failed"))
    {
        return BackendError::Conflict(message.to_string());
    }
    if lower.contains("unknown vkcode")
        || lower.contains("unknown scancode")
        || lower.contains("unrecognizedhotkeycode")
        || lower.contains("parse")
    {
        return BackendError::Invalid(message.to_string());
    }
    if lower.contains("unsupported") || lower.contains("not supported") {
        return BackendError::Unsupported;
    }
    BackendError::Other(message.to_string())
}

pub fn status_for_backend_error(error: BackendError) -> GlobalShortcutStatus {
    match error {
        BackendError::Conflict(_) => GlobalShortcutStatus::Conflict,
        BackendError::Invalid(detail) => GlobalShortcutStatus::Invalid { detail },
        BackendError::Unsupported => GlobalShortcutStatus::Unsupported {
            detail: "notSupported".to_string(),
        },
        BackendError::Other(detail) => GlobalShortcutStatus::Error { detail },
    }
}

/* -------------------------------------------------------------------------- *
 * Backend trait (real plugin backend + test fake)
 * -------------------------------------------------------------------------- */

pub trait HotkeyBackend: Send + Sync {
    fn register(&self, shortcut: Shortcut) -> Result<(), BackendError>;
    fn unregister(&self, shortcut: Shortcut);
}

struct PluginBackend {
    app: AppHandle,
    platform: PlatformKind,
}

impl HotkeyBackend for PluginBackend {
    fn register(&self, shortcut: Shortcut) -> Result<(), BackendError> {
        self.app
            .global_shortcut()
            .register(shortcut)
            .map_err(|err| classify_backend_error(self.platform, &err.to_string()))
    }

    fn unregister(&self, shortcut: Shortcut) {
        let _ = self.app.global_shortcut().unregister(shortcut);
    }
}

/* -------------------------------------------------------------------------- *
 * Event / foreground seam (real Tauri events + test recorder)
 * -------------------------------------------------------------------------- */

pub trait CoordinatorEvents: Send + Sync {
    fn emit_triggered(&self, payload: TriggeredPayload);
    fn emit_verification(&self, payload: VerificationPayload);
    fn emit_status(&self, snapshot: GlobalShortcutSnapshot);
    /// `(is_foreground, window_visible)`
    fn foreground_state(&self) -> (bool, bool);
    fn activate_to_foreground(&self);
}

struct TauriEvents {
    app: AppHandle,
}

impl CoordinatorEvents for TauriEvents {
    fn emit_triggered(&self, payload: TriggeredPayload) {
        let _ = self.app.emit(EVENT_TRIGGERED, payload);
    }

    fn emit_verification(&self, payload: VerificationPayload) {
        let _ = self.app.emit(EVENT_VERIFICATION, payload);
    }

    fn emit_status(&self, snapshot: GlobalShortcutSnapshot) {
        let _ = self.app.emit(EVENT_STATUS, snapshot);
    }

    fn foreground_state(&self) -> (bool, bool) {
        platform::foreground_state(&self.app)
    }

    fn activate_to_foreground(&self) {
        platform::activate_to_foreground(&self.app);
    }
}

/* -------------------------------------------------------------------------- *
 * Trigger decision (pure)
 * -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TriggerPlan {
    Direct,
    ActivateThenOpen,
}

/// Foreground first: only raise/activate when the app is not already in front.
pub fn plan_trigger(is_foreground: bool, window_visible: bool) -> TriggerPlan {
    if is_foreground && window_visible {
        TriggerPlan::Direct
    } else {
        TriggerPlan::ActivateThenOpen
    }
}

/* -------------------------------------------------------------------------- *
 * Coordinator
 * -------------------------------------------------------------------------- */

#[derive(Debug, Clone)]
struct RegisteredShortcut {
    shortcut: Shortcut,
}

#[derive(Debug, Clone)]
struct PendingVerification {
    token: u64,
    candidate: GlobalShortcutsDocument,
    candidate_statuses: BTreeMap<String, GlobalShortcutStatus>,
    previous_document: GlobalShortcutsDocument,
    previous_statuses: BTreeMap<String, GlobalShortcutStatus>,
    previous_registered: BTreeMap<String, RegisteredShortcut>,
    binding_id: String,
    shortcut: Shortcut,
    /// false = manual "test" on an already active binding (no doc change).
    is_new_binding: bool,
}

struct CoordinatorInner {
    document: GlobalShortcutsDocument,
    statuses: BTreeMap<String, GlobalShortcutStatus>,
    registered: BTreeMap<String, RegisteredShortcut>,
    pending: Option<PendingVerification>,
    suspended: bool,
    last_trigger: Option<(u32, u64)>,
    next_token: u64,
}

enum OutEvent {
    Verification(VerificationPayload),
    Status(GlobalShortcutSnapshot),
}

pub struct GlobalShortcutCoordinator {
    backend: Arc<dyn HotkeyBackend>,
    events: Arc<dyn CoordinatorEvents>,
    platform: PlatformKind,
    config_dir: PathBuf,
    inner: Mutex<CoordinatorInner>,
    now_ms: Box<dyn Fn() -> u64 + Send + Sync>,
}

fn system_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl GlobalShortcutCoordinator {
    pub fn new(
        backend: Arc<dyn HotkeyBackend>,
        events: Arc<dyn CoordinatorEvents>,
        platform: PlatformKind,
        config_dir: PathBuf,
    ) -> Self {
        Self {
            backend,
            events,
            platform,
            config_dir,
            inner: Mutex::new(CoordinatorInner {
                document: GlobalShortcutsDocument::default(),
                statuses: BTreeMap::new(),
                registered: BTreeMap::new(),
                pending: None,
                suspended: false,
                last_trigger: None,
                next_token: 0,
            }),
            now_ms: Box::new(system_now_ms),
        }
    }

    /// Load the persisted document (missing file = empty default). No
    /// registration happens here — call `reconcile()` on a worker thread.
    pub fn load_document(&self) -> Result<(), String> {
        let doc = load_global_shortcuts_from_path(&self.config_dir)?;
        let mut inner = self.inner.lock().unwrap();
        inner.document = doc;
        Ok(())
    }

    pub fn capabilities(&self) -> GlobalShortcutCapabilities {
        let supported = self.platform.supports_global_shortcuts();
        GlobalShortcutCapabilities {
            supported,
            reason: if supported {
                None
            } else {
                Some("wayland".to_string())
            },
            requires_press_test: self.platform.requires_press_test().then_some(true),
        }
    }

    fn snapshot_locked(&self, inner: &CoordinatorInner) -> GlobalShortcutSnapshot {
        GlobalShortcutSnapshot {
            document: inner.document.clone(),
            statuses: inner.statuses.clone(),
            capabilities: self.capabilities(),
        }
    }

    pub fn snapshot(&self) -> GlobalShortcutSnapshot {
        let inner = self.inner.lock().unwrap();
        self.snapshot_locked(&inner)
    }

    fn emit_all(&self, events: Vec<OutEvent>) {
        for event in events {
            match event {
                OutEvent::Verification(payload) => self.events.emit_verification(payload),
                OutEvent::Status(snapshot) => self.events.emit_status(snapshot),
            }
        }
    }

    fn unsupported_statuses(&self, document: &GlobalShortcutsDocument) -> BTreeMap<String, GlobalShortcutStatus> {
        let mut statuses = BTreeMap::new();
        if !self.platform.supports_global_shortcuts() {
            for binding in &document.bindings {
                if binding.enabled {
                    statuses.insert(
                        binding.id.clone(),
                        GlobalShortcutStatus::Unsupported {
                            detail: "wayland".to_string(),
                        },
                    );
                }
            }
        }
        statuses
    }

    fn active_statuses(document: &GlobalShortcutsDocument) -> BTreeMap<String, GlobalShortcutStatus> {
        let mut statuses = BTreeMap::new();
        for binding in &document.bindings {
            if binding.enabled {
                statuses.insert(binding.id.clone(), GlobalShortcutStatus::Active);
            }
        }
        statuses
    }

    /// Register every enabled binding from the persisted document that is not
    /// already registered, classifying failures per binding. Does not write
    /// the document and never starts a press-once verification.
    pub fn reconcile(&self) {
        if !self.platform.supports_global_shortcuts() {
            let mut inner = self.inner.lock().unwrap();
            let statuses = self.unsupported_statuses(&inner.document);
            let changed = statuses != inner.statuses;
            inner.statuses = statuses;
            let snapshot = self.snapshot_locked(&inner);
            drop(inner);
            if changed {
                self.events.emit_status(snapshot);
            }
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if inner.suspended || inner.pending.is_some() {
            return;
        }
        let document = inner.document.clone();
        // Unregister anything no longer desired.
        let desired_ids: Vec<String> = document
            .bindings
            .iter()
            .filter(|b| b.enabled)
            .map(|b| b.id.clone())
            .collect();
        let stale: Vec<(String, RegisteredShortcut)> = inner
            .registered
            .iter()
            .filter(|(id, _)| !desired_ids.contains(id))
            .map(|(id, reg)| (id.clone(), reg.clone()))
            .collect();
        for (id, reg) in stale {
            self.backend.unregister(reg.shortcut);
            inner.registered.remove(&id);
        }

        let mut statuses = BTreeMap::new();
        for binding in &document.bindings {
            if !binding.enabled {
                inner.registered.remove(&binding.id);
                continue;
            }
            let existing_matches = inner
                .registered
                .get(&binding.id)
                .map(|reg| match accelerator_for(binding, self.platform) {
                    Ok(shortcut) => shortcut.id() == reg.shortcut.id(),
                    Err(_) => false,
                })
                .unwrap_or(false);
            if existing_matches {
                statuses.insert(binding.id.clone(), GlobalShortcutStatus::Active);
                continue;
            }
            if let Some(old) = inner.registered.remove(&binding.id) {
                self.backend.unregister(old.shortcut);
            }
            match accelerator_for(binding, self.platform) {
                Err(state) => {
                    statuses.insert(binding.id.clone(), state);
                }
                Ok(shortcut) => match self.backend.register(shortcut) {
                    Ok(()) => {
                        inner
                            .registered
                            .insert(binding.id.clone(), RegisteredShortcut { shortcut });
                        statuses.insert(binding.id.clone(), GlobalShortcutStatus::Active);
                    }
                    Err(error) => {
                        statuses.insert(binding.id.clone(), status_for_backend_error(error));
                    }
                },
            }
        }
        let changed = statuses != inner.statuses;
        inner.statuses = statuses;
        let snapshot = self.snapshot_locked(&inner);
        drop(inner);
        if changed {
            self.events.emit_status(snapshot);
        }
    }

    /// Transactional set: validate, diff-register, and on macOS arm the
    /// press-once verification (document not written until verified).
    pub fn apply_document(
        &self,
        raw: GlobalShortcutsDocument,
    ) -> GlobalShortcutApplyResult {
        let candidate = sanitize_document(&raw);
        let mut events: Vec<OutEvent> = Vec::new();

        // Cancelling an in-flight verification is a rollback first.
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.pending.is_some() {
                if let Some(payload) = self.rollback_pending_locked(&mut inner, "cancelled") {
                    events.push(OutEvent::Verification(payload));
                    let snap = self.snapshot_locked(&inner);
                    events.push(OutEvent::Status(snap));
                }
            }
        }

        // Wayland: persist desired config but never register.
        if !self.platform.supports_global_shortcuts() {
            let mut inner = self.inner.lock().unwrap();
            if let Err(err) = save_global_shortcuts_to_path(&self.config_dir, &candidate) {
                return GlobalShortcutApplyResult::Rejected {
                    snapshot: self.snapshot_locked(&inner),
                    rejected: RejectedBinding {
                        binding_id: GLOBAL_BINDING_ID.to_string(),
                        state: GlobalShortcutStatus::Error { detail: err },
                    },
                };
            }
            inner.document = candidate;
            inner.statuses = self.unsupported_statuses(&inner.document);
            let snapshot = self.snapshot_locked(&inner);
            drop(inner);
            self.emit_all(events);
            self.events.emit_status(snapshot.clone());
            return GlobalShortcutApplyResult::Applied { snapshot };
        }

        // Structural/accelerator validation of enabled bindings.
        let mut target: BTreeMap<String, Shortcut> = BTreeMap::new();
        {
            let inner = self.inner.lock().unwrap();
            for binding in &candidate.bindings {
                if !binding.enabled {
                    continue;
                }
                match accelerator_for(binding, self.platform) {
                    Ok(shortcut) => {
                        target.insert(binding.id.clone(), shortcut);
                    }
                    Err(state) => {
                        self.emit_all(events);
                        return GlobalShortcutApplyResult::Rejected {
                            snapshot: self.snapshot_locked(&inner),
                            rejected: RejectedBinding {
                                binding_id: binding.id.clone(),
                                state,
                            },
                        };
                    }
                }
            }
        }

        let mut inner = self.inner.lock().unwrap();
        if inner.suspended {
            // Recording pause: persist only, reconcile after resume.
            if let Err(err) = save_global_shortcuts_to_path(&self.config_dir, &candidate) {
                return GlobalShortcutApplyResult::Rejected {
                    snapshot: self.snapshot_locked(&inner),
                    rejected: RejectedBinding {
                        binding_id: GLOBAL_BINDING_ID.to_string(),
                        state: GlobalShortcutStatus::Error { detail: err },
                    },
                };
            }
            inner.document = candidate;
            inner.statuses = Self::active_statuses(&inner.document);
            let snapshot = self.snapshot_locked(&inner);
            drop(inner);
            self.emit_all(events);
            return GlobalShortcutApplyResult::Applied { snapshot };
        }

        let previous_document = inner.document.clone();
        let previous_statuses = inner.statuses.clone();
        let previous_registered = inner.registered.clone();

        let to_unregister: Vec<(String, RegisteredShortcut)> = previous_registered
            .iter()
            .filter(|(id, reg)| {
                target
                    .get(*id)
                    .map(|next| next.id() != reg.shortcut.id())
                    .unwrap_or(true)
            })
            .map(|(id, reg)| (id.clone(), reg.clone()))
            .collect();
        let to_register: Vec<(String, Shortcut)> = target
            .iter()
            .filter(|(id, next)| {
                previous_registered
                    .get(*id)
                    .map(|reg| reg.shortcut.id() != next.id())
                    .unwrap_or(true)
            })
            .map(|(id, next)| (id.clone(), *next))
            .collect();

        for (_, reg) in &to_unregister {
            self.backend.unregister(reg.shortcut);
        }

        let mut newly_registered: Vec<(String, Shortcut)> = Vec::new();
        let mut failure: Option<(String, BackendError)> = None;
        for (id, shortcut) in &to_register {
            match self.backend.register(*shortcut) {
                Ok(()) => newly_registered.push((id.clone(), *shortcut)),
                Err(error) => {
                    failure = Some((id.clone(), error));
                    break;
                }
            }
        }
        if let Some((failed_id, error)) = failure {
            // Roll back: drop whatever this attempt registered, restore old ones.
            for (_, shortcut) in &newly_registered {
                self.backend.unregister(*shortcut);
            }
            for (id, reg) in &to_unregister {
                if self.backend.register(reg.shortcut).is_ok() {
                    inner.registered.insert(id.clone(), reg.clone());
                }
            }
            let snapshot = self.snapshot_locked(&inner);
            drop(inner);
            self.emit_all(events);
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: failed_id,
                    state: status_for_backend_error(error),
                },
            };
        }

        let new_registered: BTreeMap<String, RegisteredShortcut> = target
            .iter()
            .map(|(id, shortcut)| {
                (
                    id.clone(),
                    RegisteredShortcut {
                        shortcut: *shortcut,
                    },
                )
            })
            .collect();

        let changed_binding = to_register.first().map(|(id, _)| id.clone());
        if self.platform.requires_press_test() {
            if let Some(binding_id) = changed_binding {
                let binding = candidate
                    .bindings
                    .iter()
                    .find(|b| b.id == binding_id)
                    .cloned();
                if let (Some(binding), Some(shortcut)) =
                    (binding, target.get(&binding_id).copied())
                {
                    inner.next_token = inner.next_token.wrapping_add(1).max(1);
                    let token = inner.next_token;
                    inner.registered = new_registered;
                    inner.pending = Some(PendingVerification {
                        token,
                        candidate_statuses: Self::active_statuses(&candidate),
                        candidate: candidate.clone(),
                        previous_document: previous_document.clone(),
                        previous_statuses: previous_statuses,
                        previous_registered,
                        binding_id: binding_id.clone(),
                        shortcut,
                        is_new_binding: true,
                    });
                    inner.statuses = BTreeMap::new();
                    inner.statuses.insert(
                        binding_id.clone(),
                        GlobalShortcutStatus::Verifying,
                    );
                    let snapshot = self.snapshot_locked(&inner);
                    drop(inner);
                    self.emit_all(events);
                    return GlobalShortcutApplyResult::VerificationRequired {
                        snapshot,
                        verification: GlobalShortcutVerification {
                            binding_id,
                            chord: binding.chord,
                            timeout_ms: VERIFICATION_TIMEOUT_MS,
                        },
                    };
                }
            }
        }

        if let Err(err) = save_global_shortcuts_to_path(&self.config_dir, &candidate) {
            for (_, shortcut) in &newly_registered {
                self.backend.unregister(*shortcut);
            }
            for (id, reg) in &to_unregister {
                if self.backend.register(reg.shortcut).is_ok() {
                    inner.registered.insert(id.clone(), reg.clone());
                }
            }
            let snapshot = self.snapshot_locked(&inner);
            drop(inner);
            self.emit_all(events);
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: GLOBAL_BINDING_ID.to_string(),
                    state: GlobalShortcutStatus::Error { detail: err },
                },
            };
        }

        inner.document = candidate;
        inner.registered = new_registered;
        inner.statuses = Self::active_statuses(&inner.document);
        let snapshot = self.snapshot_locked(&inner);
        drop(inner);
        self.emit_all(events);
        self.events.emit_status(snapshot.clone());
        GlobalShortcutApplyResult::Applied { snapshot }
    }

    /// Arm a press-once verification on an already active binding (macOS
    /// "test" button). Does not modify the persisted document.
    pub fn test_active_binding(&self) -> GlobalShortcutApplyResult {
        let mut inner = self.inner.lock().unwrap();
        let snapshot = self.snapshot_locked(&inner);
        if !self.platform.requires_press_test() || !self.platform.supports_global_shortcuts() {
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: GLOBAL_BINDING_ID.to_string(),
                    state: GlobalShortcutStatus::Invalid {
                        detail: "testUnavailable".to_string(),
                    },
                },
            };
        }
        if inner.suspended || inner.pending.is_some() {
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: GLOBAL_BINDING_ID.to_string(),
                    state: GlobalShortcutStatus::Error {
                        detail: "busy".to_string(),
                    },
                },
            };
        }
        let Some(binding) = inner
            .document
            .bindings
            .iter()
            .find(|b| b.enabled)
            .cloned()
        else {
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: GLOBAL_BINDING_ID.to_string(),
                    state: GlobalShortcutStatus::Invalid {
                        detail: "testUnavailable".to_string(),
                    },
                },
            };
        };
        let Some(reg) = inner.registered.get(&binding.id).cloned() else {
            return GlobalShortcutApplyResult::Rejected {
                snapshot,
                rejected: RejectedBinding {
                    binding_id: binding.id.clone(),
                    state: GlobalShortcutStatus::Error {
                        detail: "notRegistered".to_string(),
                    },
                },
            };
        };
        let previous_statuses = inner.statuses.clone();
        let previous_document = inner.document.clone();
        let previous_registered = inner.registered.clone();
        inner.next_token = inner.next_token.wrapping_add(1).max(1);
        let token = inner.next_token;
        inner.pending = Some(PendingVerification {
            token,
            candidate: binding_document(&binding),
            candidate_statuses: previous_statuses.clone(),
            previous_document,
            previous_statuses,
            previous_registered,
            binding_id: binding.id.clone(),
            shortcut: reg.shortcut,
            is_new_binding: false,
        });
        inner.statuses.insert(binding.id.clone(), GlobalShortcutStatus::Verifying);
        let snapshot = self.snapshot_locked(&inner);
        GlobalShortcutApplyResult::VerificationRequired {
            snapshot,
            verification: GlobalShortcutVerification {
                binding_id: binding.id,
                chord: binding.chord,
                timeout_ms: VERIFICATION_TIMEOUT_MS,
            },
        }
    }

    fn rollback_pending_locked(
        &self,
        inner: &mut CoordinatorInner,
        result: &str,
    ) -> Option<VerificationPayload> {
        let pending = inner.pending.take()?;
        if pending.is_new_binding {
            for (_, reg) in std::mem::take(&mut inner.registered) {
                self.backend.unregister(reg.shortcut);
            }
            inner.document = pending.previous_document.clone();
            inner.statuses = pending.previous_statuses.clone();
            for (id, reg) in pending.previous_registered.clone() {
                match self.backend.register(reg.shortcut) {
                    Ok(()) => {
                        inner.registered.insert(id, reg);
                    }
                    Err(error) => {
                        inner
                            .statuses
                            .insert(id, status_for_backend_error(error));
                    }
                }
            }
        } else {
            // Manual test: registrations never changed; restore statuses.
            inner.statuses = pending.previous_statuses.clone();
        }
        let snapshot = self.snapshot_locked(inner);
        Some(VerificationPayload {
            binding_id: pending.binding_id,
            result: result.to_string(),
            snapshot,
        })
    }

    /// Cancel the in-flight verification (rollback when it was a new binding).
    pub fn cancel_verification(&self) -> GlobalShortcutSnapshot {
        let mut events: Vec<OutEvent> = Vec::new();
        let snapshot = {
            let mut inner = self.inner.lock().unwrap();
            if let Some(payload) = self.rollback_pending_locked(&mut inner, "cancelled") {
                events.push(OutEvent::Verification(payload));
            }
            self.snapshot_locked(&inner)
        };
        self.emit_all(events);
        snapshot
    }

    /// Timer-fired timeout for a specific pending token. Stale tokens (already
    /// verified/cancelled or superseded) are ignored.
    pub fn verification_timeout(&self, token: u64) {
        let mut events: Vec<OutEvent> = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            let matches = inner
                .pending
                .as_ref()
                .map(|pending| pending.token == token)
                .unwrap_or(false);
            if matches {
                if let Some(payload) = self.rollback_pending_locked(&mut inner, "timeout") {
                    events.push(OutEvent::Verification(payload));
                    let snapshot = self.snapshot_locked(&inner);
                    events.push(OutEvent::Status(snapshot));
                }
            }
        }
        self.emit_all(events);
    }

    pub fn pending_token(&self) -> Option<u64> {
        self.inner
            .lock()
            .unwrap()
            .pending
            .as_ref()
            .map(|pending| pending.token)
    }

    /// Suspend registration while the settings recorder is listening for keys
    /// (otherwise the OS swallows the chord and it cannot be recorded).
    pub fn set_suspended(&self, suspended: bool) {
        let mut events: Vec<OutEvent> = Vec::new();
        let mut resume = false;
        {
            let mut inner = self.inner.lock().unwrap();
            if suspended {
                if inner.pending.is_some() {
                    if let Some(payload) = self.rollback_pending_locked(&mut inner, "cancelled") {
                        events.push(OutEvent::Verification(payload));
                    }
                }
                if !inner.suspended {
                    for (_, reg) in std::mem::take(&mut inner.registered) {
                        self.backend.unregister(reg.shortcut);
                    }
                    inner.suspended = true;
                    inner.last_trigger = None;
                }
            } else if inner.suspended {
                inner.suspended = false;
                resume = true;
            }
        }
        self.emit_all(events);
        if resume {
            self.reconcile();
        }
    }

    /// Manual retry from the settings page: unregister everything and
    /// reconcile again from the persisted document.
    pub fn retry(&self) -> GlobalShortcutSnapshot {
        let mut events: Vec<OutEvent> = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.pending.is_some() {
                if let Some(payload) = self.rollback_pending_locked(&mut inner, "cancelled") {
                    events.push(OutEvent::Verification(payload));
                }
            }
            if !inner.suspended && self.platform.supports_global_shortcuts() {
                for (_, reg) in std::mem::take(&mut inner.registered) {
                    self.backend.unregister(reg.shortcut);
                }
                inner.statuses.clear();
            }
        }
        self.emit_all(events);
        if self.platform.supports_global_shortcuts() {
            self.reconcile();
        }
        let snapshot = self.snapshot();
        self.events.emit_status(snapshot.clone());
        snapshot
    }

    /// Plugin global handler entry: pressed events only.
    ///
    /// Takes `&Arc<Self>` so a failed verification write can hand the rollback
    /// (which calls `register`/`unregister` → blocking main-thread dispatch in
    /// the plugin) to a worker thread instead of deadlocking the macOS main
    /// thread the handler runs on.
    pub fn handle_hotkey_pressed(self: &Arc<Self>, shortcut: &Shortcut) {
        let shortcut_id = shortcut.id();
        let now = (self.now_ms)();
        let mut events: Vec<OutEvent> = Vec::new();
        let mut deferred_rollback: Option<u64> = None;
        let trigger: Option<String> = {
            let mut inner = self.inner.lock().unwrap();

            // Verification capture first: consumes the press, never triggers
            // the command panel or activates the window.
            if let Some(pending) = inner.pending.clone() {
                if pending.shortcut.id() == shortcut_id {
                    if !pending.is_new_binding {
                        inner.pending = None;
                        inner.statuses = pending.previous_statuses.clone();
                        let snapshot = self.snapshot_locked(&inner);
                        events.push(OutEvent::Verification(VerificationPayload {
                            binding_id: pending.binding_id.clone(),
                            result: "verified".to_string(),
                            snapshot: snapshot.clone(),
                        }));
                        events.push(OutEvent::Status(snapshot));
                    } else {
                        match save_global_shortcuts_to_path(&self.config_dir, &pending.candidate) {
                            Ok(()) => {
                                inner.pending = None;
                                inner.document = pending.candidate.clone();
                                inner.statuses = pending.candidate_statuses.clone();
                                let snapshot = self.snapshot_locked(&inner);
                                events.push(OutEvent::Verification(VerificationPayload {
                                    binding_id: pending.binding_id.clone(),
                                    result: "verified".to_string(),
                                    snapshot: snapshot.clone(),
                                }));
                                events.push(OutEvent::Status(snapshot));
                            }
                            Err(_) => {
                                // Keep the pending entry; roll back on a worker
                                // thread (backend calls block the main thread).
                                let token = pending.token;
                                inner.pending = Some(pending);
                                deferred_rollback = Some(token);
                            }
                        }
                    }
                    drop(inner);
                    self.emit_all(events);
                    if let Some(token) = deferred_rollback {
                        let coordinator = self.clone();
                        std::thread::spawn(move || coordinator.verification_timeout(token));
                    }
                    return;
                }
            }

            if inner.suspended {
                None
            } else {
                let binding_id = inner
                    .registered
                    .iter()
                    .find(|(_, reg)| reg.shortcut.id() == shortcut_id)
                    .map(|(id, _)| id.clone());
                match binding_id {
                    Some(binding_id) => {
                        let debounced = inner
                            .last_trigger
                            .map(|(last_id, last_at)| {
                                last_id == shortcut_id
                                    && now.saturating_sub(last_at) < TRIGGER_DEBOUNCE_MS
                            })
                            .unwrap_or(false);
                        if debounced {
                            None
                        } else {
                            inner.last_trigger = Some((shortcut_id, now));
                            Some(binding_id)
                        }
                    }
                    None => None,
                }
            }
        };

        if let Some(binding_id) = trigger {
            let (is_foreground, visible) = self.events.foreground_state();
            let plan = plan_trigger(is_foreground, visible);
            let activated = plan == TriggerPlan::ActivateThenOpen;
            if activated {
                self.events.activate_to_foreground();
            }
            self.events.emit_triggered(TriggeredPayload {
                binding_id,
                action_id: GLOBAL_ACTION_ID.to_string(),
                activated,
            });
        }
    }
}

fn binding_document(binding: &GlobalShortcutBinding) -> GlobalShortcutsDocument {
    GlobalShortcutsDocument {
        version: 1,
        bindings: vec![binding.clone()],
    }
}

/* -------------------------------------------------------------------------- *
 * Tauri commands + plugin wiring
 * -------------------------------------------------------------------------- */

pub fn plugin_handler<R: tauri::Runtime>(
    app: &AppHandle<R>,
    shortcut: &Shortcut,
    event: ShortcutEvent,
) {
    if event.state != ShortcutState::Pressed {
        return;
    }
    if let Some(state) = app.try_state::<Arc<GlobalShortcutCoordinator>>() {
        state.handle_hotkey_pressed(shortcut);
    }
}

/// Plugin built once in `lib.rs`; registration is driven only by Rust.
pub fn build_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            plugin_handler(app, shortcut, event);
        })
        .build()
}

/// Create the managed coordinator from the persisted document. Call from
/// `setup`; registration is kicked off on a worker thread via `reconcile`.
pub fn init_state(app: &AppHandle) -> Result<Arc<GlobalShortcutCoordinator>, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("Failed to resolve app config dir: {err}"))?;
    let platform = PlatformKind::current();
    let backend = Arc::new(PluginBackend {
        app: app.clone(),
        platform,
    }) as Arc<dyn HotkeyBackend>;
    let events = Arc::new(TauriEvents { app: app.clone() }) as Arc<dyn CoordinatorEvents>;
    let coordinator = Arc::new(GlobalShortcutCoordinator::new(
        backend,
        events,
        platform,
        config_dir,
    ));
    if let Err(err) = coordinator.load_document() {
        eprintln!("global shortcuts: {err}");
    }
    Ok(coordinator)
}

fn coordinator(app: &AppHandle) -> Result<Arc<GlobalShortcutCoordinator>, String> {
    app.try_state::<Arc<GlobalShortcutCoordinator>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| "global shortcut coordinator is not initialized".to_string())
}

#[tauri::command]
pub async fn global_shortcuts_get(app: AppHandle) -> Result<GlobalShortcutSnapshot, String> {
    let coordinator = coordinator(&app)?;
    // Async command → worker thread → safe to block on the main-thread
    // registration dispatch; also acts as self-healing reconciliation.
    coordinator.reconcile();
    Ok(coordinator.snapshot())
}

#[tauri::command]
pub async fn global_shortcuts_set(
    app: AppHandle,
    document: GlobalShortcutsDocument,
) -> Result<GlobalShortcutApplyResult, String> {
    let coordinator = coordinator(&app)?;
    let result = coordinator.apply_document(document);
    if matches!(result, GlobalShortcutApplyResult::VerificationRequired { .. }) {
        if let Some(token) = coordinator.pending_token() {
            let timer_coordinator = coordinator.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(VERIFICATION_TIMEOUT_MS));
                timer_coordinator.verification_timeout(token);
            });
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn global_shortcuts_cancel_verification(
    app: AppHandle,
) -> Result<GlobalShortcutSnapshot, String> {
    let coordinator = coordinator(&app)?;
    Ok(coordinator.cancel_verification())
}

#[tauri::command]
pub async fn global_shortcuts_test(app: AppHandle) -> Result<GlobalShortcutApplyResult, String> {
    let coordinator = coordinator(&app)?;
    let result = coordinator.test_active_binding();
    if matches!(result, GlobalShortcutApplyResult::VerificationRequired { .. }) {
        if let Some(token) = coordinator.pending_token() {
            let timer_coordinator = coordinator.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(VERIFICATION_TIMEOUT_MS));
                timer_coordinator.verification_timeout(token);
            });
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn global_shortcuts_set_suspended(
    app: AppHandle,
    suspended: bool,
) -> Result<(), String> {
    let coordinator = coordinator(&app)?;
    coordinator.set_suspended(suspended);
    Ok(())
}

#[tauri::command]
pub async fn global_shortcuts_retry(app: AppHandle) -> Result<GlobalShortcutSnapshot, String> {
    let coordinator = coordinator(&app)?;
    Ok(coordinator.retry())
}

#[tauri::command]
pub async fn global_shortcut_system_reserved() -> Result<SystemReservedResult, String> {
    Ok(platform::system_reserved())
}

/* -------------------------------------------------------------------------- *
 * Tests (FakeBackend + RecordingEvents, no OS interaction)
 * -------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    #[derive(Default)]
    struct FakeBackend {
        registered: Mutex<BTreeMap<u32, Shortcut>>,
        fail: Mutex<BTreeMap<u32, BackendError>>,
        unregister_calls: AtomicU64,
        register_calls: AtomicU64,
    }

    impl FakeBackend {
        fn fail_for(&self, shortcut: Shortcut, error: BackendError) {
            self.fail.lock().unwrap().insert(shortcut.id(), error);
        }
        fn clear_failures(&self) {
            self.fail.lock().unwrap().clear();
        }
        fn ids(&self) -> Vec<u32> {
            self.registered.lock().unwrap().keys().copied().collect()
        }
    }

    impl HotkeyBackend for FakeBackend {
        fn register(&self, shortcut: Shortcut) -> Result<(), BackendError> {
            self.register_calls.fetch_add(1, Ordering::SeqCst);
            if let Some(error) = self.fail.lock().unwrap().get(&shortcut.id()).cloned() {
                return Err(error);
            }
            if self.registered.lock().unwrap().contains_key(&shortcut.id()) {
                return Err(BackendError::Conflict("already registered".to_string()));
            }
            self.registered
                .lock()
                .unwrap()
                .insert(shortcut.id(), shortcut);
            Ok(())
        }

        fn unregister(&self, shortcut: Shortcut) {
            self.unregister_calls.fetch_add(1, Ordering::SeqCst);
            self.registered.lock().unwrap().remove(&shortcut.id());
        }
    }

    #[derive(Default)]
    struct RecordingEvents {
        triggered: Mutex<Vec<TriggeredPayload>>,
        verification: Mutex<Vec<VerificationPayload>>,
        statuses: Mutex<Vec<GlobalShortcutSnapshot>>,
        foreground: AtomicBool,
        visible: AtomicBool,
        activations: AtomicU64,
    }

    impl RecordingEvents {
        fn set_foreground(&self, foreground: bool, visible: bool) {
            self.foreground.store(foreground, Ordering::SeqCst);
            self.visible.store(visible, Ordering::SeqCst);
        }
        fn take_triggered(&self) -> Vec<TriggeredPayload> {
            std::mem::take(&mut *self.triggered.lock().unwrap())
        }
        fn take_verification(&self) -> Vec<VerificationPayload> {
            std::mem::take(&mut *self.verification.lock().unwrap())
        }
    }

    impl CoordinatorEvents for RecordingEvents {
        fn emit_triggered(&self, payload: TriggeredPayload) {
            self.triggered.lock().unwrap().push(payload);
        }
        fn emit_verification(&self, payload: VerificationPayload) {
            self.verification.lock().unwrap().push(payload);
        }
        fn emit_status(&self, snapshot: GlobalShortcutSnapshot) {
            self.statuses.lock().unwrap().push(snapshot);
        }
        fn foreground_state(&self) -> (bool, bool) {
            (
                self.foreground.load(Ordering::SeqCst),
                self.visible.load(Ordering::SeqCst),
            )
        }
        fn activate_to_foreground(&self) {
            self.activations.fetch_add(1, Ordering::SeqCst);
        }
    }

    struct Harness {
        coordinator: Arc<GlobalShortcutCoordinator>,
        backend: Arc<FakeBackend>,
        events: Arc<RecordingEvents>,
        dir: PathBuf,
    }

    fn harness(platform: PlatformKind) -> Harness {
        let dir = std::env::temp_dir().join(format!(
            "afm-global-shortcut-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let backend = Arc::new(FakeBackend::default());
        let events = Arc::new(RecordingEvents::default());
        events.set_foreground(true, true);
        let coordinator = Arc::new(GlobalShortcutCoordinator::new(
            backend.clone(),
            events.clone(),
            platform,
            dir.clone(),
        ));
        Harness {
            coordinator,
            backend,
            events,
            dir,
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn global_binding(chord: ShortcutChord, code: Option<&str>) -> GlobalShortcutBinding {
        GlobalShortcutBinding {
            id: GLOBAL_BINDING_ID.to_string(),
            action_id: GLOBAL_ACTION_ID.to_string(),
            chord,
            code: code.map(|c| c.to_string()),
            enabled: true,
        }
    }

    fn doc(binding: GlobalShortcutBinding) -> GlobalShortcutsDocument {
        GlobalShortcutsDocument {
            version: 1,
            bindings: vec![binding],
        }
    }

    fn chord(ctrl: bool, shift: bool, alt: bool, meta: bool, key: &str) -> ShortcutChord {
        ShortcutChord {
            key: key.to_string(),
            ctrl: ctrl.then_some(true),
            shift: shift.then_some(true),
            alt: alt.then_some(true),
            meta: meta.then_some(true),
        }
    }

    fn default_binding() -> GlobalShortcutBinding {
        global_binding(chord(true, true, false, false, "f"), Some("KeyF"))
    }

    fn shortcut_of(binding: &GlobalShortcutBinding, platform: PlatformKind) -> Shortcut {
        accelerator_for(binding, platform).unwrap()
    }

    #[test]
    fn default_document_is_empty_and_sanitize_keeps_only_search() {
        let dir = std::env::temp_dir().join(format!("afm-global-default-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let loaded = load_global_shortcuts_from_path(&dir).unwrap();
        assert!(loaded.bindings.is_empty());
        assert!(!global_shortcuts_file_path(&dir).exists(), "loading must not seed a file");

        let other = GlobalShortcutBinding {
            id: "x".to_string(),
            action_id: "discovery.globalSearch".to_string(),
            chord: chord(true, true, false, false, "p"),
            code: Some("KeyP".to_string()),
            enabled: true,
        };
        let cleaned = sanitize_document(&GlobalShortcutsDocument {
            version: 1,
            bindings: vec![other, default_binding(), default_binding()],
        });
        assert_eq!(cleaned.bindings.len(), 1);
        assert_eq!(cleaned.bindings[0].id, GLOBAL_BINDING_ID);
        assert_eq!(cleaned.bindings[0].action_id, GLOBAL_ACTION_ID);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn accelerator_mapping_mirrors_platform_modifiers() {
        let binding = default_binding();
        let win = accelerator_for(&binding, PlatformKind::Windows).unwrap();
        assert_eq!(win.mods, Modifiers::CONTROL | Modifiers::SHIFT);
        assert_eq!(win.key, Code::KeyF);

        let mac = accelerator_for(&binding, PlatformKind::MacOs).unwrap();
        // canonical ctrl -> ⌘ (SUPER) on macOS.
        assert_eq!(mac.mods, Modifiers::SUPER | Modifiers::SHIFT);

        // canonical meta -> literal Control on macOS, SUPER (Win) elsewhere.
        let meta_binding = global_binding(chord(false, false, false, true, "f"), Some("KeyF"));
        let mac_meta = accelerator_for(&meta_binding, PlatformKind::MacOs).unwrap();
        assert_eq!(mac_meta.mods, Modifiers::CONTROL);
        let win_meta = accelerator_for(&meta_binding, PlatformKind::Windows).unwrap();
        assert_eq!(win_meta.mods, Modifiers::SUPER);

        // code wins over layout-dependent key name.
        let code_binding = global_binding(chord(true, false, false, false, "q"), Some("KeyF"));
        let mapped = accelerator_for(&code_binding, PlatformKind::Windows).unwrap();
        assert_eq!(mapped.key, Code::KeyF);

        // fallback by key name.
        let fallback = global_binding(chord(true, false, false, false, "k"), None);
        assert_eq!(
            accelerator_for(&fallback, PlatformKind::Windows).unwrap().key,
            Code::KeyK
        );

        // shift-only is rejected.
        let shift_only = global_binding(chord(false, true, false, false, "f"), Some("KeyF"));
        assert!(matches!(
            accelerator_for(&shift_only, PlatformKind::Windows),
            Err(GlobalShortcutStatus::Invalid { detail }) if detail == "modifierRequired"
        ));

        // browser-only keys have no native mapping.
        let browser = global_binding(chord(true, false, false, false, "browserback"), None);
        assert!(matches!(
            accelerator_for(&browser, PlatformKind::Windows),
            Err(GlobalShortcutStatus::Invalid { detail }) if detail == "unsupportedKey"
        ));

        // non-capable actions can never be registered.
        let other = GlobalShortcutBinding {
            action_id: "discovery.globalSearch".to_string(),
            ..default_binding()
        };
        assert!(matches!(
            accelerator_for(&other, PlatformKind::Windows),
            Err(GlobalShortcutStatus::Invalid { detail }) if detail == "notCapable"
        ));
    }

    #[test]
    fn classify_backend_error_maps_platform_conflicts() {
        assert!(matches!(
            classify_backend_error(PlatformKind::Windows, "HotKey already registered: HotKey { .. }"),
            BackendError::Conflict(_)
        ));
        assert!(matches!(
            classify_backend_error(PlatformKind::LinuxX11, "BadAccess"),
            BackendError::Conflict(_)
        ));
        assert!(matches!(
            classify_backend_error(PlatformKind::Windows, "HotKey already registered"),
            BackendError::Conflict(_)
        ));
        assert!(matches!(
            classify_backend_error(PlatformKind::MacOs, "RegisterEventHotKey failed for KeyF"),
            BackendError::Conflict(_)
        ));
        assert!(matches!(
            classify_backend_error(PlatformKind::Windows, "Unknown VKCode for KeyFoo"),
            BackendError::Invalid(_)
        ));
    }

    #[test]
    fn plan_trigger_only_activates_when_not_in_foreground() {
        assert_eq!(plan_trigger(true, true), TriggerPlan::Direct);
        assert_eq!(plan_trigger(false, true), TriggerPlan::ActivateThenOpen);
        assert_eq!(plan_trigger(true, false), TriggerPlan::ActivateThenOpen);
        assert_eq!(plan_trigger(false, false), TriggerPlan::ActivateThenOpen);
    }

    #[test]
    fn session_detection_covers_wayland_and_x11() {
        assert!(platform::session_is_wayland(Some("wayland"), None));
        assert!(platform::session_is_wayland(Some("WAYLAND"), Some("wayland-0")));
        assert!(platform::session_is_wayland(None, Some("wayland-0")));
        assert!(!platform::session_is_wayland(Some("x11"), Some("")));
        assert!(!platform::session_is_wayland(None, None));
        // Explicit x11 session wins even if a stale WAYLAND_DISPLAY leaks in.
        assert!(!platform::session_is_wayland(Some("x11"), Some("wayland-0")));
    }

    #[test]
    fn apply_registers_persists_and_status_active_on_windows() {
        let h = harness(PlatformKind::Windows);
        let result = h.coordinator.apply_document(doc(default_binding()));
        match result {
            GlobalShortcutApplyResult::Applied { snapshot } => {
                assert_eq!(snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Active));
                assert_eq!(snapshot.document.bindings.len(), 1);
            }
            other => panic!("expected applied, got {other:?}"),
        }
        assert_eq!(h.backend.ids(), vec![shortcut_of(&default_binding(), PlatformKind::Windows).id()]);
        let saved = load_global_shortcuts_from_path(&h.dir).unwrap();
        assert_eq!(saved.bindings.len(), 1);
        assert_eq!(saved.bindings[0].chord.key, "f");
        // Serialized document uses camelCase actionId.
        let raw = fs::read_to_string(global_shortcuts_file_path(&h.dir)).unwrap();
        assert!(raw.contains("\"actionId\""), "{raw}");
        assert!(raw.contains("\"commandPanel.toggle\""), "{raw}");
    }

    #[test]
    fn registration_failure_rolls_back_and_does_not_persist() {
        let h = harness(PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));
        let old_shortcut = shortcut_of(&default_binding(), PlatformKind::Windows);

        let replacement = global_binding(chord(true, true, false, false, "g"), Some("KeyG"));
        let new_shortcut = shortcut_of(&replacement, PlatformKind::Windows);
        h.backend
            .fail_for(new_shortcut, BackendError::Conflict("already registered".into()));

        match h.coordinator.apply_document(doc(replacement.clone())) {
            GlobalShortcutApplyResult::Rejected { snapshot, rejected } => {
                assert_eq!(rejected.binding_id, GLOBAL_BINDING_ID);
                assert_eq!(rejected.state, GlobalShortcutStatus::Conflict);
                // document and statuses unchanged.
                assert_eq!(snapshot.document.bindings[0].chord.key, "f");
                assert_eq!(snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Active));
            }
            other => panic!("expected rejected, got {other:?}"),
        }
        // Old shortcut re-registered, new one absent, disk unchanged.
        assert_eq!(h.backend.ids(), vec![old_shortcut.id()]);
        let saved = load_global_shortcuts_from_path(&h.dir).unwrap();
        assert_eq!(saved.bindings[0].chord.key, "f");
    }

    #[test]
    fn replacement_failure_restores_previous_registration_and_delete_removes_file_binding() {
        let h = harness(PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));
        // Successful replacement.
        let replacement = global_binding(chord(true, true, false, false, "g"), Some("KeyG"));
        let res = h.coordinator.apply_document(doc(replacement.clone()));
        assert!(matches!(res, GlobalShortcutApplyResult::Applied { .. }));
        let new_shortcut = shortcut_of(&replacement, PlatformKind::Windows);
        assert_eq!(h.backend.ids(), vec![new_shortcut.id()]);

        // Disabling unregisters and persists enabled:false.
        let mut disabled = replacement.clone();
        disabled.enabled = false;
        let res = h.coordinator.apply_document(doc(disabled));
        assert!(matches!(res, GlobalShortcutApplyResult::Applied { .. }));
        assert!(h.backend.ids().is_empty());
        let saved = load_global_shortcuts_from_path(&h.dir).unwrap();
        assert!(!saved.bindings[0].enabled);
    }

    #[test]
    fn macos_press_once_verification_required_verified_persists() {
        let h = harness(PlatformKind::MacOs);
        let binding = default_binding();
        let shortcut = shortcut_of(&binding, PlatformKind::MacOs);

        let result = h.coordinator.apply_document(doc(binding.clone()));
        match &result {
            GlobalShortcutApplyResult::VerificationRequired { snapshot, verification } => {
                assert_eq!(verification.binding_id, GLOBAL_BINDING_ID);
                assert_eq!(verification.timeout_ms, VERIFICATION_TIMEOUT_MS);
                assert_eq!(verification.chord.key, "f");
                assert_eq!(snapshot.document.bindings.len(), 0, "not persisted yet");
                assert_eq!(snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Verifying));
            }
            other => panic!("expected verificationRequired, got {other:?}"),
        }
        // Not written yet.
        assert!(!global_shortcuts_file_path(&h.dir).exists());
        assert_eq!(h.backend.ids(), vec![shortcut.id()]);

        // Pressing the bound key verifies without firing the trigger path.
        h.coordinator.handle_hotkey_pressed(&shortcut);
        let events = h.events.take_verification();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].result, "verified");
        assert_eq!(events[0].snapshot.document.bindings.len(), 1);
        assert_eq!(events[0].snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Active));
        assert!(h.events.take_triggered().is_empty(), "verification press must not trigger search");
        assert_eq!(h.events.activations.load(Ordering::SeqCst), 0);
        let saved = load_global_shortcuts_from_path(&h.dir).unwrap();
        assert_eq!(saved.bindings.len(), 1);

        // Now a normal press triggers, with foreground check → Direct.
        h.events.set_foreground(true, true);
        h.coordinator.handle_hotkey_pressed(&shortcut);
        let triggered = h.events.take_triggered();
        assert_eq!(triggered.len(), 1);
        assert_eq!(triggered[0].action_id, GLOBAL_ACTION_ID);
        assert!(!triggered[0].activated);
        assert_eq!(h.events.activations.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn macos_verification_timeout_rolls_back_and_does_not_persist() {
        let h = harness(PlatformKind::MacOs);
        let binding = default_binding();
        h.coordinator.apply_document(doc(binding.clone()));
        let token = h.coordinator.pending_token().expect("pending since macOS");
        // Stale token ignored.
        h.coordinator.verification_timeout(token.wrapping_add(99));
        assert!(h.coordinator.pending_token().is_some());
        h.coordinator.verification_timeout(token);
        let events = h.events.take_verification();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].result, "timeout");
        assert!(h.backend.ids().is_empty(), "candidate registration rolled back");
        assert!(!global_shortcuts_file_path(&h.dir).exists());
        let snapshot = h.coordinator.snapshot();
        assert!(snapshot.document.bindings.is_empty());
        assert!(snapshot.statuses.is_empty());
    }

    #[test]
    fn macos_cancel_and_suspend_cancel_outcome_differ() {
        let h = harness(PlatformKind::MacOs);
        h.coordinator.apply_document(doc(default_binding()));
        let _ = h.coordinator.cancel_verification();
        let events = h.events.take_verification();
        assert_eq!(events.last().map(|e| e.result.as_str()), Some("cancelled"));
        assert!(h.backend.ids().is_empty());

        h.coordinator.apply_document(doc(default_binding()));
        h.coordinator.set_suspended(true);
        let events = h.events.take_verification();
        assert_eq!(events.last().map(|e| e.result.as_str()), Some("cancelled"));
        assert!(h.backend.ids().is_empty());
        assert!(h.coordinator.pending_token().is_none());
    }

    #[test]
    fn macos_manual_test_does_not_change_document_and_timeout_keeps_binding() {
        let h = harness(PlatformKind::MacOs);
        let binding = default_binding();
        let shortcut = shortcut_of(&binding, PlatformKind::MacOs);
        h.coordinator.apply_document(doc(binding));
        h.coordinator.handle_hotkey_pressed(&shortcut);
        let _ = h.events.take_verification();

        let result = h.coordinator.test_active_binding();
        assert!(matches!(result, GlobalShortcutApplyResult::VerificationRequired { .. }));
        let token = h.coordinator.pending_token().unwrap();
        h.coordinator.verification_timeout(token);
        let events = h.events.take_verification();
        assert_eq!(events.last().map(|e| e.result.as_str()), Some("timeout"));
        // Active binding survived the test timeout.
        let snapshot = h.coordinator.snapshot();
        assert_eq!(snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Active));
        assert_eq!(snapshot.document.bindings.len(), 1);
        assert_eq!(h.backend.ids(), vec![shortcut.id()]);
    }

    #[test]
    fn macos_successful_replacement_rolls_back_to_old_registration_on_timeout() {
        let h = harness(PlatformKind::MacOs);
        let old = default_binding();
        let old_shortcut = shortcut_of(&old, PlatformKind::MacOs);
        h.coordinator.apply_document(doc(old));
        h.coordinator.handle_hotkey_pressed(&old_shortcut);
        let _ = h.events.take_verification();

        let replacement = global_binding(chord(true, true, false, false, "g"), Some("KeyG"));
        let new_shortcut = shortcut_of(&replacement, PlatformKind::MacOs);
        h.coordinator.apply_document(doc(replacement));
        assert_eq!(h.backend.ids(), vec![new_shortcut.id()]);
        let token = h.coordinator.pending_token().unwrap();
        h.coordinator.verification_timeout(token);
        // Old registration restored, old document preserved.
        assert_eq!(h.backend.ids(), vec![old_shortcut.id()]);
        assert_eq!(h.coordinator.snapshot().document.bindings[0].chord.key, "f");
    }

    #[test]
    fn trigger_activates_when_not_foreground_and_debounces_repeat() {
        let h = harness(PlatformKind::Windows);
        let shortcut = shortcut_of(&default_binding(), PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));

        h.events.set_foreground(false, true);
        h.coordinator.handle_hotkey_pressed(&shortcut);
        let triggered = h.events.take_triggered();
        assert_eq!(triggered.len(), 1);
        assert!(triggered[0].activated);
        assert_eq!(h.events.activations.load(Ordering::SeqCst), 1);

        // Debounce: same key within 300ms ignored.
        h.coordinator.handle_hotkey_pressed(&shortcut);
        assert!(h.events.take_triggered().is_empty());
    }

    #[test]
    fn foreground_trigger_skips_activation() {
        let h = harness(PlatformKind::Windows);
        let shortcut = shortcut_of(&default_binding(), PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));
        h.events.set_foreground(true, true);
        h.coordinator.handle_hotkey_pressed(&shortcut);
        let triggered = h.events.take_triggered();
        assert_eq!(triggered.len(), 1);
        assert!(!triggered[0].activated);
        assert_eq!(h.events.activations.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn wayland_degrades_to_unsupported_and_never_registers() {
        let h = harness(PlatformKind::LinuxWayland);
        assert!(!h.coordinator.capabilities().supported);
        assert_eq!(h.coordinator.capabilities().reason.as_deref(), Some("wayland"));
        let result = h.coordinator.apply_document(doc(default_binding()));
        match result {
            GlobalShortcutApplyResult::Applied { snapshot } => {
                assert_eq!(
                    snapshot.statuses.get(GLOBAL_BINDING_ID),
                    Some(&GlobalShortcutStatus::Unsupported {
                        detail: "wayland".to_string()
                    })
                );
                assert_eq!(snapshot.document.bindings.len(), 1);
            }
            other => panic!("expected applied-degraded, got {other:?}"),
        }
        assert!(h.backend.ids().is_empty());
        h.coordinator.reconcile();
        assert!(h.backend.ids().is_empty());
    }

    #[test]
    fn suspend_unregisters_and_resume_reconciles() {
        let h = harness(PlatformKind::Windows);
        let shortcut = shortcut_of(&default_binding(), PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));
        assert_eq!(h.backend.ids(), vec![shortcut.id()]);

        h.coordinator.set_suspended(true);
        assert!(h.backend.ids().is_empty());
        h.coordinator.set_suspended(false);
        assert_eq!(h.backend.ids(), vec![shortcut.id()]);
        assert_eq!(
            h.coordinator.snapshot().statuses.get(GLOBAL_BINDING_ID),
            Some(&GlobalShortcutStatus::Active)
        );
        // Reconcile idempotent: no duplicate registration failure.
        h.coordinator.reconcile();
        assert_eq!(
            h.coordinator.snapshot().statuses.get(GLOBAL_BINDING_ID),
            Some(&GlobalShortcutStatus::Active)
        );
    }

    #[test]
    fn retry_classifies_conflict_and_recovers() {
        let h = harness(PlatformKind::Windows);
        let shortcut = shortcut_of(&default_binding(), PlatformKind::Windows);
        h.coordinator.apply_document(doc(default_binding()));
        // Simulate another app grabbing the hotkey after restart: unregister
        // ours, make register fail.
        h.backend.unregister(shortcut);
        h.backend
            .fail_for(shortcut, BackendError::Conflict("already registered".into()));
        h.coordinator.retry();
        assert_eq!(
            h.coordinator.snapshot().statuses.get(GLOBAL_BINDING_ID),
            Some(&GlobalShortcutStatus::Conflict)
        );
        h.backend.clear_failures();
        h.coordinator.retry();
        assert_eq!(
            h.coordinator.snapshot().statuses.get(GLOBAL_BINDING_ID),
            Some(&GlobalShortcutStatus::Active)
        );
        assert_eq!(h.backend.ids(), vec![shortcut.id()]);
    }

    #[test]
    fn startup_reconcile_reports_conflict_from_persisted_document() {
        let h = harness(PlatformKind::Windows);
        let binding = default_binding();
        save_global_shortcuts_to_path(&h.dir, &doc(binding.clone())).unwrap();
        let shortcut = shortcut_of(&binding, PlatformKind::Windows);
        h.backend
            .fail_for(shortcut, BackendError::Conflict("already registered".into()));
        h.coordinator.load_document().unwrap();
        h.coordinator.reconcile();
        let snapshot = h.coordinator.snapshot();
        assert_eq!(snapshot.statuses.get(GLOBAL_BINDING_ID), Some(&GlobalShortcutStatus::Conflict));
        assert_eq!(snapshot.document.bindings.len(), 1, "config preserved");
    }

    #[test]
    fn invalid_accelerator_is_rejected_before_touching_backend() {
        let h = harness(PlatformKind::Windows);
        let bad = global_binding(chord(false, true, false, false, "f"), Some("KeyF"));
        let result = h.coordinator.apply_document(doc(bad));
        match result {
            GlobalShortcutApplyResult::Rejected { rejected, snapshot } => {
                assert_eq!(rejected.state, GlobalShortcutStatus::Invalid { detail: "modifierRequired".into() });
                assert!(snapshot.document.bindings.is_empty());
            }
            other => panic!("expected rejected, got {other:?}"),
        }
        assert_eq!(h.backend.register_calls.load(Ordering::SeqCst), 0);
    }
}
