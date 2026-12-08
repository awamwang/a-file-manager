// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Feature Pack 贡献注册表：拉取已启用 Pack 的侧栏/路由/命令，供壳在启动时合并。
 */

import { invoke } from "@tauri-apps/api/core";
import { ref, shallowRef } from "vue";
import type { RouteRecordRaw, Router } from "vue-router";
import type { AppCommand } from "../../commands/types.ts";
import type { SideNavItem } from "../../shell/sideNav.ts";
import { AI_ADDON_ENABLED } from "../../config/flavor.ts";
import { builtinEntries } from "./builtinEntries.ts";
import { isPackPageEntry as entryIsPackPage } from "./contributionEntry.ts";

/** 宿主已注册的 builtin entry 集合，供入口解析 seam 使用。 */
const KNOWN_BUILTIN_ENTRIES: ReadonlySet<string> = new Set(Object.keys(builtinEntries));

export type FeaturePackSideNavContribution = {
  id: string;
  labelKey: string;
  to: string;
  order: number;
};

export type FeaturePackRouteContribution = {
  path: string;
  name: string;
  entry: string;
};

export type FeaturePackCommandContribution = {
  id: string;
  labelKey: string;
  route?: string | null;
};

export type FeaturePackSidecarContribution = {
  id: string;
  command: string;
  args: string[];
  workingDirRel?: string | null;
};

export type FeaturePackSearchEntryContribution = {
  id: string;
  labelKey: string;
  keywords: string[];
  route: string;
  /** 聚合时由宿主写入。 */
  packId?: string | null;
  packName?: string | null;
};

/** Pack 贡献的扩展页分区（ADR-0023）：在 ExtensionsView 内注入一个 section。 */
export type FeaturePackExtensionsSectionContribution = {
  id: string;
  labelKey: string;
  /** builtinEntries 中的组件加载键。 */
  entry: string;
  order: number;
  /** 聚合时由宿主写入来源 Pack id（= 商店 bid），用于分区排序。 */
  packId?: string | null;
};

/** v2（afm-extension.1）：Webview 页面贡献。仅扩展自己的页面 + 扩展设置页（ADR 0037）。 */
export type FeaturePackWebviewContribution = {
  id: string;
  title: string;
  titleKey?: string | null;
  /** 相对 pack 根的 Webview 入口（HTML）。 */
  entry: string;
  place: "extensionPage" | "settingsPage";
  order: number;
  /** 该页面允许调用的宿主命令（后端按白名单校验过）。缺省 = 只能静态展示。 */
  permissions?: string[];
  /** 该页面允许订阅的宿主事件。 */
  events?: string[];
  /** 聚合时由宿主写入来源 Pack id。 */
  packId?: string | null;
};

/** v2：钩子订阅项。`event` 由宿主定义，`handler` 为插件入口函数名。 */
export type FeaturePackHookContribution = {
  event: string;
  handler: string;
  /** 聚合时由宿主写入来源 Pack id。 */
  packId: string;
};

/** Pack 声明的配置项（发现机制）：服务配置页据此自动渲染。`settingKey` 由宿主解析为生效 key。 */
export type FeaturePackConfigContribution = {
  id: string;
  title: string;
  titleKey?: string | null;
  description: string;
  descriptionKey?: string | null;
  kind: "string" | "secret" | "number" | "boolean" | "enum";
  enumValues?: string[] | null;
  required: boolean;
  managedReadonly: boolean;
  default?: string | null;
  env?: string | null;
  settingKey?: string | null;
  order: number;
  /** 聚合时由宿主写入，供按 pack 分组渲染。 */
  packId?: string | null;
  /** 聚合时由宿主写入，分组卡片标题。 */
  packName?: string | null;
};

export type AggregatedContributions = {
  sideNav: FeaturePackSideNavContribution[];
  routes: FeaturePackRouteContribution[];
  commands: FeaturePackCommandContribution[];
  sidecars: FeaturePackSidecarContribution[];
  config: FeaturePackConfigContribution[];
  search: FeaturePackSearchEntryContribution[];
  extensionsSections: FeaturePackExtensionsSectionContribution[];
  /** v2：Webview 页面与钩子订阅。旧清单为空。 */
  webviews: FeaturePackWebviewContribution[];
  hooks: FeaturePackHookContribution[];
};

