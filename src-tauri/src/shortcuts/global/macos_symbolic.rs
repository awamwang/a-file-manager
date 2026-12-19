// SPDX-License-Identifier: GPL-3.0-or-later
//! macOS system symbolic hotkeys via `CopySymbolicHotKeys` (Carbon/HIToolbox).
//!
//! Compatibility strategy (design §5.3):
//! - Best-effort enhancement only; the frontend static reserved table stays
//!   the primary gate. Any failure returns `None` and callers fall back.
//! - The API is documented as not thread-safe and O(hotkeys); only called on
//!   the main thread when the settings page asks for reserved chords.
//! - `kHISymbolicHotKeyEnabled` is documented as CFBoolean but real macOS 15
//!   returns CFNumber -> accept both.
//! - Modifier values may contain undocumented high bits (observed 0x20000) ->
//!   only entries whose bits fit the Carbon modifier mask are trusted.
//! - Non-macOS targets compile the pure data/parser types with an empty list.

// On non-macOS targets this module's data/parser items are kept only so the
// cross-platform unit tests can run; the production call site in `platform.rs`
// is compiled out. Their `dead_code` there is intentional, so silence the lint
// only on non-macOS and keep the check strict on macOS.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use crate::shortcuts::ShortcutChord;

const CMD_KEY: i64 = 0x0100;
const SHIFT_KEY: i64 = 0x0200;
const OPTION_KEY: i64 = 0x0800;
const CONTROL_KEY: i64 = 0x1000;
const KNOWN_MODIFIER_MASK: i64 = CMD_KEY | SHIFT_KEY | OPTION_KEY | CONTROL_KEY;

/// Raw value read from one `CopySymbolicHotKeys` dictionary entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawSymbolicHotKey {
    pub code: i64,
    pub modifiers: i64,
    pub enabled: bool,
}

/// Map a Carbon virtual keycode to the same lowercase chord key the frontend
/// recorder produces from `KeyboardEvent.key` (ABC / US layout).
fn carbon_keycode_to_key(code: i64) -> Option<&'static str> {
    Some(match code {
        0 => "a",
        1 => "s",
        2 => "d",
        3 => "f",
        4 => "h",
        5 => "g",
        6 => "z",
        7 => "x",
        8 => "c",
        9 => "v",
        11 => "b",
        12 => "q",
        13 => "w",
        14 => "e",
        15 => "r",
        16 => "y",
        17 => "t",
        18 => "1",
        19 => "2",
        20 => "3",
        21 => "4",
        22 => "6",
        23 => "5",
        24 => "=",
        25 => "9",
        26 => "7",
        27 => "-",
        28 => "8",
        29 => "0",
        30 => "]",
        31 => "o",
        32 => "u",
        33 => "[",
        34 => "i",
        35 => "p",
        36 => "enter",
        37 => "l",
        38 => "j",
        39 => "'",
        40 => "k",
        41 => ";",
        42 => "\\",
        43 => ",",
        44 => "/",
        45 => "n",
        46 => "m",
        47 => ".",
        48 => "tab",
        49 => "space",
        50 => "`",
        51 => "backspace",
        53 => "escape",
        96 => "f5",
        97 => "f6",
        98 => "f7",
        99 => "f3",
        100 => "f8",
        101 => "f9",
        103 => "f11",
        109 => "f10",
        111 => "f12",
        115 => "home",
        116 => "pageup",
        117 => "delete",
        118 => "f4",
        119 => "end",
        120 => "f2",
        121 => "pagedown",
        122 => "f1",
        123 => "arrowleft",
        124 => "arrowright",
        125 => "arrowdown",
        126 => "arrowup",
        _ => return None,
    })
}

/// Pure filter/convert: enabled entries with only documented Carbon modifier
/// bits and a mappable keycode become canonical (Windows-first) chords, so the
/// frontend can compare them with `chordKey`.
pub fn parse_symbolic_hotkeys(entries: &[RawSymbolicHotKey]) -> Vec<ShortcutChord> {
    let mut chords: Vec<ShortcutChord> = Vec::new();
    for entry in entries {
        if !entry.enabled {
            continue;
        }
        if entry.modifiers == 0 || (entry.modifiers & !KNOWN_MODIFIER_MASK) != 0 {
            continue;
        }
        let Some(key) = carbon_keycode_to_key(entry.code) else {
            continue;
        };
        // Canonical chord: `ctrl` is the command/primary modifier, `meta` is
        // the literal Control key (matches effectiveCtrlMeta on macOS).
        let chord = ShortcutChord {
            key: key.to_string(),
            ctrl: (entry.modifiers & CMD_KEY != 0).then_some(true),
            shift: (entry.modifiers & SHIFT_KEY != 0).then_some(true),
            alt: (entry.modifiers & OPTION_KEY != 0).then_some(true),
            meta: (entry.modifiers & CONTROL_KEY != 0).then_some(true),
        };
        if chords.iter().any(|existing| same_chord(existing, &chord)) {
            continue;
        }
        chords.push(chord);
    }
    chords
}

