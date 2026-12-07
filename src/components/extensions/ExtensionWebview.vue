<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * ADR 0037 — 扩展自带页面的 Webview 容器（宿主侧）。
 *
 * 页面跑在 `sandbox="allow-scripts"` 的隔离 iframe 里（opaque origin）：没有 Tauri
 * IPC、拿不到宿主 DOM。宿主这里是唯一出口，负责：
 * - 把 pack 内 HTML 经 asset 协议装进 iframe；
 * - 下发 init 上下文（语言词典、`--fluent-*` 变量、配置声明、选中项）；
 * - 按清单 `permissions` / `events` 代调命令、转发事件（**再校验一次**，不信页面）；
 * - 把 toast / 确认框 / 路由跳转接回宿主，避免页面自造一套。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { toastError, toastInfo, toastSuccess } from "../../state/toast";
import { openConfirmDialog } from "../../state/confirmDialog";
import { selectedPaths } from "../../state/navigatorSelection";
import { configRowsFor } from "../../state/extensionConfig";
import { configExtras } from "../../state/featurePack/contributions";
import { collectFluentVars, currentTheme } from "../../webview/themeVars";
import { WEBVIEW_PROTOCOL_VERSION as V, type PageToHost } from "../../webview/protocol";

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
  explicitHeight.value ?? Math.max(420, Math.min(1400, viewportHeight.value - 300)),
);

const src = computed(() => {
  const base = props.installPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = props.entry.replace(/^\/+/, "");
  if (!base) return "";
  // convertFileSrc 把整条路径百分号编码（`/` → `%2F`），于是 index.html 里的相对资源
  // `./assets/main.js` 会塌成 `http://asset.localhost/assets/main.js`（丢掉目录前缀）→
  // 落到 asset scope 之外 → 403 白屏。把 `%2F` 还原成字面 `/`：宿主解码后路径不变，但
  // 相对解析能正确落到 `…/ui/assets/*`（仍在 `$APPDATA/feature-packs/**` 内）。
  return convertFileSrc(`${base}/${rel}`).replace(/%2F/g, "/");
});

const allowedCommands = computed(() => props.permissions ?? []);
const allowedEvents = computed(() => props.events ?? []);

/** 归一化宿主 query：剔除 null，数组去掉 null 项，供页面深链预选读取。 */
const initQuery = computed<Record<string, string | string[]>>(() => {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(props.query ?? {})) {
    if (typeof value === "string") out[key] = value;
    else if (Array.isArray(value)) {
      const items = value.filter((v): v is string => typeof v === "string");
      if (items.length) out[key] = items;
    }
  }
  return out;
});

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
    JSON.parse(
      JSON.stringify({
        type: "afm:init",
        v: V,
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
        query: initQuery.value,
      }),
    ) as Record<string, unknown>,
  );
}

const unlisteners = new Map<string, UnlistenFn>();

async function subscribe(event: string): Promise<void> {
  // 页面只能订阅清单声明过的事件；未声明的静默忽略（init 里已告诉它有哪些）。
  if (!allowedEvents.value.includes(event) || unlisteners.has(event)) return;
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
  if (!allowedCommands.value.includes(command)) {
    postToFrame({
      type: "afm:invoke-result",
      v: V,
      id,
      ok: false,
      error: `command '${command}' is not permitted for this webview`,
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

function onMessage(event: MessageEvent<PageToHost>): void {
  const frameWindow = frame.value?.contentWindow;
  if (!frameWindow || event.source !== frameWindow) return;
  const data = event.data;
  if (!data || typeof data !== "object" || data.v !== V) return;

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
    case "afm:resize":
      if (Number.isFinite(data.height) && data.height > 0) {
        explicitHeight.value = Math.max(240, Math.min(4000, data.height));
      }
      break;
    default:
      break;
  }
}

/** 主题变化时同步给页面（不重新加载，避免页面状态丢失）。 */
function pushTheme(): void {
  postToFrame({
    type: "afm:theme",
    v: V,
    cssVars: collectFluentVars(),
    theme: currentTheme(),
  });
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
// 内嵌 PackConfigForm 不出现。这里监听 configExtras，一旦有值就补发一次 init，
// 页面 onInit 订阅者据此刷新配置声明，无需重载 iframe。
watch(configExtras, () => {
  if (frame.value) sendInit();
});
</script>

<template>
  <div class="ext-webview-wrap">
    <div v-if="!src" class="ext-webview-empty">
      {{ t("extensions.webviewUnavailable", { id: packId }) }}
    </div>
    <iframe
      v-else
      ref="frame"
      class="ext-webview"
      :src="src"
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
