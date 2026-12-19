// SPDX-License-Identifier: GPL-3.0-or-later
//! AFM Extension v2 清单模型（ADR 0037）。
//!
//! 与旧 `feature-pack.1`（`types.rs`）并存：旧类型保留用于迁移检测与解析
//! 旧清单；新插件走 `afm-extension.1`。两者共享若干贡献项结构（sideNav /
//! routes / commands / sidecars / config / search / extensionsSections），
//! v2 在此基础上新增 `webviews` 与 `hooks`。

use super::types::{
    CommandContribution, ConfigContribution, ExtensionsSectionContribution, GatewayCompat,
    RouteContribution, SearchEntryContribution, SideNavContribution, SidecarContribution,
};
use serde::{Deserialize, Serialize};

/// 新清单 API 版本。
pub const AFM_EXTENSION_API_VERSION: &str = "afm-extension.1";

/// 旧清单 API 版本（仅用于迁移检测）。
pub const LEGACY_FEATURE_PACK_API_VERSION: &str = "feature-pack.1";

/// 插件执行位置档位（ADR 0037）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionKind {
    /// 代码在 Extension Host v2 进程内运行。
    #[default]
    Script,
    /// 业务代码跑在自己的独立进程（HTTP/MCP），宿主只统一拉起与钩子协议。
    Service,
    /// 只贡献 Webview 页面或设置页，不执行服务代码。
    UiOnly,
}

/// 版本适配声明：插件声明所需的最低宿主 API 与 Python 版本范围。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Engines {
    /// 最低宿主 API 版本，如 `afm-extension.1`。
    #[serde(default)]
    pub afm: String,
    /// 所需 Python 版本范围（semver 风格，如 `>=3.12,<4`）；`None` = 不限。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub python: Option<String>,
}

/// Webview 页面插入位置（ADR 0037：仅扩展自己的页面 + 扩展设置页）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WebviewPlace {
    /// 扩展自己的页面（进入侧栏/路由可见）。
    #[default]
    ExtensionPage,
    /// 扩展设置页内嵌的配置界面。
    SettingsPage,
}

/// Webview 页面贡献项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebviewContribution {
    pub id: String,
    /// 展示标题（i18n key 优先，回退 title）。
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_key: Option<String>,
    /// 相对 pack 根的 Webview 入口（HTML 文件路径）。
    pub entry: String,
    /// 插入位置。
    #[serde(default)]
    pub place: WebviewPlace,
    #[serde(default)]
    pub order: i32,
    /// 该页面允许调用的宿主命令（必须是 `webview_api::ALLOWED_COMMANDS` 的子集）。
    /// 空数组 = 纯静态页面，一个命令都调不了。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    /// 该页面希望订阅的宿主事件（必须是 `webview_api::ALLOWED_EVENTS` 的子集）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<String>,
    /// 聚合时由宿主写入来源 packId（清单内声明无效），前端按它区分页面归属。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack_id: Option<String>,
}

/// 钩子订阅项：`event` 必须是宿主定义的事件点，`handler` 是插件入口里的函数名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookContribution {
    pub event: String,
    pub handler: String,
}

/// v2 贡献聚合。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionContributionsV2 {
    #[serde(default)]
    pub side_nav: Vec<SideNavContribution>,
    #[serde(default)]
    pub routes: Vec<RouteContribution>,
    #[serde(default)]
    pub commands: Vec<CommandContribution>,
    #[serde(default)]
    pub sidecars: Vec<SidecarContribution>,
    #[serde(default)]
    pub config: Vec<ConfigContribution>,
    #[serde(default)]
    pub search: Vec<SearchEntryContribution>,
    #[serde(default)]
    pub extensions_sections: Vec<ExtensionsSectionContribution>,
    #[serde(default)]
    pub webviews: Vec<WebviewContribution>,
    #[serde(default)]
    pub hooks: Vec<HookContribution>,
}

