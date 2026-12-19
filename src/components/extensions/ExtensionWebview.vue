<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR 0037 — 扩展自带页面的 Webview 容器（宿主侧）。
 *
 * 页面跑在 `sandbox="allow-scripts"` 的隔离 iframe 里（opaque origin）：没有 Tauri
 * IPC、拿不到宿主 DOM。桥接语义在 `webview/hostBridge`；本组件只接线：
 * - 经后端命令读 pack 内 HTML 原文，注入 CSP + `<base>` 后经 `srcdoc` 装进 iframe；
 * - 下发 init / 主题；打开页面即发送 `onView:<id>` 按需加载激活信号；
 * - 按清单代调命令、转发事件；
 * - 把 toast / 确认框 / 路由跳转接回宿主。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { open } from "@tauri-apps/plugin-dialog";
import { toastError, toastInfo, toastSuccess } from "../../state/toast";
import { openPackUsageHandbook } from "../../state/markdownDocument.ts";
import { packReloadEpochs } from "../../state/packDevLinks.ts";
import { openConfirmDialog } from "../../state/confirmDialog";
import { selectedPaths } from "../../state/navigatorSelection";
import { configExtras, configRowsFor } from "../../state/extensionConfig";
import { collectFluentVars, currentTheme } from "../../webview/themeVars";
import { WEBVIEW_PROTOCOL_VERSION as V } from "../../webview/protocol";
import {
  buildInitMessage,
  buildPackHtmlPath,
  buildThemeMessage,
  buildWebviewDocument,
  clampExplicitHeight,
  cloneForPostMessage,
  computeFrameHeight,
  invokeDeniedMessage,
  isCommandAllowed,
  isEventAllowed,
  isPageToHostMessage,
  normalizeAssetSrc,
  normalizeInitQuery,
} from "../../webview/hostBridge";

const { t, locale, messages } = useI18n();
const router = useRouter();

const props = defineProps<{
  packId: string;
  /** 清单里的 webview id（同一 pack 可有多个页面）。 */
  webviewId: string;
  /** 相对 pack 根的 HTML 入口。 */
  entry: string;
  /** pack 落盘目录的绝对路径（由扩展页从 list_packs 取得）。 */
  installPath: string;
  title?: string;
  /** 清单 `webviews[].permissions`：允许页面调用的宿主命令。 */
  permissions?: string[];
  /** 清单 `webviews[].events`：允许转发的宿主事件。 */
  events?: string[];
  /** 宿主打开该页时的路由 query（深链预选），下发给页面填充假路由。 */
  query?: Record<string, string | (string | null)[] | null>;
}>();

const frame = ref<HTMLIFrameElement | null>(null);

/**
 * 高度策略：默认跟随视口（迁移前这些视图占满内容区，固定高度会让页面缩成一条），
 * 页面主动发 `afm:resize` 后以它为准（`explicitHeight`）。
 */
const viewportHeight = ref(typeof window === "undefined" ? 900 : window.innerHeight);
const explicitHeight = ref<number | null>(null);
const frameHeight = computed(() =>
  computeFrameHeight(viewportHeight.value, explicitHeight.value),
);

/** 页面入口的 asset URL（只用于推导 CSP 来源与 `<base href>`，不再直接当 iframe src）。 */
const assetHtmlUrl = computed(() => {
  const path = buildPackHtmlPath(props.installPath, props.entry);
  if (!path) return "";
  return normalizeAssetSrc(convertFileSrc(path));
});

/** 从已安装 pack 读出的 HTML 原文（后端做入口相对路径防穿越）。 */
const rawHtml = ref("");
const htmlLoadFailed = ref(false);
let htmlLoadToken = 0;

const reloadEpoch = computed(() => packReloadEpochs[props.packId] ?? 0);

/**
 * 注入 CSP + `<base>` 后的 srcdoc（ADR 0037 §7）。
 * dev link 热重载时靠 nonce 注释强制 iframe 重新解析 srcdoc（内容不变浏览器不会重载）。
 */
const srcdoc = computed(() => {
  if (!rawHtml.value || !assetHtmlUrl.value) return "";
  const documentHtml = buildWebviewDocument(rawHtml.value, assetHtmlUrl.value);
  const nonce = reloadEpoch.value;
  return nonce > 0 ? `${documentHtml}\n<!-- afm-reload:${nonce} -->` : documentHtml;
});

async function loadHtml(): Promise<void> {
  const token = ++htmlLoadToken;
  htmlLoadFailed.value = false;
  if (!props.packId || !props.entry || !props.installPath) {
    rawHtml.value = "";
    htmlLoadFailed.value = true;
    return;
  }
  try {
    const text = await invoke<string>("extension_host_read_webview_html", {
      packId: props.packId,
      entry: props.entry,
    });
    if (token !== htmlLoadToken) return;
    rawHtml.value = text;
  } catch {
    if (token !== htmlLoadToken) return;
    rawHtml.value = "";
    htmlLoadFailed.value = true;
  }
}