fn same_chord(a: &ShortcutChord, b: &ShortcutChord) -> bool {
    a.key == b.key
        && a.ctrl.unwrap_or(false) == b.ctrl.unwrap_or(false)
        && a.shift.unwrap_or(false) == b.shift.unwrap_or(false)
        && a.alt.unwrap_or(false) == b.alt.unwrap_or(false)
        && a.meta.unwrap_or(false) == b.meta.unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod ffi {
    use super::RawSymbolicHotKey;
    use std::ffi::{c_char, c_void};

    type OSStatus = i32;
    type CFIndex = isize;
    type Boolean = u8;
    /// `kCFNumberLongLongType`
    const CF_NUMBER_LONG_LONG_TYPE: CFIndex = 11;
    /// `kCFStringEncodingUTF8`
    const CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    /// The `kHISymbolicHotKey*` dictionary keys are C macros expanding to
    /// `CFSTR("...")` (compile-time CFString constants), **not** exported
    /// symbols — declaring them as `extern static` produces undefined symbols
    /// at link time. Build an equivalent CFString from the same literal
    /// instead: CFString hashing/equality is content-based, so it matches the
    /// keys inside the dictionary returned by `CopySymbolicHotKeys`.
    fn make_cf_string(literal: &str) -> *const c_void {
        debug_assert!(!literal.as_bytes().contains(&0));
        unsafe {
            CFStringCreateWithCString(
                std::ptr::null(),
                literal.as_ptr().cast::<c_char>(),
                CF_STRING_ENCODING_UTF8,
            )
        }
    }

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn CopySymbolicHotKeys(out_hot_key_array: *mut *const c_void) -> OSStatus;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> CFIndex;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: CFIndex) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFGetTypeID(value: *const c_void) -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(value: *const c_void) -> Boolean;
        fn CFNumberGetTypeID() -> usize;
        fn CFNumberGetValue(
            number: *const c_void,
            the_type: CFIndex,
            value_ptr: *mut c_void,
        ) -> Boolean;
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> *const c_void;
        fn CFRelease(value: *const c_void);
    }

    fn cf_number_i64(value: *const c_void) -> Option<i64> {
        if value.is_null() {
            return None;
        }
        let mut out: i64 = 0;
        let ok = unsafe {
            CFNumberGetValue(
                value,
                CF_NUMBER_LONG_LONG_TYPE,
                (&mut out as *mut i64).cast::<c_void>(),
            )
        };
        (ok != 0).then_some(out)
    }

    /// Documented as CFBoolean; real macOS 15 returns CFNumber. Accept both.
    fn cf_enabled(value: *const c_void) -> Option<bool> {
        if value.is_null() {
            return None;
        }
        let type_id = unsafe { CFGetTypeID(value) };
        if type_id == unsafe { CFBooleanGetTypeID() } {
            return Some(unsafe { CFBooleanGetValue(value) } != 0);
        }
        if type_id == unsafe { CFNumberGetTypeID() } {
            return cf_number_i64(value).map(|n| n != 0);
        }
        None
    }

    pub fn read_entries() -> Option<Vec<RawSymbolicHotKey>> {
        let mut array: *const c_void = std::ptr::null();
        let status = unsafe { CopySymbolicHotKeys(&mut array) };
        if status != 0 || array.is_null() {
            return None;
        }
        let key_code = make_cf_string("kHISymbolicHotKeyCode");
        let key_modifiers = make_cf_string("kHISymbolicHotKeyModifiers");
        let key_enabled = make_cf_string("kHISymbolicHotKeyEnabled");
        if key_code.is_null() || key_modifiers.is_null() || key_enabled.is_null() {
            unsafe {
                if !key_code.is_null() {
                    CFRelease(key_code);
                }
                if !key_modifiers.is_null() {
                    CFRelease(key_modifiers);
                }
                if !key_enabled.is_null() {
                    CFRelease(key_enabled);
                }
                CFRelease(array);
            }
            return None;
        }
        let count = unsafe { CFArrayGetCount(array) };
        let mut entries = Vec::with_capacity(count.max(0) as usize);
        for index in 0..count {
            let dict = unsafe { CFArrayGetValueAtIndex(array, index) };
            if dict.is_null() {
                continue;
            }
            let code = unsafe { cf_number_i64(CFDictionaryGetValue(dict, key_code)) };
            let modifiers = unsafe { cf_number_i64(CFDictionaryGetValue(dict, key_modifiers)) };
            let enabled = unsafe { cf_enabled(CFDictionaryGetValue(dict, key_enabled)) };
            if let (Some(code), Some(modifiers), Some(enabled)) = (code, modifiers, enabled) {
                entries.push(RawSymbolicHotKey {
                    code,
                    modifiers,
                    enabled,
                });
            }
        }
        unsafe {
            CFRelease(key_code);
            CFRelease(key_modifiers);
            CFRelease(key_enabled);
            CFRelease(array);
        }
        Some(entries)
    }
}

