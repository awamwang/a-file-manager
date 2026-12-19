// SPDX-License-Identifier: GPL-3.0-or-later
//! 按需加载（activationEvents 惰性激活）策略（ADR 0037）。
//!
//! 语义：
//! - 每个 pack 有持久化的 `lazyActivation` 开关（默认 `false` = 随应用启动预热，旧语义）。
//! - 开启后，`onStartup` 不再在应用启动 / 启用 / 重载时自动触发：托管 sidecar 不预拉起，
//!   后台守护也不巡检它；直到首次按需事件把 pack 唤醒，本会话内恢复正常的守护语义。
//! - 按需事件包括：打开 pack 的 Webview 页面（`onView:<webviewId>`）、触发其动作按钮
//!   （`onCommand:<hookEvent>`）、显式启动服务（`onDemand`）。
//! - 命中规则见 [`event_triggers_activation`]；只声明 `onStartup` 的存量包在惰性模式下
//!   任何按需事件都可唤醒（把启动推迟到首次使用）。

/// 惰性 pack 是否允许随应用启动 / 由守护自动拉起：非惰性恒可，惰性需先被事件唤醒。
pub fn should_auto_start(lazy_activation: bool, activated: bool) -> bool {
    !lazy_activation || activated
}

/// 事件是否命中 pack 声明的 `activationEvents`。
///
/// - `onDemand`（显式启动 / ensure）永远命中：用户明确要用，不因声明被拦。
/// - 空声明 = 不限制触发。
/// - `*` 通配。
/// - 精确匹配事件名（`onView:<webviewId>` / `onCommand:<hookEvent>`）。
/// - 声明了 `onStartup` 的 pack：启动被惰性推迟，任何按需事件都可唤醒它
///   （兼容只写 `["onStartup"]` 的存量包）。
pub fn event_triggers_activation(declared: &[String], event: &str) -> bool {
    if event == "onDemand" {
        return true;
    }
    if declared.is_empty() {
        return true;
    }
    if declared.iter().any(|d| d == "*" || d == event) {
        return true;
    }
    declared.iter().any(|d| d == "onStartup")
        && (event.starts_with("onView:") || event.starts_with("onCommand:"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn eager_packs_always_auto_start() {
        assert!(should_auto_start(false, false));
        assert!(should_auto_start(false, true));
    }

    #[test]
    fn lazy_packs_need_activation_before_auto_start() {
        assert!(!should_auto_start(true, false));
        assert!(should_auto_start(true, true));
    }

    #[test]
    fn explicit_demand_always_activates_even_with_strict_events() {
        let declared = events(&["onView:main"]);
        assert!(event_triggers_activation(&declared, "onDemand"));
        assert!(event_triggers_activation(&[], "onDemand"));
    }

    #[test]
    fn empty_or_wildcard_declarations_accept_any_event() {
        assert!(event_triggers_activation(&[], "onView:main"));
        assert!(event_triggers_activation(&events(&["*"]), "onCommand:hello"));
    }

    #[test]
    fn exact_event_names_match_only_themselves() {
        let declared = events(&["onView:main"]);
        assert!(event_triggers_activation(&declared, "onView:main"));
        assert!(!event_triggers_activation(&declared, "onView:other"));
        assert!(!event_triggers_activation(&declared, "onCommand:hello"));
    }

    #[test]
    fn on_startup_only_packs_wake_on_view_or_command_demand() {
        // 存量自带包只声明 onStartup：惰性模式下 onStartup 被推迟，首次按需事件唤醒。
        let declared = events(&["onStartup"]);
        assert!(event_triggers_activation(&declared, "onView:main"));
        assert!(event_triggers_activation(&declared, "onCommand:hello"));
        assert!(!event_triggers_activation(&declared, "onSomethingElse"));
    }
}