/** 按需加载：打开本页即 `onView:<webviewId>` 需求（惰性 pack 首次访问时唤醒其服务）。 */
async function activatePack(): Promise<void> {
  if (!props.packId) return;
  try {
    await invoke("extension_host_activate_pack", {
      packId: props.packId,
      event: `onView:${props.webviewId}`,
    });
  } catch {
    /* 激活失败不挡页面渲染；服务可用性由页面自身的托管状态展示 */
  }
}

// 安装路径可能比组件挂载晚到（ExtensionsView 异步取 list_packs）；路径/入口/热重载变化都重读。
watch(
  [() => props.packId, () => props.entry, () => props.installPath, reloadEpoch],
  () => {
    // 热重载后页面会重新上报 afm:resize；重载瞬间先回退默认视口高度。
    explicitHeight.value = null;
    void loadHtml();
  },
  { immediate: true },
);

watch(
  [() => props.packId, () => props.webviewId],
  () => {
    void activatePack();
  },
  { immediate: true },
);

const allowedCommands = computed(() => props.permissions ?? []);
const allowedEvents = computed(() => props.events ?? []);

function postToFrame(message: Record<string, unknown>): void {
  frame.value?.contentWindow?.postMessage(message, "*");
}

function localeMessages(): Record<string, unknown> {
  const table = messages.value as Record<string, Record<string, unknown>>;
  return table[locale.value] ?? table.en ?? {};
}

function sendInit(): void {
  // 载荷里有 Vue 响应式 Proxy（messages/configRows/selection），postMessage 的结构化
  // 克隆不接受 Proxy → DataCloneError，init 永远发不出去、页面白屏。深拷成纯数据再发。
  postToFrame(
    cloneForPostMessage(
      buildInitMessage({
        packId: props.packId,
        webviewId: props.webviewId,
        locale: locale.value,
        messages: localeMessages(),
        cssVars: collectFluentVars(),
        theme: currentTheme(),
        configRows: configRowsFor(props.packId),
        selection: selectedPaths.value,
        permissions: allowedCommands.value,
        events: allowedEvents.value,
        query: normalizeInitQuery(props.query),
      }),
    ) as Record<string, unknown>,
  );
}

const unlisteners = new Map<string, UnlistenFn>();

async function subscribe(event: string): Promise<void> {
  // 页面只能订阅清单声明过的事件；未声明的静默忽略（init 里已告诉它有哪些）。
  if (!isEventAllowed(allowedEvents.value, event) || unlisteners.has(event)) return;
  try {
    const off = await listen(event, (payload) => {
      postToFrame({ type: "afm:event", v: V, name: event, payload: payload.payload });
    });
    unlisteners.set(event, off);
  } catch {
    /* 事件通道不可用时页面仍能工作，只是失去实时刷新 */
  }
}

