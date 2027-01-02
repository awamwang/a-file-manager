// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 设置页展示归类（FIL-59 / FIL-65）。
 * Schema 键仍全部保留；此处只控制侧栏分区内的分组、排序与默认隐藏。
 */

import type { PlatformCapabilities } from "../config/platform.ts";

export type SettingsUiGroupId =
  | "appearance"
  | "startup"
  | "files"
  | "projects"
  | "features"
  | "safety"
  | "advanced"
  | "preview"
  | "other";

/** 仍写入 schema/document，但设置页默认不展示（能力不丢）。 */
export const SETTINGS_UI_HIDDEN_KEYS = [
  // 设置 → 搜索分区才是黑名单权威编辑入口。
  "core.discoveryBlacklist",
  // 设置 → 搜索分区持有「优先 Everything」，避免常规列表双入口。
  "core.everythingPreferred",
  // v17（ADR 0030）：排序/分组方向由 Navigator 工具栏与右键菜单持有；
  // 旧布尔分组开关已迁移到 core.navigatorGroupBy，仅保留键定义。
  "core.navigatorGroupByType",
  "core.navigatorSortColumn",
  "core.navigatorSortDirection",
  "core.navigatorGroupDirection",
  // ADR 0031: the drill depth is edited from the Navigator toolbar drill menu,
  // so the settings page must not offer a second entry point.
  "core.navigatorDrillDepth",
  // ADR 0046: Quick Tools preferences are remembered by the Flatten / Merge
  // dialogs themselves — the settings page must not offer a second entry point.
  "core.flattenWithParentPrefix",
  "core.flattenDepthLimit",
  "core.mergeStripPrefix",
  // 类型筛选的大类↔扩展名映射：编辑入口在设置 → 文件类型分区。
  "core.typeCategoryExtensions",
  // Providers 页已有网关地址编辑，避免双入口。
  "power.awamGatewayUrl",
  // ADR 0016：知识服务地址/令牌编辑入口在知识库扩展自带页（KnowledgeView 的 PackConfigForm）。
  "power.awamKnowledgeServiceUrl",
  "power.awamKnowledgeServiceToken",
  // 知识库工作副本路径/源 id：编辑入口在知识库扩展自带页。
  "power.awamKnowledgeDataRoot",
  "power.awamKnowledgeSourceId",
  // 保险库三项（脚本路径 / 通道口令 / 源 id）：pack 已声明，编辑入口在知识库扩展自带页，
  // 通用面板不再重复出现（键仍保留，托管时按 pack env 注入 sidecar）。
  "power.awamKnowledgeSecretScript",
  "power.awamKnowledgeSecretAgentToken",
  "power.awamKnowledgeSecretId",
  // 预加载知识库开关：随 knowledge 扩展配置一并管理。
  "power.providerPreloadKnowledge",
  // ADR 0018：语音输入四键的编辑入口在设置 → 搜索板块（SearchSettingsPanel）。
  "power.voiceSearchAutoStart",
  // ADR 0034：快捷键引导总开关的编辑入口在设置 → 快捷键分区顶部，通用列表不重复出现。
  "power.shortcutGuideEnabled",
  "power.sttBaseUrl",
  "power.sttModel",
  "power.sttApiKey",
  // 标题栏调试相位对日常使用噪音大；键仍保留供诊断。
  "experimental.debugStatusInTitlebar",
  // ADR 0035：自动检查更新的开关与「检查/立即更新」同处关于页的更新区块，
  // 拆到通用列表会变成两处拨同一个开关。
  "update.autoCheck",
] as const;

const GROUP_ORDER: SettingsUiGroupId[] = [
  "appearance",
  "startup",
  "files",
  "projects",
  "features",
  "safety",
  "advanced",
  "preview",
  "other",
];

