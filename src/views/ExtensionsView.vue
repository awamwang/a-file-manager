<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR-0023 — 扩展 = 能力后端统一中心（左侧分区导航单页）。
 * 收编原 /providers、/settings/extensions 为内部路由子段。
 * Batch 2: Pack 通过 extensionsSection 贡献动态分区（如 tool-runtime）。
 */
import { computed, defineAsyncComponent, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import type { Component } from "vue";
import FluentIcon from "../components/icons/FluentIcon.vue";
import type { FluentGlyphId } from "../components/icons/glyphs.ts";
import {
  extensionsSectionExtras,
  getWebviewExtras,
  type FeaturePackExtensionsSectionContribution,
  type FeaturePackWebviewContribution,
} from "../state/featurePack/contributions.ts";
import { resolveBuiltinEntry } from "../state/featurePack/builtinEntries.ts";

import { capabilityIconForSection } from "../components/extensions/capabilityIcons.ts";
import ExtensionWebview from "../components/extensions/ExtensionWebview.vue";
import ExtensionsOverviewSection from "../components/extensions/ExtensionsOverviewSection.vue";
import ExtensionsInstalledSection from "../components/extensions/ExtensionsInstalledSection.vue";
import ExtensionsStoreSection from "../components/extensions/ExtensionsStoreSection.vue";
import ExtensionsProvidersSection from "../components/extensions/ExtensionsProvidersSection.vue";
import ExtensionsConfigSection from "../components/extensions/ExtensionsConfigSection.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

type SectionDef = {
  id: string;
  labelKey: string;
  icon: FluentGlyphId;
  static: boolean;
  /** Webview 分区的纯文本标题（优先于 labelKey 的 i18n 渲染）。 */
  titleText?: string;
};

/** 静态分区顺序：服务配置在提供程序之前；Pack 贡献分区（按商店 bid 排序）排在其后。 */
const STATIC_SECTIONS: SectionDef[] = [
  { id: "overview", labelKey: "extensions.sections.overview", icon: "viewAll", static: true },
  { id: "installed", labelKey: "extensions.sections.installed", icon: "library", static: true },
  { id: "store", labelKey: "extensions.sections.store", icon: "cloud", static: true },
  {
    id: "config",
    labelKey: "extensions.sections.config",
    icon: capabilityIconForSection("config"),
    static: true,
  },
  {
    id: "providers",
    labelKey: "extensions.sections.providers",
    icon: capabilityIconForSection("providers"),
    static: true,
  },
];

/** Pack 贡献的动态分区（响应式：hydrate 后自动合并，无需 remount）。 */
const packSections = computed<FeaturePackExtensionsSectionContribution[]>(
  () => extensionsSectionExtras.value,
);

/** v2 Webview 页面：转成独立分区，id 带 pack 前缀避免与 builtin section 冲突。 */
function webviewSectionId(wv: FeaturePackWebviewContribution): string {
  return `wv--${wv.packId ?? ""}--${wv.id}`;
}

/** `extensionsSections[].entry` 的 v2 写法：`webview:<packId>/<webviewId>`。 */
const WEBVIEW_ENTRY_PREFIX = "webview:";

function parseWebviewEntry(
  entry: string,
): { packId: string; webviewId: string } | null {
  if (!entry.startsWith(WEBVIEW_ENTRY_PREFIX)) return null;
  const rest = entry.slice(WEBVIEW_ENTRY_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  return { packId: rest.slice(0, slash), webviewId: rest.slice(slash + 1) };
}

function findWebview(packId: string, webviewId: string): FeaturePackWebviewContribution | null {
  return (
    getWebviewExtras().find((wv) => wv.packId === packId && wv.id === webviewId) ?? null
  );
}

/** 已被某个 section 引用的 webview（不再单独出一条导航）。 */
const sectionWebviewEntries = computed(
  () => new Set(packSections.value.map((ps) => ps.entry)),
);

const webviewSections = computed<SectionDef[]>(() =>
  getWebviewExtras()
    .filter((wv) => !sectionWebviewEntries.value.has(`${WEBVIEW_ENTRY_PREFIX}${wv.packId}/${wv.id}`))
    .map((wv) => ({
      id: webviewSectionId(wv),
      labelKey: wv.titleKey ?? "",
      titleText: wv.titleKey ? undefined : wv.title,
      icon: "library" as FluentGlyphId,
      static: false,
    })),
);

/** pack 落盘目录，供 Webview 拼 asset URL。 */
const packInstallPaths = ref<Record<string, string>>({});

/**
 * 通用 Providers 分区是 file-gateway 还没有独立页面时的临时入口（内置 rclone + 网关 URL）。
 * 装上 file-gateway pack 后由它自己的页面取代，避免两处同时配置同一个网关。
 */
const fileGatewayInstalled = computed(() =>
  Boolean(packInstallPaths.value["awam.file-gateway"]),
);
const visibleStaticSections = computed(() =>
  STATIC_SECTIONS.filter((s) => !(s.id === "providers" && fileGatewayInstalled.value)),
);

async function loadPackPaths() {
  try {
    const packs = await invoke<{ id: string; installPath: string }[]>(
      "extension_host_list_packs",
    );
    packInstallPaths.value = Object.fromEntries(packs.map((p) => [p.id, p.installPath]));
  } catch {
    packInstallPaths.value = {};
  }
}

const allSections = computed<SectionDef[]>(() => {
  const dynamic: SectionDef[] = packSections.value.map((ps) => ({
    id: ps.id,
    labelKey: ps.labelKey,
    icon: capabilityIconForSection(ps.id),
    static: false,
  }));
  return [...visibleStaticSections.value, ...dynamic, ...webviewSections.value];
});

const activeSection = ref<string>("overview");

/**
 * 商店分区的跳转参数：总览的「安装」统一跳到这里（`?pack=<id>&install=1`），
 * 由商店页高亮目标行并直接开始安装——不把用户丢进一个还没装好的功能分区。
 */
const storeFocusPackId = computed(() => {
  const value = route.query.pack;
  return typeof value === "string" ? value : "";
});
const storeAutoInstall = computed(() => route.query.install === "1");

const activeDef = computed(
  () => allSections.value.find((s) => s.id === activeSection.value) ?? STATIC_SECTIONS[0],
);

/** 当前激活 section 是否为 Pack 贡献的（需要动态渲染组件）。 */
const activePackSection = computed(() =>
  packSections.value.find((ps) => ps.id === activeSection.value) ?? null,
);

/** 当前激活 section 是否为 Webview 页面（独立 webview 分区，或 section 的 entry 指向 webview）。 */
const activeWebview = computed<FeaturePackWebviewContribution | null>(() => {
  const direct = getWebviewExtras().find(
    (wv) => webviewSectionId(wv) === activeSection.value,
  );
  if (direct) return direct;
  const section = activePackSection.value;
  const ref = section ? parseWebviewEntry(section.entry) : null;
  return ref ? findWebview(ref.packId, ref.webviewId) : null;
});

/** 缓存已解析的 Pack section 组件。 */
const resolvedComponents = shallowRef<Record<string, Component>>({});

function resolveSectionComponents() {
  const map: Record<string, Component> = {};
  for (const ps of packSections.value) {
    const loader = resolveBuiltinEntry(ps.entry);
    if (loader) {
      map[ps.id] = defineAsyncComponent(loader);
    }
  }
  resolvedComponents.value = map;
}

/** 已知静态 section id 集合，用于路由解析。 */
const STATIC_IDS = new Set<string>(STATIC_SECTIONS.map((s) => s.id));

function sectionFromPath(path: string): string {
  const seg = path.replace("/extensions", "").replace(/^\//, "");
  if (!seg || seg === "overview") return "overview";
  // 旧 Providers 深链在 file-gateway 装上后改落到 pack 自己的页面。
  if (seg === "providers" && fileGatewayInstalled.value) return "file-gateway";
  // Check static IDs first, then Pack-contributed IDs
  if (STATIC_IDS.has(seg)) return seg;
  // For Pack sections (like "tool-runtime"), return as-is if it matches a section
  if (packSections.value.some((ps) => ps.id === seg)) return seg;
  if (webviewSections.value.some((s) => s.id === seg)) return seg;
  return "overview";
}

function selectSection(id: string) {
  activeSection.value = id;
  const target = id === "overview" ? "/extensions" : `/extensions/${id}`;
  // 手动切分区时清掉一次性跳转参数（?pack/&install），避免又触发一次自动安装。
  if (route.path !== target || Object.keys(route.query).length > 0) {
    router.push(target);
  }
}

function syncFromRoute() {
  activeSection.value = sectionFromPath(route.path);
}

// packSections 现由 extensionsSectionExtras（hydrate 同步）驱动，
// 分区组件在其变化时经下方 watch 重解析，Pack 启用/禁用后无需 remount 即更新。

// Host status (kept at view level, shown in header)
type ExtensionHostStatus = {
  apiVersion: string;
  installedCount: number;
  enabledCount: number;
  crashedCount: number;
};
const status = ref<ExtensionHostStatus | null>(null);

async function loadHostStatus() {
  try {
    status.value = await invoke<ExtensionHostStatus>("extension_host_status");
  } catch {
    status.value = null;
  }
}

onMounted(() => {
  syncFromRoute();
  void loadHostStatus();
  void loadPackPaths();
});

watch(
  packSections,
  () => resolveSectionComponents(),
  { immediate: true },
);

// loadPackPaths 是异步的：深链 /extensions/providers 首次 syncFromRoute 时
// fileGatewayInstalled 还是 false，之后 pack 路径到了、providers 分区被移除，
// activeSection 却停在已消失的 id 上 → 落到「去商店」占位。这里补一次重解析。
watch(fileGatewayInstalled, (installed) => {
  if (installed && activeSection.value === "providers") syncFromRoute();
});

watch(() => route.path, syncFromRoute);
</script>

<template>
  <section class="fluent-page">
    <header class="fluent-page-header">
      <h1 class="fluent-page-title">{{ t("extensions.title") }}</h1>
      <p class="fluent-page-meta">
        {{ t("extensions.hostPrefix", { version: status?.apiVersion ?? "feature-pack.1" }) }} ·
        {{ t("extensions.meta") }}
      </p>
    </header>

    <div class="ext-layout">
      <nav class="ext-nav fluent-surface" :aria-label="t('extensions.title')">
        <button
          v-for="section in allSections"
          :key="section.id"
          type="button"
          class="ext-nav-item"
          :class="{ 'ext-nav-item--active': activeSection === section.id }"
          :aria-current="activeSection === section.id ? 'true' : undefined"
          @click="selectSection(section.id)"
        >
          <span class="fluent-icon-wash">
            <FluentIcon :name="section.icon" size="md" />
          </span>
          <span class="ext-nav-label">{{
            section.titleText ?? (section.labelKey ? t(section.labelKey) : section.id)
          }}</span>
        </button>
      </nav>

      <article
        class="fluent-surface ext-panel"
        :data-ext-section="activeSection"
      >
        <header class="ext-panel-head">
          <span class="fluent-icon-wash">
            <FluentIcon :name="activeDef.icon" size="md" />
          </span>
          <div class="ext-panel-titles">
            <h2 class="ext-panel-title">{{ activeDef.titleText ?? t(activeDef.labelKey) }}</h2>
          </div>
        </header>

        <ExtensionsOverviewSection v-if="activeSection === 'overview'" />
        <ExtensionsInstalledSection v-else-if="activeSection === 'installed'" />
        <ExtensionsStoreSection
          v-else-if="activeSection === 'store'"
          :focus-pack-id="storeFocusPackId"
          :auto-install="storeAutoInstall"
        />
        <ExtensionsProvidersSection v-else-if="activeSection === 'providers'" />
        <ExtensionsConfigSection v-else-if="activeSection === 'config'" />
        <!-- v2: Pack 自带的 Webview 页面（ADR 0037） -->
        <ExtensionWebview
          v-else-if="activeWebview"
          :pack-id="activeWebview.packId ?? ''"
          :webview-id="activeWebview.id"
          :entry="activeWebview.entry"
          :install-path="packInstallPaths[activeWebview.packId ?? ''] ?? ''"
          :title="activeWebview.title"
          :permissions="activeWebview.permissions"
          :events="activeWebview.events"
        />
        <!-- Pack-contributed dynamic section -->
        <component
          v-else-if="activePackSection && resolvedComponents[activeSection]"
          :is="resolvedComponents[activeSection]"
          embedded
        />
        <!-- Fallback: section route exists but Pack is not enabled -->
        <div v-else class="section-placeholder">
          <p class="fluent-page-meta">{{ t("extensions.sections.toolRuntimeHint") }}</p>
          <button
            class="fluent-control fluent-control--accent"
            type="button"
            @click="selectSection('store')"
          >{{ t("extensions.sections.store") }}</button>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.ext-layout {
  display: grid;
  grid-template-columns: minmax(14rem, max-content) minmax(0, 1fr);
  gap: var(--fluent-space-lg);
  align-items: start;
  margin-top: var(--fluent-space-lg);
  max-width: min(100%, 88rem);
}

.ext-nav {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-sm);
  background: var(--fluent-color-fill-layer-alt);
}

.ext-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-height: var(--fluent-control-height-comfortable);
  padding: var(--fluent-space-sm);
  border: 0;
  border-radius: var(--fluent-radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ext-nav-item:hover {
  background: var(--fluent-color-fill-control-hover);
}

.ext-nav-item--active {
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-primary);
  box-shadow: inset 3px 0 0 var(--fluent-color-stroke-accent-soft);
}

.ext-nav-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
}

.ext-panel {
  padding: var(--fluent-space-md) var(--fluent-space-lg);
  min-width: 0;
}

.ext-panel-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-md);
  margin-bottom: var(--fluent-space-md);
}

.ext-panel-titles {
  flex: 1;
  min-width: 0;
}

.ext-panel-title {
  margin: 0;
  font-size: var(--fluent-font-size-body);
  font-weight: 600;
}

.section-placeholder {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
}

@media (max-width: 720px) {
  .ext-layout {
    grid-template-columns: 1fr;
  }
}
</style>