const EMPTY_CONTRIBUTIONS: AggregatedContributions = {
  sideNav: [],
  routes: [],
  commands: [],
  sidecars: [],
  config: [],
  search: [],
  extensionsSections: [],
  webviews: [],
  hooks: [],
};

/** 响应式贡献缓存：整体替换 .value 触发 panelCommands / 侧栏等 computed 重算（无需 remount）。 */
const cached = shallowRef<AggregatedContributions>(EMPTY_CONTRIBUTIONS);

/**
 * 工具运行时扩展分区贡献（entry `builtin:tool-runtime`）。
 * 响应式：搜索面板工具源据此决定源与 chip 是否参与（Pack 未启用 → null）。
 * ADR-0023: 从路由贡献改为 extensionsSection 贡献。
 */
export const toolRuntimeRouteContribution = ref<FeaturePackExtensionsSectionContribution | null>(
  null,
);

function syncToolRuntimeRouteContribution(): void {
  toolRuntimeRouteContribution.value =
    cached.value.extensionsSections.find((s) => s.entry === "builtin:tool-runtime") ??
    null;
}

/** 启用 Pack 的搜索面板静态条目（已过滤非法/未知路由）；响应式供扩展源消费。 */
export const searchExtras = ref<FeaturePackSearchEntry[]>([]);

/**
 * 启用 Pack 的扩展页动态分区（ADR-0023）；hydrate 时同步。
 * 响应式：ExtensionsView 据此合并左侧导航，Pack 启用/禁用后无需 remount 即更新。
 */
export const extensionsSectionExtras = ref<FeaturePackExtensionsSectionContribution[]>([]);

/**
 * 启用 Pack 声明的配置项（发现机制）；响应式供服务配置页渲染。
 * 仅保留解析出生效 settingKey 的项（缺 id/settingKey 的脏声明过滤掉）。
 */
export const configExtras = ref<FeaturePackConfigContribution[]>([]);

/** 搜索面板「扩展」源的 Pack 静态条目（副标题显示 Pack 名）。 */
export type FeaturePackSearchEntry = {
  id: string;
  labelKey: string;
  keywords: string[];
  route: string;
  packId: string;
  packName: string;
};

/**
 * Pack 静态搜索条目 → 扩展源条目（过滤缺 id/labelKey/route 与不可解析路由）；
 * 供 `getSearchExtras` 与测试消费。
 */
export function toFeaturePackSearchEntries(
  entries: readonly FeaturePackSearchEntryContribution[],
  isResolvable: (route: string) => boolean,
): FeaturePackSearchEntry[] {
  return entries
    .filter(
      (entry) =>
        !!entry &&
        !!entry.id &&
        !!entry.labelKey &&
        !!entry.route &&
        isResolvable(entry.route),
    )
    .map((entry) => ({
      id: entry.id,
      labelKey: entry.labelKey,
      keywords: Array.isArray(entry.keywords) ? entry.keywords : [],
      route: entry.route,
      packId: entry.packId ?? "",
      packName: entry.packName ?? "",
    }));
}

/** Pack 静态搜索条目（过滤非法/未知路由）；供扩展源与测试消费。 */
export function getSearchExtras(): FeaturePackSearchEntry[] {
  return toFeaturePackSearchEntries(cached.value.search, isResolvableCommandRoute);
}

function syncSearchExtras(): void {
  searchExtras.value = getSearchExtras();
}

function syncExtensionsSectionExtras(): void {
  extensionsSectionExtras.value = getExtensionsSectionExtras();
}

function syncConfigExtras(): void {
  configExtras.value = getConfigExtras();
}

/** 已通过 addRoute 挂上的 Pack 路由 name，Soft Reload 时卸载不再启用的项。 */
const registeredPackRouteNames = new Set<string>();

function packRouteName(extra: RouteRecordRaw): string | null {
  return typeof extra.name === "string" && extra.name.length > 0
    ? extra.name
    : null;
}

