// SPDX-License-Identifier: GPL-3.0-or-later
/** Feature Pack 壳合并：侧栏 extras、hydrate IPC、路由/命令接线。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const sideNav = read("src/shell/sideNav.ts");
const contributions = read("src/state/featurePack/contributions.ts");
const builtinEntries = read("src/state/featurePack/builtinEntries.ts");
const router = read("src/router/index.ts");
const registry = read("src/commands/registry.ts");
const main = read("src/main.ts");
const reload = read("src/state/uiReload.ts");
const extensionsInstalled = read("src/components/extensions/ExtensionsInstalledSection.vue");

assert.ok(
  sideNav.includes("getSideNavExtras"),
  "sideNav.ts must call getSideNavExtras",
);
assert.ok(
  sideNav.includes("AI_ADDON_ENABLED"),
  "sideNav must keep AI_ADDON_ENABLED filtering",
);
assert.ok(
  contributions.includes("hydrateFeaturePackContributions"),
  "contributions.ts must export hydrateFeaturePackContributions",
);
assert.ok(
  contributions.includes("extension_host_list_contributions"),
  "hydrate must invoke extension_host_list_contributions",
);
assert.ok(
  contributions.includes("getRouteExtras") && contributions.includes("builtinEntries"),
  "routes register only when entry exists in builtinEntries",
);
assert.ok(
  contributions.includes("resolvableContributionPaths"),
  "contributions must build resolvable path set for shell + pack routes",
);
assert.ok(
  contributions.includes("isResolvableNavTo"),
  "sideNav extras must filter unknown targets",
);
assert.ok(
  contributions.includes("isResolvableCommandRoute"),
  "command extras must filter routes that would 404",
);
assert.ok(
  contributions.includes("AI_ADDON_ENABLED"),
  "resolvable paths must respect AI_ADDON_ENABLED core routes",
);
assert.ok(
  builtinEntries.includes("builtinEntries"),
  "builtinEntries.ts must export entry map",
);
assert.ok(
  router.includes("applyFeaturePackRoutes"),
  "router must register pack routes via applyFeaturePackRoutes",
);
assert.ok(router.includes("AI_ADDON_ENABLED"), "router must keep AI_ADDON_ENABLED");
assert.ok(
  contributions.includes("registeredPackRouteNames"),
  "must track added pack route names",
);
assert.ok(
  contributions.includes("removeRoute") && contributions.includes("addRoute"),
  "re-hydrate must remove stale pack routes before adding current ones",
);
assert.ok(
  contributions.includes("applyFeaturePackSideNav"),
  "hydrate must rebuild SIDE_NAV_ITEMS via applyFeaturePackSideNav",
);
assert.ok(
  sideNav.includes("SIDE_NAV_ITEMS.value"),
  "applyFeaturePackSideNav must reassign the reactive SIDE_NAV_ITEMS on re-hydrate",
);
{
  const fnStart = reload.indexOf("export async function reloadWindow");
  assert.ok(fnStart >= 0, "uiReload.ts must export reloadWindow");
  const fn = reload.slice(fnStart);
  const hydrateIdx = fn.indexOf("hydrateFeaturePackContributions");
  const remountIdx = fn.indexOf("shellRemountKey");
  assert.ok(
    hydrateIdx >= 0,
    "reloadWindow must re-call hydrateFeaturePackContributions",
  );
  assert.ok(
    remountIdx > hydrateIdx,
    "reloadWindow must hydrate Feature Pack contributions before remount",
  );
  assert.ok(
    fn.includes('replace("/extensions")') || fn.includes("replace('/extensions')"),
    "reloadWindow must fall back when pack route is removed",
  );
}
// ADR-0023 batch 2: pack enable/disable lives in the installed-section component
// and refreshes Feature Pack contributions reactively (reloadContributions) so the
// side nav follows pack state without a full-window remount.
assert.ok(
  extensionsInstalled.includes("reloadContributions"),
  "ExtensionsInstalledSection must refresh contributions after pack enable/disable",
);
{
  const enableFnStart = extensionsInstalled.indexOf("async function setPackEnabled");
  assert.ok(enableFnStart >= 0, "ExtensionsInstalledSection must define setPackEnabled");
  const enableFn = extensionsInstalled.slice(
    enableFnStart,
    extensionsInstalled.indexOf("function onPackEnabledChange", enableFnStart),
  );
  assert.ok(
    enableFn.includes("reloadContributions"),
    "setPackEnabled must call reloadContributions so side nav toggles with pack state",
  );
}
// 安装入口统一：总览的「安装」只去商店安装页（带 pack 定位 + 自动开始），
// 不再把用户丢进一个还没装好的功能分区；商店页是唯一安装/更新入口。
const extensionsOverview = read("src/components/extensions/ExtensionsOverviewSection.vue");
const extensionsStore = read("src/components/extensions/ExtensionsStoreSection.vue");
const extensionsView = read("src/views/ExtensionsView.vue");
{
  const fn = extensionsOverview.slice(extensionsOverview.indexOf("function primaryAction"));
  assert.ok(
    fn.includes('path: "/extensions/store"') && fn.includes('install: "1"'),
    "overview install must jump to the store page with pack+install params",
  );
  assert.ok(
    fn.includes("absent"),
    "only the not-installed card goes to the store; installed ones keep going to their section",
  );
}
assert.ok(
  extensionsView.includes(":focus-pack-id=") && extensionsView.includes(":auto-install="),
  "ExtensionsView must pass the store focus/auto-install params down",
);
assert.ok(
  extensionsView.includes("storeFocusPackId") && extensionsView.includes("storeAutoInstall"),
  "ExtensionsView must read the store focus/auto-install query params",
);
assert.ok(
  extensionsStore.includes("focusPackId") && extensionsStore.includes("autoInstall"),
  "store section must accept the focus pack id and the one-shot auto-install flag",
);
// 同 id 再装一次 = update：一个按钮、一个流程，不要求用户先卸载。
assert.ok(
  extensionsStore.includes("extension_host_install_pack_from_feed"),
  "store must install/update via the feed command",
);
assert.ok(
  extensionsStore.includes("updated"),
  "store must branch on `updated` so an in-place replacement reads as an update",
);
assert.ok(
  extensionsStore.includes("storeUpdating") && extensionsStore.includes("noticePackUpdated"),
  "store must show update-progress copy and an updated toast",
);
assert.ok(
  extensionsStore.includes("managed_dependency_ensure"),
  "updating an enabled pack must restart its managed process (else it keeps running old code)",
);
{
  const auto = extensionsStore.slice(extensionsStore.indexOf("async function maybeAutoStart"));
  assert.ok(
    auto.includes('router.replace({ path: "/extensions/store"'),
    "auto install must consume the one-shot flag so a remount does not install again",
  );
}

assert.ok(
  registry.includes("getCommandExtras"),
  "command registry must merge getCommandExtras",
);assert.ok(
  registry.includes("AI_ADDON_ENABLED"),
  "commands must keep AI_ADDON_ENABLED filtering",
);
{
  const mountIdx = main.indexOf('.mount("#app")');
  assert.ok(mountIdx >= 0, "main.ts must mount #app");
  assert.ok(
    main.slice(0, mountIdx).includes("hydrateFeaturePackContributions"),
    "main.ts must hydrate Feature Pack contributions before mount",
  );
}

console.log("feature-pack-shell: ok");