/// `afm-extension.1` 安装清单。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AfmExtensionManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api_version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub extension_kind: ExtensionKind,
    #[serde(default)]
    pub engines: Engines,
    #[serde(default)]
    pub permissions: Vec<String>,
    /// 可选宿主 OS 白名单（如 `["windows"]`）。缺省 = 全平台；宿主在加载与安装时
    /// 按 `platform_support` 判定，不兼容的 pack 不落盘、不启用、不贡献入口。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<String>>,
    /// 激活事件，如 `onCommand:x` / `onView:x` / `onStartup` / `*`。
    /// 按需加载（`lazy_activation`）开启时由宿主按这些事件唤醒；缺省/`*`/`onStartup`
    /// 都接受按需事件（规则见 `activation.rs`）。
    #[serde(default)]
    pub activation_events: Vec<String>,
    /// 脚本入口（相对 pack 根的 `.py`）；script / service 档必填。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main: Option<String>,
    /// 被连接方（网关）的版本兼容区间；语义与旧清单一致，由 `tool_runtime` 在每次
    /// 网关调用前比对。**必须保留**：丢掉它不会报错，只会让版本兼容检查静默失效。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gateway_compat: Option<GatewayCompat>,
    #[serde(default)]
    pub contributions: ExtensionContributionsV2,
}

/// 清单世代：用于迁移检测（ADR 0037 §6）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ManifestGeneration {
    /// `afm-extension.1`，当前模型。
    Current,
    /// `feature-pack.1`，旧模型，需要引导重装。
    LegacyFeaturePack,
    /// 无法识别的版本。
    Unknown,
}

/// 判定清单 `apiVersion` 属于哪一代。
pub fn detect_generation(api_version: &str) -> ManifestGeneration {
    match api_version {
        AFM_EXTENSION_API_VERSION => ManifestGeneration::Current,
        LEGACY_FEATURE_PACK_API_VERSION => ManifestGeneration::LegacyFeaturePack,
        _ => ManifestGeneration::Unknown,
    }
}

impl AfmExtensionManifest {
    /// 校验清单的结构约束：版本、id、档位与入口的一致性。
    pub fn validate(&self) -> Result<(), String> {
        if self.api_version != AFM_EXTENSION_API_VERSION {
            return Err(format!(
                "Unsupported extension apiVersion '{}' (expected {AFM_EXTENSION_API_VERSION})",
                self.api_version
            ));
        }
        if !is_valid_extension_id(&self.id) {
            return Err(format!(
                "Invalid extension id '{}' (must match ^[A-Za-z0-9._-]+$)",
                self.id
            ));
        }
        // script / service 档必须有 main 入口。
        if matches!(
            self.extension_kind,
            ExtensionKind::Script | ExtensionKind::Service
        ) && self
            .main
            .as_deref()
            .map(|m| m.trim().is_empty())
            .unwrap_or(true)
        {
            return Err(format!(
                "extension '{}' is kind {:?} but declares no main entry",
                self.id, self.extension_kind
            ));
        }
        // Webview 入口不得为空。
        for webview in &self.contributions.webviews {
            if webview.entry.trim().is_empty() {
                return Err(format!(
                    "extension '{}' webview '{}' has empty entry",
                    self.id, webview.id
                ));
            }
            // 权限必须在宿主白名单内：装的时候拒绝，好过跑起来才发现被拦。
            for command in &webview.permissions {
                if !super::permissions::webview_command_allowed(command) {
                    return Err(format!(
                        "extension '{}' webview '{}' requests unknown host command '{}'",
                        self.id, webview.id, command
                    ));
                }
            }
            for event in &webview.events {
                if !super::permissions::webview_event_allowed(event) {
                    return Err(format!(
                        "extension '{}' webview '{}' subscribes to unknown host event '{}'",
                        self.id, webview.id, event
                    ));
                }
            }
        }
        // 钩子事件名与处理函数名不得为空。
        for hook in &self.contributions.hooks {
            if hook.event.trim().is_empty() || hook.handler.trim().is_empty() {
                return Err(format!("extension '{}' has a hook with empty event/handler", self.id));
            }
        }
        Ok(())
    }
}

