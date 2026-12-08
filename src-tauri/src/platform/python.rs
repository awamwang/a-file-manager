// SPDX-License-Identifier: GPL-3.0-or-later
//! Interpreter discovery for Python sidecars (macOS GUI launch).
//!
//! A Finder/Dock launch does not inherit the shell PATH: on macOS the only
//! guaranteed `python3` is `/usr/bin/python3` (3.9 on current systems), while
//! the extension packs require `>=3.12,<4`. This module keeps the *candidate
//! list* pure (given a home directory) so the ordering can be unit-tested,
//! and performs process probing only at the resolution boundary.
//!
//! Rule: OS-specific paths stay in this module. Callers consume either the
//! ordered candidate list (`platform::python_commands`) or the single best
//! generic interpreter (`platform::python_command`).

use once_cell::sync::OnceCell;
use std::path::Path;

fn push_unique(list: &mut Vec<String>, candidate: String) {
    if !list.contains(&candidate) {
        list.push(candidate);
    }
}

/// Ordered candidate commands for a given home directory. Pure: no filesystem
/// or process access, so the contract is executable on every host.
///
/// Order matters — Homebrew first (the common GUI-safe install), then version-
/// suffixed binaries in Homebrew/user-managed locations, then the bare name
/// for nvm/fnm/pyenv setups that do inject PATH.
pub fn candidate_commands(home: Option<&Path>) -> Vec<String> {
    let mut list = Vec::new();
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin"] {
        push_unique(&mut list, format!("{prefix}/python3"));
    }
    // Newest first: a pack requiring >=3.12 must not be pinned to 3.12 by a
    // stale interpreter when 3.13+ is already installed.
    for minor in [13, 12] {
        for prefix in ["/opt/homebrew/bin", "/usr/local/bin"] {
            push_unique(&mut list, format!("{prefix}/python3.{minor}"));
        }
        if let Some(home) = home {
            for dir in [".local/bin", ".pyenv/shims"] {
                let path = home.join(dir).join(format!("python3.{minor}"));
                push_unique(&mut list, path.to_string_lossy().into_owned());
            }
        }
    }
    push_unique(&mut list, "python3".to_string());
    list
}

/// Drop candidates that cannot exist on this host, but always keep the bare
/// name so PATH-managed interpreters still work.
pub fn available_commands(home: Option<&Path>) -> Vec<String> {
    candidate_commands(home)
        .into_iter()
        .filter(|cmd| cmd == "python3" || Path::new(cmd).is_file())
        .collect()
}

/// Parse the output of `python -c 'print(sys.version_info[:2])'` or `-V`.
pub fn parse_version_output(text: &str) -> Option<(u32, u32)> {
    let trimmed = text.trim();
    let numeric = trimmed.strip_prefix("Python ").unwrap_or(trimmed);
    let mut parts = numeric.split(|c: char| c == '.' || c.is_whitespace());
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor))
}

/// Probe one interpreter without shelling out through a user shell.
pub fn probe_version(command: &str) -> Option<(u32, u32)> {
    let output = std::process::Command::new(command)
        .args([
            "-c",
            "import sys;print(sys.version_info[0],sys.version_info[1])",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_version_output(&String::from_utf8_lossy(&output.stdout))
}

/// Generic interpreter for callers that have no `engines.python` range to
/// satisfy (venv creation, placeholder sidecars). Prefer a modern Python, but
/// fall back to whatever is runnable rather than failing outright.
pub fn best_command() -> &'static str {
    static RESOLVED: OnceCell<String> = OnceCell::new();
    RESOLVED
        .get_or_init(|| {
            let candidates = available_commands(crate::platform::home_dir().as_deref());
            if let Some(found) = candidates.iter().find(|cmd| {
                probe_version(cmd).is_some_and(|(major, minor)| major >= 3 && minor >= 12)
            }) {
                return found.clone();
            }
            candidates
                .iter()
                .find(|cmd| probe_version(cmd).is_some())
                .cloned()
                .unwrap_or_else(|| "python3".to_string())
        })
        .as_str()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_commands_are_ordered_and_deduplicated() {
        let home = Path::new("/Users/demo");
        let list = candidate_commands(Some(home));
        assert_eq!(list.first().map(String::as_str), Some("/opt/homebrew/bin/python3"));
        assert!(list.contains(&"/usr/local/bin/python3".to_string()));
        assert!(list.contains(&"/opt/homebrew/bin/python3.13".to_string()));
        assert!(list.contains(&"/Users/demo/.local/bin/python3.12".to_string()));
        assert!(list.contains(&"/Users/demo/.pyenv/shims/python3.12".to_string()));
        assert_eq!(list.last().map(String::as_str), Some("python3"));
        let mut sorted = list.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), list.len(), "candidates must not repeat");
        assert!(list.iter().all(|c| !c.contains('\\')), "POSIX paths only");
    }

    #[test]
    fn available_commands_keeps_bare_name_even_when_absolute_paths_are_missing() {
        let dir = std::env::temp_dir().join(format!("afm-python-{}", std::process::id()));
        let local = dir.join(".local/bin");
        std::fs::create_dir_all(&local).unwrap();
        std::fs::write(local.join("python3.12"), "fake").unwrap();
        let list = available_commands(Some(&dir));
        assert!(list.contains(&local.join("python3.12").to_string_lossy().into_owned()));
        assert_eq!(list.last().map(String::as_str), Some("python3"));
        assert!(!list.contains(&dir.join(".pyenv/shims/python3.13").to_string_lossy().into_owned()));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn parse_version_output_accepts_probe_and_dash_v_forms() {
        assert_eq!(parse_version_output("3 12\n"), Some((3, 12)));
        assert_eq!(parse_version_output("Python 3.13.2\n"), Some((3, 13)));
        assert_eq!(parse_version_output("Python 3.9.6"), Some((3, 9)));
        assert_eq!(parse_version_output("garbage"), None);
        assert_eq!(parse_version_output(""), None);
    }

    #[test]
    fn probe_version_returns_none_for_a_missing_interpreter() {
        assert_eq!(probe_version("/afm/no/such/python3"), None);
    }

    #[test]
    fn best_command_is_stable_and_runnable_or_the_bare_fallback() {
        let first = best_command();
        assert_eq!(first, best_command(), "resolution is cached once");
        assert!(
            first == "python3" || Path::new(first).is_file(),
            "unexpected interpreter: {first}"
        );
    }
}