/// Read live system symbolic hotkeys. `None` means the API unavailable/failed
/// and the caller must degrade to the static table.
#[cfg(target_os = "macos")]
pub fn read_symbolic_hotkeys() -> Option<Vec<RawSymbolicHotKey>> {
    ffi::read_entries()
}

#[cfg(not(target_os = "macos"))]
pub fn read_symbolic_hotkeys() -> Option<Vec<RawSymbolicHotKey>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chord_key(chord: &ShortcutChord) -> String {
        let mut parts: Vec<String> = Vec::new();
        if chord.ctrl.unwrap_or(false) {
            parts.push("Ctrl".to_string());
        }
        if chord.shift.unwrap_or(false) {
            parts.push("Shift".to_string());
        }
        if chord.alt.unwrap_or(false) {
            parts.push("Alt".to_string());
        }
        if chord.meta.unwrap_or(false) {
            parts.push("Meta".to_string());
        }
        let main = match chord.key.as_str() {
            "space" => "Space".to_string(),
            "tab" => "Tab".to_string(),
            "escape" => "Esc".to_string(),
            "enter" => "Enter".to_string(),
            "arrowup" => "↑".to_string(),
            "arrowdown" => "↓".to_string(),
            "arrowleft" => "←".to_string(),
            "arrowright" => "→".to_string(),
            other if other.len() == 1 => other.to_ascii_uppercase(),
            other => other.to_string(),
        };
        parts.push(main);
        parts.join("+")
    }

    /// Fixture shaped like the 228-entry read on macOS 15.8.3 (2026-12-18):
    /// ⌘Space (49/0x100/1), ⌘⇧3 (20/0x300/1), ⌥⌘Esc (53/0x900/1),
    /// ⌘Tab (48/0x100/1), plus an undocumented high-bit entry, a disabled
    /// entry and an unmapped keycode.
    fn fixture() -> Vec<RawSymbolicHotKey> {
        vec![
            RawSymbolicHotKey { code: 49, modifiers: 0x100, enabled: true },
            RawSymbolicHotKey { code: 20, modifiers: 0x300, enabled: true },
            RawSymbolicHotKey { code: 53, modifiers: 0x900, enabled: true },
            RawSymbolicHotKey { code: 48, modifiers: 0x100, enabled: true },
            RawSymbolicHotKey { code: 12, modifiers: 0x10100, enabled: true },
            RawSymbolicHotKey { code: 24, modifiers: 0x2100, enabled: false },
            RawSymbolicHotKey { code: 255, modifiers: 0x100, enabled: true },
            RawSymbolicHotKey { code: 1, modifiers: 0, enabled: true },
        ]
    }

    #[test]
    fn parses_enabled_known_bits_into_canonical_chords() {
        let chords = parse_symbolic_hotkeys(&fixture());
        let keys: Vec<String> = chords.iter().map(chord_key).collect();
        assert!(keys.contains(&"Ctrl+Space".to_string()), "{keys:?}");
        assert!(keys.contains(&"Ctrl+Shift+3".to_string()), "{keys:?}");
        assert!(keys.contains(&"Ctrl+Alt+Esc".to_string()), "{keys:?}");
        assert!(keys.contains(&"Ctrl+Tab".to_string()), "{keys:?}");
        // High-bit flag (0x10000) is untrusted -> dropped, even though its low
        // bits look like Ctrl+Q.
        assert!(!keys.contains(&"Ctrl+Q".to_string()), "{keys:?}");
        // Disabled entry dropped.
        assert!(!keys.contains(&"Ctrl+=".to_string()), "{keys:?}");
        // Unmapped keycode and bare modifier-less entry dropped.
        assert_eq!(chords.len(), 4, "{keys:?}");
    }

    #[test]
    fn empty_input_yields_empty_list() {
        assert!(parse_symbolic_hotkeys(&[]).is_empty());
    }

    #[test]
    fn control_flag_maps_to_literal_meta_chord() {
        // ⌃Space (control, not command) becomes canonical Meta+Space.
        let chords = parse_symbolic_hotkeys(&[RawSymbolicHotKey {
            code: 49,
            modifiers: 0x1000,
            enabled: true,
        }]);
        assert_eq!(chords.len(), 1);
        assert_eq!(chord_key(&chords[0]), "Meta+Space");
        assert_eq!(chords[0].meta, Some(true));
        assert_eq!(chords[0].ctrl, None);
    }

    #[test]
    fn c_void_import_used_on_all_targets() {
        // Keep the FFI pointer type exercised on non-mac targets too.
        let _ = std::mem::size_of::<*const std::ffi::c_void>();
    }
}
