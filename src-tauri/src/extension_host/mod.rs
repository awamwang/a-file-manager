// SPDX-License-Identifier: GPL-3.0-or-later
//! Feature Pack 宿主：本机 pack 的安装/启停/贡献聚合（ADR 0012 / 0022）。
//! 遗留 vNext 扩展宿主（marketplace / JS-UI command / fs provider 钩子）已移除，
//! 「能力扩展」唯一单元即 Feature Pack。

mod activation;
mod commands;
pub mod deps;
mod dev_link;
/// 本地模拟 feed 的端到端安装测试（真 HTTP + 真 zip + 真校验）。
#[cfg(test)]
mod feed_e2e;
pub mod engines;
mod hook_dispatch;
mod host;
mod install_job;
mod managed_binding;
pub(crate) mod pack_fs;
mod platform_support;
pub mod usage_handbook;
mod permissions;
pub mod runtime;
pub mod types;
pub mod types_v2;
pub mod webview_api;
mod webview_doc;

pub use commands::*;
pub use dev_link::*;