const KEY_GROUP: Record<string, SettingsUiGroupId> = {
  "core.language": "appearance",
  "core.theme": "appearance",
  "core.listDensity": "appearance",
  "core.navigatorViewMode": "appearance",
  "core.navigatorGroupBy": "appearance",

  "core.startupPage": "startup",
  "core.defaultLocation": "startup",
  "core.launchAtStartup": "startup",
  "core.launchAtStartupHidden": "startup",
  "core.closeBehavior": "startup",

  "core.showHidden": "files",
  "core.newTabBehavior": "files",
  "core.trackRecentVisits": "files",
  "core.fileDoubleClickAction": "files",
  "core.newFolderDefaultName": "files",
  "core.newFileDefaultName": "files",

  // FIL-65：项目公共配置（及同类项）单独成组。
  "core.projectsRoot": "projects",

  // everythingPreferred 在设置 → 搜索分区渲染；分组仅供排序/诊断。
  "core.everythingPreferred": "features",
  "core.extensionsEnabled": "features",

  "power.confirmBeforeDelete": "safety",
  "power.perPathOverridesEnabled": "advanced",
  "power.navigatorLoadSystemView": "advanced",
  "power.providerPreloadKnowledge": "advanced",
  // ADR 0016：知识服务地址/令牌在设置 → 扩展能力渲染；分组仅供排序/诊断。
  "power.awamKnowledgeServiceUrl": "advanced",
  "power.awamKnowledgeServiceToken": "advanced",
  "power.awamKnowledgeDataRoot": "advanced",
  "power.awamKnowledgeSourceId": "advanced",
  // ADR 0018：语音输入在设置 → 搜索板块渲染；分组仅供排序/诊断。
  "power.voiceSearchAutoStart": "advanced",
  "power.sttBaseUrl": "advanced",
  "power.sttModel": "advanced",
  "power.sttApiKey": "advanced",
  "power.thumbnailDiskCache": "advanced",

  "experimental.previewPane": "preview",
  "preview.externalProvider": "preview",
};

export function settingsUiGroupForKey(key: string): SettingsUiGroupId {
  return KEY_GROUP[key] ?? "other";
}

export function settingsUiGroupOrder(): readonly SettingsUiGroupId[] {
  return GROUP_ORDER;
}

export function isSettingsUiHiddenKey(key: string): boolean {
  return (SETTINGS_UI_HIDDEN_KEYS as readonly string[]).includes(key);
}

export function settingsUiGroupMessagePath(group: SettingsUiGroupId): string {
  return `settings.groups.${group}`;
}

export function compareSettingsUiKeys(a: string, b: string): number {
  const ga = GROUP_ORDER.indexOf(settingsUiGroupForKey(a));
  const gb = GROUP_ORDER.indexOf(settingsUiGroupForKey(b));
  if (ga !== gb) return ga - gb;
  return a.localeCompare(b);
}

/**
 * macOS port: hide settings whose backend integration does not exist on the
 * host. The schema/document keys are kept (no data loss); only the row is
 * hidden. `caps.os === ""` means the IPC has not answered yet — never hide
 * anything in that state, so Windows / vite-only keep the full settings UI.
 */
export function isPlatformUnsupportedSetting(
  key: string,
  caps: PlatformCapabilities,
): boolean {
  if (!caps.os || caps.os === "windows") return false;
  switch (key) {
    // HKCU Run / LaunchAgent autostart: no implementation on macOS yet.
    case "core.launchAtStartup":
    case "core.launchAtStartupHidden":
      return !caps.nativeAutostart && !caps.registryAutostart;
    // "Prefer Everything" is a Windows-only setting; macOS uses Spotlight (7.21).
    case "core.everythingPreferred":
      return caps.globalSearchEngine !== "everything";
    // Thumbnail disk cache persists `system_thumbnail()` results; macOS has no
    // provider, so the cache stays empty and the stats/clear UI is misleading.
    case "power.thumbnailDiskCache":
      return !caps.systemThumbnails;
    default:
      return false;
  }
}
