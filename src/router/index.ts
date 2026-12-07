// SPDX-License-Identifier: GPL-3.0-or-later

import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import { AI_ADDON_ENABLED } from "../config/flavor.ts";
import { applyFeaturePackRoutes } from "../state/featurePack/contributions.ts";
// Default startup page stays eager; other routes are lazy (AIA-182).
import NavigatorView from "../views/NavigatorView.vue";

const routes: RouteRecordRaw[] = [
  { path: "/", redirect: "/navigator" },
  // Health / Search(Discovery) are Settings subsections; keep legacy paths as redirects.
  { path: "/health", redirect: "/settings/health" },
  {
    path: "/discovery",
    redirect: (to) => ({
      path: "/settings/discovery",
      query: to.query,
      hash: to.hash,
    }),
  },
  { path: "/navigator", name: "navigator", component: NavigatorView },
  {
    path: "/help",
    name: "help",
    component: () => import("../views/HelpView.vue"),
  },
  {
    path: "/providers",
    redirect: "/extensions/providers",
  },
  {
    path: "/tools",
    redirect: "/extensions/tool-runtime",
  },
  {
    path: "/work-groups",
    name: "work-groups",
    component: () => import("../views/WorkGroupsView.vue"),
  },
  {
    path: "/projects",
    name: "projects",
    component: () => import("../views/ProjectsView.vue"),
  },
  {
    path: "/extensions",
    name: "extensions",
    component: () => import("../views/ExtensionsView.vue"),
  },
  // dashboard 即 /extensions 基路径；补重定向，避免无 catch-all 时直接访问 /extensions/dashboard 空白。
  { path: "/extensions/dashboard", redirect: "/extensions" },
  // 旧的 overview / installed / store 分区已合并为 Dashboard + Packs；保留重定向，
  // 并把 `?pack`/`?install` 深链透传到 Packs，避免历史链接落到空白页。
  { path: "/extensions/overview", redirect: "/extensions" },
  {
    path: "/extensions/installed",
    redirect: (to) => ({ path: "/extensions/packs", query: to.query }),
  },
  {
    path: "/extensions/store",
    redirect: (to) => ({ path: "/extensions/packs", query: to.query }),
  },
  {
    path: "/extensions/packs",
    name: "extensions-packs",
    component: () => import("../views/ExtensionsView.vue"),
  },
  {
    path: "/extensions/providers",
    name: "extensions-providers",
    component: () => import("../views/ExtensionsView.vue"),
  },
  {
    path: "/extensions/config",
    name: "extensions-config",
    component: () => import("../views/ExtensionsView.vue"),
  },
  {
    path: "/extensions/tool-runtime",
    name: "extensions-tool-runtime",
    component: () => import("../views/ExtensionsView.vue"),
  },
  {
    path: "/extensions/knowledge",
    name: "extensions-knowledge",
    component: () => import("../views/ExtensionsView.vue"),
  },
  // Pack 贡献的分区 id 由各扩展自带（如 file-gateway），壳不预先知道。
  // 没有这条兜底时点击它们会 push 到无匹配路由 → RouterView 渲染空，整页消失。
  // ExtensionsView 自己把未知 id 收敛到 overview，不会把用户丢进死路。
  {
    path: "/extensions/:section",
    name: "extensions-section",
    component: () => import("../views/ExtensionsView.vue"),
  },
  {
    path: "/settings",
    name: "settings",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/health",
    name: "settings-health",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/discovery",
    name: "discovery",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/file-types",
    name: "settings-file-types",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/extensions",
    redirect: "/extensions/config",
  },
  {
    path: "/settings/shortcuts",
    name: "settings-shortcuts",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/favorites",
    name: "settings-favorites",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/open-tools",
    name: "settings-open-tools",
    component: () => import("../views/SettingsView.vue"),
  },
  {
    path: "/settings/about",
    name: "settings-about",
    component: () => import("../views/SettingsView.vue"),
  },
];

if (AI_ADDON_ENABLED) {
  routes.splice(routes.findIndex((r) => r.path === "/projects") + 1, 0, {
    path: "/ai",
    name: "ai",
    component: () => import("../views/AiView.vue"),
  });
}

const router = createRouter({
  // Honour Vite's public base URL so the SPA also routes correctly when served
  // under a sub-path (e.g. webdemo at /demo/). In production (Tauri) BASE_URL
  // is "/", which is identical to createWebHistory() — behaviour unchanged.
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
});

/** 将 builtinEntries 已映射的 Pack 路由动态挂到壳上；Soft Reload 时先卸过期项。 */
export function registerFeaturePackRoutes(): void {
  applyFeaturePackRoutes(router);
}

export default router;
