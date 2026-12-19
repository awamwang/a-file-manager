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
import {
  formatWebviewEntry,
  parseWebviewEntry,
} from "../state/featurePack/contributionEntry.ts";
import { openPackUsageHandbook } from "../state/markdownDocument.ts";
import { packUsageHandbookEntryVisible } from "../state/packUsageHandbookPath.ts";

import { capabilityIconForSection } from "../components/extensions/capabilityIcons.ts";
import { officialName } from "../components/extensions/officialPacks.ts";
import ExtensionWebview from "../components/extensions/ExtensionWebview.vue";
import ExtensionsDashboardSection from "../components/extensions/ExtensionsDashboardSection.vue";
import ExtensionsPacksSection from "../components/extensions/ExtensionsPacksSection.vue";
import ExtensionsProvidersSection from "../components/extensions/ExtensionsProvidersSection.vue";

const { t, locale } = useI18n();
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

/** 静态分区顺序：Dashboard（只读健康）→ Packs（装/管）→ 提供程序。 */
const STATIC_SECTIONS: SectionDef[] = [
  { id: "dashboard", labelKey: "extensions.sections.dashboard", icon: "viewAll", static: true },
  { id: "packs", labelKey: "extensions.sections.packs", icon: "library", static: true },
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
    .filter(
      (wv) =>
        !sectionWebviewEntries.value.has(
          formatWebviewEntry(wv.packId ?? "", wv.id),
        ),
    )
    .map((wv) => ({
      id: webviewSectionId(wv),
      labelKey: wv.titleKey ?? "",
      // 官方 pack 的标题以 pack 声明的名称为准（与仪表盘同源）；第三方回退到 titleKey/title。
      titleText:
        officialName(wv.packId ?? "", locale.value) ?? (wv.titleKey ? undefined : wv.title),
      icon: "library" as FluentGlyphId,
      static: false,
    })),
);

/** pack 落盘目录，供 Webview 拼 asset URL。 */
const packInstallPaths = ref<Record<string, string>>({});

// 静态分区始终可见：通用 ProvidersView 与 pack 自带的「资源网关」页并列，互不遮蔽。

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
    // 官方 pack 分区的名称以 pack 声明为准（与仪表盘同源）；第三方回退到 labelKey。
    titleText: officialName(ps.packId ?? "", locale.value) ?? undefined,
    icon: capabilityIconForSection(ps.id),
    static: false,
  }));
  return [...STATIC_SECTIONS, ...dynamic, ...webviewSections.value];
});

const activeSection = ref<string>("dashboard");

/**
 * Packs 分区的跳转参数：仪表盘的「查看」统一跳到这里（`?pack=<id>`）；
 * 外部深链仍可带 `&install=1` 触发一次性自动安装，由 Packs 消费标记。
 */
const packsFocusPackId = computed(() => {
  const value = route.query.pack;
  return typeof value === "string" ? value : "";
});
const packsAutoInstall = computed(() => route.query.install === "1");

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

/** 当前激活分区对应的扩展 packId（静态分区没有归属扩展 → null）。 */
const activePackId = computed<string | null>(
  () => activePackSection.value?.packId ?? activeWebview.value?.packId ?? null,
);

/** 当前扩展安装包内是否存在操作手册 `docs/usage.md`（按激活 pack 探测，防旧结果串台）。 */
const activePackHandbookAvailable = ref(false);

async function probeActivePackHandbook(packId: string | null): Promise<void> {
  activePackHandbookAvailable.value = false;
  if (!packId) return;
  try {
    const available = await invoke<boolean>(
      "extension_host_pack_usage_handbook_available",
      { packId },
    );
    if (activePackId.value === packId) activePackHandbookAvailable.value = available;
  } catch {
    if (activePackId.value === packId) activePackHandbookAvailable.value = false;
  }
}

watch(
  activePackId,
  (packId) => {
    void probeActivePackHandbook(packId);
  },
  { immediate: true },
);

/** 扩展标题栏的手册入口：包内存在 docs/usage.md 才展示（ADR 0041）。 */
const showActivePackHandbookEntry = computed(() =>
  packUsageHandbookEntryVisible(activePackHandbookAvailable.value),
);

function openActivePackHandbook(): void {
  const packId = activePackId.value;
  if (packId) openPackUsageHandbook(packId);
}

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

/** 旧分区 id → 合并后的新 id（/extensions/installed、/extensions/store 的历史深链）。 */
const LEGACY_SECTION_MAP: Record<string, string> = {
  overview: "dashboard",
  installed: "packs",
  store: "packs",
};

function sectionFromPath(path: string): string {
  const seg = path.replace("/extensions", "").replace(/^\//, "");
  const mapped = LEGACY_SECTION_MAP[seg] ?? seg;
  if (!mapped || mapped === "dashboard") return "dashboard";
  // Check static IDs first, then Pack-contributed IDs
  if (STATIC_IDS.has(mapped)) return mapped;
  if (packSections.value.some((ps) => ps.id === mapped)) return mapped;
  if (webviewSections.value.some((s) => s.id === mapped)) return mapped;
  return "dashboard";
}

function selectSection(id: string) {
  activeSection.value = id;
  const target = id === "dashboard" ? "/extensions" : `/extensions/${id}`;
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

watch(() => route.path, syncFromRoute);
</script>

<template>
  <section class="fluent-page">
    <header class="fluent-page-header">
      <h1 class="fluent-page-title">{{ t("extensions.title") }}</h1>
      <p class="fluent-page-meta">
        <template v-if="status">{{ t("extensions.hostPrefix", { version: status.apiVersion }) }} · </template>{{ t("extensions.meta") }}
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
        <!-- Packs 分区自带标题行（Feature Pack + 操作按钮），不再重复渲染面板头部 -->
        <header v-if="activeSection !== 'packs'" class="ext-panel-head">
          <span class="fluent-icon-wash">
            <FluentIcon :name="activeDef.icon" size="md" />
          </span>
          <div class="ext-panel-titles">
            <h2 class="ext-panel-title">{{ activeDef.titleText ?? t(activeDef.labelKey) }}</h2>
          </div>
          <button
            v-if="showActivePackHandbookEntry"
            type="button"
            class="fluent-control ext-panel-handbook"
            @click="openActivePackHandbook"
          >
            {{ t("extensions.openUsageHandbook") }}
          </button>
        </header>

        <ExtensionsDashboardSection v-if="activeSection === 'dashboard'" />
        <ExtensionsPacksSection
          v-else-if="activeSection === 'packs'"
          :focus-pack-id="packsFocusPackId"
          :auto-install="packsAutoInstall"
        />
        <ExtensionsProvidersSection v-else-if="activeSection === 'providers'" />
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
          :query="route.query"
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
            @click="selectSection('packs')"
          >{{ t("extensions.sections.packs") }}</button>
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

.ext-panel-handbook {
  flex: none;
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
