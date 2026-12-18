// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared validation for user-authored display names (Work Group, Project,
//! AI Provider, MCP catalog entry). The frontend keeps an equivalent pure
//! helper (`src/state/displayName.ts`) for immediate feedback; this module is
//! the authoritative layer that every rename / upsert command passes through.

/// Per-name character caps; keep in sync with `src/state/displayName.ts`.
pub const MAX_WORK_GROUP_NAME: usize = 40;
pub const MAX_PROJECT_DISPLAY_NAME: usize = 60;
pub const MAX_PROVIDER_DISPLAY_NAME: usize = 40;
pub const MAX_MCP_CATALOG_DISPLAY_NAME: usize = 60;
/// Default used when a caller has no domain-specific cap.
pub const MAX_DISPLAY_NAME: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayNameError {
    Empty,
    ControlChar,
    TooLong,
}

impl DisplayNameError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Empty => "NAME_EMPTY",
            Self::ControlChar => "NAME_CONTROL_CHAR",
            Self::TooLong => "NAME_TOO_LONG",
        }
    }
}

/// Trim surrounding whitespace and reject names that cannot be rendered as a
/// single label. Control characters (including CR/LF) are not allowed, and the
/// name must fit within `max_chars` Unicode scalar values.
pub fn validate_display_name(name: &str, max_chars: usize) -> Result<String, DisplayNameError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(DisplayNameError::Empty);
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(DisplayNameError::ControlChar);
    }
    if trimmed.chars().count() > max_chars {
        return Err(DisplayNameError::TooLong);
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        validate_display_name, DisplayNameError, MAX_PROJECT_DISPLAY_NAME,
        MAX_WORK_GROUP_NAME,
    };

    #[test]
    fn trims_and_accepts_unicode_display_names() {
        assert_eq!(
            validate_display_name("  项目 Alpha  ", MAX_WORK_GROUP_NAME).unwrap(),
            "项目 Alpha"
        );
        assert_eq!(
            validate_display_name("Café ☕", MAX_WORK_GROUP_NAME).unwrap(),
            "Café ☕"
        );
    }

    #[test]
    fn rejects_empty_and_whitespace_only() {
        assert_eq!(
            validate_display_name("", MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::Empty)
        );
        assert_eq!(
            validate_display_name("  \t ", MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::Empty)
        );
    }

    #[test]
    fn rejects_control_characters_and_line_breaks() {
        assert_eq!(
            validate_display_name("a\nb", MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::ControlChar)
        );
        assert_eq!(
            validate_display_name("a\u{0000}b", MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::ControlChar)
        );
    }

    #[test]
    fn length_counts_unicode_scalar_values_at_the_boundary() {
        let at_limit = "项".repeat(MAX_WORK_GROUP_NAME);
        let over_limit = "项".repeat(MAX_WORK_GROUP_NAME + 1);
        assert_eq!(
            validate_display_name(&at_limit, MAX_WORK_GROUP_NAME).unwrap(),
            at_limit
        );
        assert_eq!(
            validate_display_name(&over_limit, MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::TooLong)
        );
    }

    #[test]
    fn domain_limits_are_applied_per_call_site() {
        let name = "x".repeat(MAX_WORK_GROUP_NAME + 1);
        assert_eq!(
            validate_display_name(&name, MAX_WORK_GROUP_NAME),
            Err(DisplayNameError::TooLong)
        );
        assert!(validate_display_name(&name, MAX_PROJECT_DISPLAY_NAME).is_ok());
    }
}