fn is_valid_extension_id(id: &str) -> bool {
    if id == "." || id == ".." {
        return false;
    }
    !id.is_empty()
        && id.bytes().all(|b| {
            matches!(
                b,
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest_json() -> &'static str {
        r#"{
            "id": "awam.demo",
            "name": "Demo",
            "version": "0.1.0",
            "apiVersion": "afm-extension.1",
            "extensionKind": "script",
            "engines": { "afm": "afm-extension.1", "python": ">=3.12,<4" },
            "permissions": ["filesystem.read", "ui.webview"],
            "activationEvents": ["onCommand:demo.hello"],
            "main": "main.py",
            "contributions": {
                "webviews": [
                    {
                        "id": "demo-page",
                        "title": "Demo",
                        "entry": "webview/index.html",
                        "place": "extensionPage",
                        "order": 10
                    }
                ],
                "hooks": [
                    { "event": "onStartup", "handler": "on_startup" },
                    { "event": "onButtonClicked:demo.hello", "handler": "hello" }
                ]
            }
        }"#
    }

    #[test]
    fn manifest_v2_round_trip() {
        let parsed: AfmExtensionManifest = serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.validate().unwrap();
        assert_eq!(parsed.extension_kind, ExtensionKind::Script);
        assert_eq!(parsed.main.as_deref(), Some("main.py"));
        assert_eq!(parsed.contributions.webviews.len(), 1);
        assert_eq!(parsed.contributions.hooks.len(), 2);

        let re = serde_json::to_string(&parsed).unwrap();
        let again: AfmExtensionManifest = serde_json::from_str(&re).unwrap();
        assert_eq!(parsed, again);
        assert!(re.contains("\"extensionKind\""));
        assert!(re.contains("\"activationEvents\""));
        assert!(re.contains("\"place\":\"extensionPage\""));
    }

    #[test]
    fn detect_generation_recognizes_both_versions() {
        assert_eq!(
            detect_generation(AFM_EXTENSION_API_VERSION),
            ManifestGeneration::Current
        );
        assert_eq!(
            detect_generation(LEGACY_FEATURE_PACK_API_VERSION),
            ManifestGeneration::LegacyFeaturePack
        );
        assert_eq!(detect_generation("vnext.1"), ManifestGeneration::Unknown);
    }

    #[test]
    fn script_extension_requires_main() {
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.main = None;
        let err = parsed.validate().unwrap_err();
        assert!(err.contains("no main entry"), "{err}");
    }

    #[test]
    fn ui_only_extension_may_omit_main() {
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.extension_kind = ExtensionKind::UiOnly;
        parsed.main = None;
        parsed.validate().unwrap();
    }

    #[test]
    fn rejects_empty_webview_entry() {
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.contributions.webviews[0].entry = "  ".to_string();
        assert!(parsed.validate().is_err());
    }

    #[test]
    fn rejects_webview_command_outside_host_whitelist() {
        // 装的时候拒绝，好过跑起来才发现页面调不动（错误只在浏览器控制台）。
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.contributions.webviews[0].permissions =
            vec!["extension_host_uninstall_pack".to_string()];
        let err = parsed.validate().unwrap_err();
        assert!(err.contains("unknown host command"), "{err}");
    }

    #[test]
    fn rejects_webview_event_outside_host_whitelist() {
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.contributions.webviews[0].events = vec!["afm:whatever".to_string()];
        let err = parsed.validate().unwrap_err();
        assert!(err.contains("unknown host event"), "{err}");
    }

    #[test]
    fn accepts_whitelisted_webview_permissions_and_events() {
        let mut parsed: AfmExtensionManifest =
            serde_json::from_str(sample_manifest_json()).unwrap();
        parsed.contributions.webviews[0].permissions =
            vec!["managed_dependency_list".to_string(), "settings_set".to_string()];
        parsed.contributions.webviews[0].events =
            vec!["managed-dependency:health-changed".to_string()];
        parsed.validate().unwrap();
    }
}