/** 与壳 `router/index.ts` 静态表一致的核心路径（含 AI 门控）。 */
function coreShellRoutePaths(): Set<string> {
  const paths = new Set([
    "/",
    "/health",
    "/navigator",
    "/discovery",
    "/providers",
    "/tools",
    "/work-groups",
    "/projects",
    "/extensions",
    "/settings",
    "/settings/health",
    "/settings/discovery",
    "/settings/shortcuts",
    "/settings/favorites",
    "/settings/open-tools",
    "/settings/extensions",
    "/extensions/dashboard",
    "/extensions/packs",
    "/extensions/providers",
    "/extensions/tool-runtime",
  ]);
  if (AI_ADDON_ENABLED) {
    paths.add("/ai");
  }
  return paths;
}

/** Pack 页面入口解析委托给 contributionEntry module。 */
function isPackPageEntry(entry: string | null | undefined): boolean {
  return entryIsPackPage(entry, KNOWN_BUILTIN_ENTRIES);
}

/** 核心路由 + 将于 `builtinEntries` 注册的 Pack 路由路径。 */
function resolvableContributionPaths(): Set<string> {
  const paths = coreShellRoutePaths();
  for (const route of cached.value.routes) {
    if (!route.path || !isPackPageEntry(route.entry)) continue;
    paths.add(route.path);
  }
  return paths;
}

/** 扩展页有 `/extensions/:section` 兜底路由，任何子分区路径都可解析。 */
function isShellRoutePath(path: string): boolean {
  return path.startsWith("/extensions/") || resolvableContributionPaths().has(path);
}

function isResolvableNavTo(to: string): boolean {
  return isShellRoutePath(to);
}

function isResolvableCommandRoute(route: string | null | undefined): boolean {
  if (route == null) return true;
  if (route === "") return false;
  return isShellRoutePath(route);
}

function normalizeContributions(
  raw: Partial<AggregatedContributions> | null | undefined,
): AggregatedContributions {
  return {
    sideNav: Array.isArray(raw?.sideNav) ? raw.sideNav : [],
    routes: Array.isArray(raw?.routes) ? raw.routes : [],
    commands: Array.isArray(raw?.commands) ? raw.commands : [],
    sidecars: Array.isArray(raw?.sidecars) ? raw.sidecars : [],
    config: Array.isArray(raw?.config) ? raw.config : [],
    search: Array.isArray(raw?.search) ? raw.search : [],
    extensionsSections: Array.isArray(raw?.extensionsSections) ? raw.extensionsSections : [],
    webviews: Array.isArray(raw?.webviews) ? raw.webviews : [],
    hooks: Array.isArray(raw?.hooks) ? raw.hooks : [],
  };
}

/** 已启用 Pack 的侧栏贡献（含 `order`，由侧栏按序插入）；未知 `to` 不暴露。 */
export function getSideNavExtras(): SideNavItem[] {
  return cached.value.sideNav
    .filter((item) => item.to && isResolvableNavTo(item.to))
    .map((item) => ({
      id: item.id,
      labelKey: item.labelKey,
      to: item.to,
      order: item.order,
    }));
}

/** v2：已启用扩展的 Webview 页面（按 order 排序）。 */
export function getWebviewExtras(): FeaturePackWebviewContribution[] {
  return [...cached.value.webviews].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  );
}

/** v2：某扩展（缺省为全部）声明的钩子订阅，按 (packId, event) 稳定排序。 */
export function getHookExtras(packId?: string): FeaturePackHookContribution[] {
  const all = cached.value.hooks.filter((h) => h.event && h.handler);
  const scoped = packId ? all.filter((h) => h.packId === packId) : all;
  return [...scoped].sort(
    (a, b) => a.packId.localeCompare(b.packId) || a.event.localeCompare(b.event),
  );
}

/** v2：触发某扩展的钩子（按钮点击 → Extension Host → 插件代码）。 */
export async function invokeExtensionHook(
  packId: string,
  event: string,
  payload: unknown = null,
): Promise<unknown> {
  return invoke<unknown>("extension_host_invoke_hook", { packId, event, payload });
}

