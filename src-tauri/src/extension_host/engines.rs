// SPDX-License-Identifier: GPL-3.0-or-later
//! 运行时版本适配（ADR 0037 §4）。
//!
//! 插件在 `engines.python` 声明所需 Python 版本范围；宿主优先探测平台
//! Python，满足即用，否则由 provisioning 自装固定版本兜底。本模块只负责
//! 「解析范围 + 探测版本 + 判定是否满足」，不涉及下载/安装。

use std::cmp::Ordering;

/// 简化版本号：只关心 major.minor（Python 版本够用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Version {
    pub major: u32,
    pub minor: u32,
}

impl Version {
    fn cmp_key(&self) -> (u32, u32) {
        (self.major, self.minor)
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp_key().cmp(&other.cmp_key()))
    }
}

/// 解析 `X` / `X.Y` / `X.Y.Z`；缺 minor 视为 0，忽略 patch。
pub fn parse_version(text: &str) -> Result<Version, String> {
    let trimmed = text.trim();
    let mut parts = trimmed.split('.');
    let major = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("invalid version '{text}'"))?
        .parse::<u32>()
        .map_err(|_| format!("invalid version '{text}'"))?;
    let minor = match parts.next() {
        Some(seg) => seg
            .parse::<u32>()
            .map_err(|_| format!("invalid version '{text}'"))?,
        None => 0,
    };
    Ok(Version { major, minor })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Ge,
    Gt,
    Le,
    Lt,
    Eq,
}

#[derive(Debug, Clone, Copy)]
struct Constraint {
    op: Op,
    version: Version,
}

/// 逗号分隔的约束集合，例如 `>=3.12,<4`。
#[derive(Debug, Clone, Default)]
pub struct VersionRange {
    constraints: Vec<Constraint>,
}

impl VersionRange {
    /// 解析版本范围；空字符串表示不限。
    pub fn parse(spec: &str) -> Result<Self, String> {
        let mut constraints = Vec::new();
        for raw in spec.split(',') {
            let part = raw.trim();
            if part.is_empty() {
                continue;
            }
            let (op, rest) = if let Some(rest) = part.strip_prefix(">=") {
                (Op::Ge, rest)
            } else if let Some(rest) = part.strip_prefix("<=") {
                (Op::Le, rest)
            } else if let Some(rest) = part.strip_prefix('>') {
                (Op::Gt, rest)
            } else if let Some(rest) = part.strip_prefix('<') {
                (Op::Lt, rest)
            } else if let Some(rest) = part.strip_prefix('=') {
                (Op::Eq, rest)
            } else {
                (Op::Eq, part)
            };
            constraints.push(Constraint {
                op,
                version: parse_version(rest.trim())?,
            });
        }
        Ok(VersionRange { constraints })
    }

    /// 是否为空（= 不限）。
    #[allow(dead_code)] // 仅测试使用
    pub fn is_unbounded(&self) -> bool {
        self.constraints.is_empty()
    }

    /// 判断某版本是否满足全部约束。
    pub fn satisfies(&self, version: Version) -> bool {
        self.constraints.iter().all(|c| match c.op {
            Op::Ge => version >= c.version,
            Op::Gt => version > c.version,
            Op::Le => version <= c.version,
            Op::Lt => version < c.version,
            Op::Eq => version == c.version,
        })
    }
}

