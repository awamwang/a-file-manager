// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared validation for user-authored display names (Work Group, Project,
//! AI Provider, MCP catalog entry). The frontend keeps an equivalent pure
//! helper (`src/state/displayName.ts`) for immediate feedback; this module is
//! the authoritative layer that every rename / upsert command passes through.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayNameError {
    Empty,
    ControlChar,
}

impl DisplayNameError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Empty => "NAME_EMPTY",
            Self::ControlChar => "NAME_CONTROL_CHAR",
        }
    }
}

/// Trim surrounding whitespace and reject names that cannot be rendered as a
/// single label. Control characters (including CR/LF) are not allowed.
pub fn validate_display_name(name: &str) -> Result<String, DisplayNameError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(DisplayNameError::Empty);
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(DisplayNameError::ControlChar);
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::{validate_display_name, DisplayNameError};

    #[test]
    fn trims_and_accepts_unicode_display_names() {
        assert_eq!(
            validate_display_name("  项目 Alpha  ").unwrap(),
            "项目 Alpha"
        );
        assert_eq!(validate_display_name("Café ☕").unwrap(), "Café ☕");
    }

    #[test]
    fn rejects_empty_and_whitespace_only() {
        assert_eq!(validate_display_name(""), Err(DisplayNameError::Empty));
        assert_eq!(validate_display_name("  \t "), Err(DisplayNameError::Empty));
    }

    #[test]
    fn rejects_control_characters_and_line_breaks() {
        assert_eq!(
            validate_display_name("a\nb"),
            Err(DisplayNameError::ControlChar)
        );
        assert_eq!(
            validate_display_name("a\u{0000}b"),
            Err(DisplayNameError::ControlChar)
        );
    }
}