/** Pack 贡献的扩展页分区（ADR-0023），按来源 Pack id（商店 bid）排序，其次按 `order`；
 *  已过滤 entry 未注册的项。 */
export function getExtensionsSectionExtras(): FeaturePackExtensionsSectionContribution[] {
  return cached.value.extensionsSections
    .filter((s) => s.id && s.labelKey && isPackPageEntry(s.entry))
    .sort((a, b) => {
      const pa = a.packId ?? "";
      const pb = b.packId ?? "";
      if (pa !== pb) return pa.localeCompare(pb);
      return a.order - b.order;
    });
}

/** 启用 Pack 声明的配置项（已过滤缺 id/settingKey 的脏声明），按 (packId, order, id) 稳定排序。 */
export function getConfigExtras(): FeaturePackConfigContribution[] {
  return cached.value.config
    .filter((item) => item.id && item.settingKey)
    .sort((a, b) => {
      const pa = a.packId ?? "";
      const pb = b.packId ?? "";
      if (pa !== pb) return pa.localeCompare(pb);
      if (a.order !== b.order) return a.order - b.order;
      return a.id.localeCompare(b.id);
    });
}

/** 按 `entry` 生成可注册路由：builtin 用内置组件，webview 统一落回扩展页容器。 */
export function getRouteExtras(): RouteRecordRaw[] {
  const extras: RouteRecordRaw[] = [];
  for (const item of cached.value.routes) {
    if (!item.path || !isPackPageEntry(item.entry)) continue;
    const loader = builtinEntries[item.entry!] ?? (() => import("../../views/ExtensionsView.vue"));
    extras.push({
      path: item.path,
      name: item.name,
      component: loader,
    });
  }
  return extras;
}

/** 对齐命令面板条目：打开贡献中的 `route`。 */
export function getCommandExtras(deps: {
  router: Pick<Router, "push">;
  t: (key: string) => string;
}): AppCommand[] {
  return cached.value.commands
    .filter((cmd) => isResolvableCommandRoute(cmd.route))
    .map((cmd) => ({
    id: cmd.id,
    title: deps.t(cmd.labelKey),
    group: "View",
    keywords: [cmd.id, cmd.route ?? ""].filter((token) => token.length > 0),
    run: () => {
      if (cmd.route) {
        void deps.router.push(cmd.route);
      }
    },
  }));
}

/** 按当前启用贡献同步 Pack 路由：先卸载过期项，再挂上现有项。 */
export function applyFeaturePackRoutes(router: Router): void {
  const extras = getRouteExtras();
  const nextNames = new Set<string>();
  for (const extra of extras) {
    const name = packRouteName(extra);
    if (name) nextNames.add(name);
  }
  for (const name of [...registeredPackRouteNames]) {
    if (!nextNames.has(name)) {
      if (router.hasRoute(name)) {
        router.removeRoute(name);
      }
      registeredPackRouteNames.delete(name);
    }
  }
  const existingPaths = new Set(router.getRoutes().map((route) => route.path));
  for (const extra of extras) {
    const name = packRouteName(extra);
    if (name && router.hasRoute(name)) continue;
    if (typeof extra.path === "string" && existingPaths.has(extra.path)) continue;
    router.addRoute(extra);
    if (typeof extra.path === "string") existingPaths.add(extra.path);
    if (name) registeredPackRouteNames.add(name);
  }
}

/** 从 Host 拉取已启用 Pack 贡献，并合并进侧栏与路由。 */
export async function hydrateFeaturePackContributions(): Promise<void> {
  try {
    cached.value = normalizeContributions(
      await invoke<AggregatedContributions>("extension_host_list_contributions"),
    );
  } catch {
    // 拉取失败时保留上次贡献，避免 Soft Reload 清空已合并项。
  }
  syncToolRuntimeRouteContribution();
  syncSearchExtras();
  syncExtensionsSectionExtras();
  syncConfigExtras();
  const { applyFeaturePackSideNav } = await import("../../shell/sideNav.ts");
  applyFeaturePackSideNav();
  const { registerFeaturePackRoutes } = await import("../../router/index.ts");
  registerFeaturePackRoutes();
}