/// 探测解释器版本（跑 `python -c` 读 `sys.version_info`）。不可用返回 `None`。
pub fn probe_python_version(interpreter: &str) -> Option<Version> {
    let output = crate::win_process::command(interpreter)
        .args([
            "-c",
            "import sys;print(sys.version_info[0],sys.version_info[1])",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut parts = text.split_whitespace();
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    Some(Version { major, minor })
}

/// 判定结果：驱动宿主的「用平台 / 自装 / 拒绝」三分支。
///
/// 生产接线未落地（ADR 0037：ProvisionShared 自装共享 env 未接线，见 coverage
/// ledger Known gaps）；当前仅测试消费，先 allow 死码告警，接线后移除。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeDecision {
    /// 平台 Python 满足要求，直接用。
    UsePlatform,
    /// 平台不满足（或缺失），需要自装兜底。
    ProvisionShared,
}

/// 根据 `engines.python` 与探测到的平台版本决定下一步。
#[allow(dead_code)]
pub fn decide(
    required: Option<&str>,
    platform: Option<Version>,
) -> Result<RuntimeDecision, String> {
    let Some(spec) = required else {
        // 未声明版本要求：有平台就用，没有就自装。
        return Ok(match platform {
            Some(_) => RuntimeDecision::UsePlatform,
            None => RuntimeDecision::ProvisionShared,
        });
    };
    let range = VersionRange::parse(spec)?;
    match platform {
        Some(v) if range.satisfies(v) => Ok(RuntimeDecision::UsePlatform),
        _ => Ok(RuntimeDecision::ProvisionShared),
    }
}

/// 为插件解析实际使用的 Python 解释器（可注入候选与探测器，便于离线单测）。
///
/// 平台候选按优先级排列：GUI 启动下裸 `python3` 往往是过旧的
/// `/usr/bin/python3`，因此必须逐个探测，选第一个满足 `engines.python`
/// 的解释器，而不是只看默认解释器。
pub fn resolve_python_with<F>(
    engines: &super::types_v2::Engines,
    candidates: &[String],
    probe: F,
) -> Result<String, String>
where
    F: Fn(&str) -> Option<Version>,
{
    let range = match engines.python.as_deref() {
        Some(spec) => Some(VersionRange::parse(spec)?),
        None => None,
    };
    let mut tried = Vec::new();
    for candidate in candidates {
        match probe(candidate) {
            Some(version) if range.as_ref().is_none_or(|r| r.satisfies(version)) => {
                return Ok(candidate.clone());
            }
            Some(version) => tried.push(format!(
                "{candidate} ({}.{})",
                version.major, version.minor
            )),
            None => tried.push(format!("{candidate} (unavailable)")),
        }
    }
    Err(format!(
        "no platform Python for required range '{}'; tried: {}; \
         shared runtime provisioning is not wired yet",
        engines.python.as_deref().unwrap_or("*"),
        if tried.is_empty() {
            "no candidates".to_string()
        } else {
            tried.join(", ")
        }
    ))
}

/// 生产入口：候选来自平台适配层，版本探测走真实进程。
///
/// 按包启动走 `deps::resolve_pack_python`（同时核对随包 ABI）。本函数仍是
/// 只看 `engines.python` 的解析入口，供清单体检与后续 provisioning 复用。
#[allow(dead_code)]
pub fn resolve_python(engines: &super::types_v2::Engines) -> Result<String, String> {
    resolve_python_with(engines, &crate::platform::python_commands(), probe_python_version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_basic_version() {
        assert_eq!(
            parse_version("3.12.1").unwrap(),
            Version {
                major: 3,
                minor: 12
            }
        );
        assert_eq!(
            parse_version("3.12").unwrap(),
            Version {
                major: 3,
                minor: 12
            }
        );
        assert!(parse_version("x.y").is_err());
    }

    #[test]
    fn range_satisfaction() {
        let range = VersionRange::parse(">=3.12,<4").unwrap();
        assert!(range.satisfies(parse_version("3.12").unwrap()));
        assert!(range.satisfies(parse_version("3.13").unwrap()));
        assert!(!range.satisfies(parse_version("3.11").unwrap()));
        assert!(!range.satisfies(parse_version("4.0").unwrap()));
    }

    #[test]
    fn empty_range_is_unbounded() {
        let range = VersionRange::parse("").unwrap();
        assert!(range.is_unbounded());
        assert!(range.satisfies(parse_version("2.7").unwrap()));
    }

    #[test]
    fn exact_pin() {
        let range = VersionRange::parse("3.12").unwrap();
        assert!(range.satisfies(parse_version("3.12").unwrap()));
        assert!(!range.satisfies(parse_version("3.13").unwrap()));
    }

    #[test]
    fn decide_prefers_platform_when_satisfied() {
        let platform = Some(parse_version("3.12").unwrap());
        assert_eq!(
            decide(Some(">=3.12,<4"), platform).unwrap(),
            RuntimeDecision::UsePlatform
        );
    }

    #[test]
    fn decide_provisions_when_platform_too_old() {
        let platform = Some(parse_version("3.11").unwrap());
        assert_eq!(
            decide(Some(">=3.12,<4"), platform).unwrap(),
            RuntimeDecision::ProvisionShared
        );
    }

    #[test]
    fn decide_provisions_when_platform_missing() {
        assert_eq!(
            decide(Some(">=3.12"), None).unwrap(),
            RuntimeDecision::ProvisionShared
        );
    }

    #[test]
    fn decide_uses_platform_when_unconstrained() {
        let platform = Some(parse_version("3.10").unwrap());
        assert_eq!(
            decide(None, platform).unwrap(),
            RuntimeDecision::UsePlatform
        );
    }

    fn engines_range(range: &str) -> super::super::types_v2::Engines {
        super::super::types_v2::Engines {
            python: Some(range.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn resolve_skips_system_python_that_is_too_old() {
        let candidates = vec![
            "python3".to_string(),
            "/Users/demo/.local/bin/python3.12".to_string(),
            "/opt/homebrew/bin/python3.13".to_string(),
        ];
        let found = resolve_python_with(&engines_range(">=3.12,<4"), &candidates, |cmd| match cmd {
            "python3" => Some(parse_version("3.9").unwrap()),
            c if c.ends_with("python3.12") => Some(parse_version("3.12").unwrap()),
            c if c.ends_with("python3.13") => Some(parse_version("3.13").unwrap()),
            _ => None,
        })
        .unwrap();
        assert_eq!(found, "/Users/demo/.local/bin/python3.12");
    }

    #[test]
    fn resolve_reports_every_rejected_candidate() {
        let candidates = vec!["python3".to_string(), "/missing/python3.13".to_string()];
        let err = resolve_python_with(&engines_range(">=3.12,<4"), &candidates, |cmd| {
            if cmd == "python3" {
                Some(parse_version("3.9").unwrap())
            } else {
                None
            }
        })
        .unwrap_err();
        assert!(err.contains("3.9"), "{err}");
        assert!(err.contains("/missing/python3.13 (unavailable)"), "{err}");
    }

    #[test]
    fn resolve_without_range_takes_first_runnable_candidate() {
        let engines = super::super::types_v2::Engines::default();
        let candidates = vec!["/opt/homebrew/bin/python3".to_string(), "python3".to_string()];
        let found = resolve_python_with(&engines, &candidates, |cmd| {
            if cmd.starts_with('/') {
                Some(parse_version("3.13").unwrap())
            } else {
                None
            }
        })
        .unwrap();
        assert_eq!(found, "/opt/homebrew/bin/python3");
    }
}