async function handleInvoke(id: number, command: string, args: unknown): Promise<void> {
  // 页面可以伪造消息，因此这里必须按清单再校验一次。
  if (!isCommandAllowed(allowedCommands.value, command)) {
    postToFrame({
      type: "afm:invoke-result",
      v: V,
      id,
      ok: false,
      error: invokeDeniedMessage(command),
    });
    return;
  }
  try {
    const value = await invoke(command, (args ?? {}) as Record<string, unknown>);
    postToFrame({ type: "afm:invoke-result", v: V, id, ok: true, value });
  } catch (err) {
    postToFrame({
      type: "afm:invoke-result",
      v: V,
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function handlePickDirectory(id: number, title?: string): Promise<void> {
  try {
    const picked = await open({
      directory: true,
      multiple: false,
      title: title?.trim() || undefined,
    });
    const path = typeof picked === "string" ? picked.trim() : null;
    postToFrame({ type: "afm:pick-directory-result", v: V, id, path: path || null });
  } catch {
    postToFrame({ type: "afm:pick-directory-result", v: V, id, path: null });
  }
}

async function handlePickFile(id: number, title?: string): Promise<void> {
  try {
    const picked = await open({
      directory: false,
      multiple: false,
      title: title?.trim() || undefined,
    });
    const path = typeof picked === "string" ? picked.trim() : null;
    postToFrame({ type: "afm:pick-file-result", v: V, id, path: path || null });
  } catch {
    postToFrame({ type: "afm:pick-file-result", v: V, id, path: null });
  }
}

async function handleConfirm(id: number, request: Record<string, unknown>): Promise<void> {
  const result = await openConfirmDialog({
    title: String(request.title ?? ""),
    message: String(request.message ?? ""),
    danger: request.danger === true,
    confirmLabel: typeof request.confirmLabel === "string" ? request.confirmLabel : undefined,
    cancelLabel: typeof request.cancelLabel === "string" ? request.cancelLabel : undefined,
  });
  postToFrame({ type: "afm:confirm-result", v: V, id, confirmed: result.confirmed });
}

function onMessage(event: MessageEvent): void {
  const frameWindow = frame.value?.contentWindow;
  if (!frameWindow || event.source !== frameWindow) return;
  if (!isPageToHostMessage(event.data, V)) return;
  const data = event.data;

  switch (data.type) {
    case "afm:ready":
      sendInit();
      break;
    case "afm:invoke":
      void handleInvoke(data.id, data.command, data.args);
      break;
    case "afm:subscribe":
      for (const name of data.events) void subscribe(name);
      break;
    case "afm:toast":
      if (data.kind === "success") toastSuccess(data.message);
      else if (data.kind === "error") toastError(data.message);
      else toastInfo(data.message);
      break;
    case "afm:confirm":
      void handleConfirm(data.id, (data.request ?? {}) as Record<string, unknown>);
      break;
    case "afm:navigate":
      void router.push(data.path);
      break;
    case "afm:open-pack-usage-handbook":
      openPackUsageHandbook(String(data.packId ?? "").trim());
      break;
    case "afm:pick-directory":
      void handlePickDirectory(data.id, typeof data.title === "string" ? data.title : undefined);
      break;
    case "afm:pick-file":
      void handlePickFile(data.id, typeof data.title === "string" ? data.title : undefined);
      break;
    case "afm:resize": {
      const next = clampExplicitHeight(data.height);
      if (next != null) explicitHeight.value = next;
      break;
    }
    default:
      break;
  }
}

/** 主题变化时同步给页面（不重新加载，避免页面状态丢失）。 */
function pushTheme(): void {
  postToFrame(
    cloneForPostMessage(
      buildThemeMessage(collectFluentVars(), currentTheme()),
    ) as Record<string, unknown>,
  );
}

let themeObserver: MutationObserver | null = null;
let mediaQuery: MediaQueryList | null = null;

/** 窗口尺寸变化时重算默认高度（页面已自报高度则不受影响）。 */
function onWindowResize(): void {
  viewportHeight.value = window.innerHeight;
}

// setup 阶段就挂 message 监听：iframe 的 src 是异步补上的，ready 可能在
// onMounted 之前就到（缓存命中时尤其快）。晚挂一拍会丢掉唯一的 afm:ready，
// 宿主永远不发 init，页面就停在一张空白 iframe 上。
window.addEventListener("message", onMessage);

onMounted(() => {
  window.addEventListener("resize", onWindowResize);
  themeObserver = new MutationObserver(pushTheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaQuery.addEventListener("change", pushTheme);
});

onBeforeUnmount(() => {
  window.removeEventListener("message", onMessage);
  window.removeEventListener("resize", onWindowResize);
  themeObserver?.disconnect();
  themeObserver = null;
  mediaQuery?.removeEventListener("change", pushTheme);
  mediaQuery = null;
  for (const off of unlisteners.values()) off();
  unlisteners.clear();
});

// 语言切换：页面已挂载时补一条 theme（词典要重开分区才换，避免半截翻译）。
watch(locale, () => pushTheme());

// 宿主配置声明 hydrate 完成/变化后重发 init：iframe 首帧 sendInit 可能早于
// configExtras 就绪（尤其 dev 下 Rust 清单加载时序），导致页面拿到空 configRows、
// 内嵌 PackConfigForm 不出现。经 extensionConfig 门面监听，一旦有值就补发一次 init。
watch(configExtras, () => {
  if (frame.value) sendInit();
});
</script>

<template>
  <div class="ext-webview-wrap">
    <div v-if="!srcdoc" class="ext-webview-empty">
      {{
        htmlLoadFailed
          ? t("extensions.webviewUnavailable", { id: packId })
          : t("common.loading")
      }}
    </div>
    <iframe
      v-else
      ref="frame"
      class="ext-webview"
      :srcdoc="srcdoc"
      :title="title ?? packId"
      :style="{ height: `${frameHeight}px` }"
      @load="sendInit"
      sandbox="allow-scripts allow-forms"
      referrerpolicy="no-referrer"
    />
  </div>
</template>

<style scoped>
.ext-webview-wrap {
  width: 100%;
}

.ext-webview {
  width: 100%;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  /* 页面底色交给扩展自己的 HTML 决定，宿主不自作主张（深浅色主题都可能）。 */
  background: transparent;
  display: block;
}

.ext-webview-empty {
  padding: var(--fluent-space-lg);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}
</style>
