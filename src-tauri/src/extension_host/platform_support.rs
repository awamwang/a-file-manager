// SPDX-License-Identifier: GPL-3.0-or-later
//! Pack-level OS compatibility. A v2 manifest may declare `platforms: ["windows"]`
//! when its sidecar depends on OS-only APIs (Ditto uses `winreg` and a Windows
//! registry path). The host — not the UI — is the authority: an unsupported
//! pack must never install, activate or contribute a navigation entry.

/// Prefix kept in `last_error` so a stale install from an older build is visible
/// as unsupported rather than silently enabled after an app update.
pub const UNSUPPORTED_PLATFORM_MARKER: &str = "unsupported-platform:";

/// Empty/absent declaration means universal (legacy packs stay installable).
/// Comparison is case-insensitive so feed authors can write `macOS`.
pub fn supports_os(platforms: Option<&[String]>, os: &str) -> bool {
    match platforms {
        None | Some([]) => true,
        Some(list) => list
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(os)),
    }
}

/// Resolve the host OS through the platform layer; no `#[cfg]` in business code.
pub fn supports_current_os(platforms: Option<&[String]>) -> bool {
    supports_os(platforms, &crate::platform::current().capabilities().os)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn undeclared_or_empty_platforms_are_universal() {
        assert!(supports_os(None, "macos"));
        assert!(supports_os(Some(&[]), "windows"));
    }

    #[test]
    fn windows_only_pack_is_rejected_on_macos() {
        let platforms = list(&["windows"]);
        assert!(supports_os(Some(&platforms), "windows"));
        assert!(!supports_os(Some(&platforms), "macos"));
    }

    #[test]
    fn multi_platform_pack_matches_one_of_the_entries_case_insensitively() {
        let platforms = list(&["windows", "macOS"]);
        assert!(supports_os(Some(&platforms), "macos"));
        assert!(supports_os(Some(&platforms), "WINDOWS"));
        assert!(!supports_os(Some(&platforms), "linux"));
    }

    #[test]
    fn current_host_gate_agrees_with_explicit_os_gate() {
        let os = crate::platform::current().capabilities().os;
        let platforms = list(&[&os]);
        assert!(supports_current_os(Some(&platforms)));
        assert!(!supports_current_os(Some(&list(&["definitely-not-an-os"]))));
    }
}
