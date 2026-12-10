<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<!--
  知识弹窗（ADR 0017，单实例）：搜索命中知识文件行 Enter 打开；
  - Rust `knowledge_service_read_doc` 读取索引根下文档全文（服务端强制路径边界）；
  - markdown 渲染（marked + DOMPurify 消毒）；软换行按源码行保留（breaks: true）——
    知识笔记多为 Logseq 风格「一行一块」，GFM 默认把软换行折成空格会让整段挤成一行；
    渲染产物带源码行锚点（docAnchors.ts，data-afm-line）；
  - 全局搜索命中打开时：滚动跳到命中源码行并闪烁命中块，命中词一次性标记
    （docFind.ts，data-afm-term）；弹窗内查找条按宿主主修饰键打开/步进
    （Windows Ctrl+F / F3，macOS ⌘G / ⇧⌘G；Esc 只关查找条不关弹窗——模态
    捕获阶段优先于全局 folderSearchCtrlF）。
  - 文内掩码 token（[REDACTED:label:hash8] / [vault:label:hash8]）→ 私用区占位符 →
    消毒后替换为 chip 槽位，手动挂载 KnowledgeSecretChip（复制 / 5s 短显）。
  - 相对图片（`![](../assets/x.jpg)`）：解析回知识根内绝对路径后用 preview_load
    取回 data: URL 内联——弹窗按应用 origin 解析相对路径必然裂图；越界路径拒。
  - 单实例：重复打开复用同一弹窗并替换内容；z-index 1050——面板(1000)之上、
    解锁确认框(1100)之下，chip 解锁确认不被遮挡。
  - 「在 AFM 中显示」：关弹窗 → 切资源管理器路由 → 标签条末尾新建标签打开笔记
    所在目录并选中该 .md（ADR 0029）；不再拉起系统文件管理器。
  明文边界：明文只经 Rust 返回值进 vaultChannel 非响应式 Map（5s 自动回掩码）。
-->
<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
  type VNode,
} from "vue";
import { useI18n } from "vue-i18n";
import { createVNode, render } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";
import KnowledgeSecretChip from "./KnowledgeSecretChip.vue";
import { docFindAction } from "./docFindShortcut.ts";
import FluentIcon from "../icons/FluentIcon.vue";
import { resolveKnowledgeAssetPath } from "./assetPath";
import { knowledgeDocAbsPath } from "./docPath.ts";
import { renderMarkdownWithLineAnchors } from "./docAnchors";
import {
  buildFindRegex,
  buildTermRegex,
  clearAllHighlightMarks,
  clearFindMarks,
  highlightMatches,
  pickMarkInLineRange,
  type MarkElement,
} from "./docFind";
import { getCachedPlatformCapabilities } from "../../config/platform.ts";
import { vaultErrorCode } from "../../state/vaultAccess.ts";
import {
  closeKnowledgeDoc,
  knowledgeDocFile,
  knowledgeDocHighlight,
  knowledgeDocLine,
  knowledgeDocLineEnd,
  knowledgeDocOpen,
  knowledgeDocSeq,
} from "../../state/knowledgeDoc.ts";
import { confirmDialogOpen } from "../../state/confirmDialog.ts";
import { promptDialogOpen } from "../../state/promptDialog.ts";

/** 掩码 token（两种形态归一到条目名 [REDACTED:label:hash8]）。 */
const TOKEN_RX = /\[(?:REDACTED|vault):([A-Za-z0-9_-]+):([0-9a-f]{8})\]/g;
/** 私用区占位符：\uE000<idx>\uE001（marked / DOMPurify 原样保留）。 */
const PLACEHOLDER_RX = /\uE000(\d+)\uE001/g;
const PLACEHOLDER_OPEN = "\uE000";
const PLACEHOLDER_CLOSE = "\uE001";

type ChipInfo = {
  entry: string;
  label: string;
};

type KnowledgeDoc = {
  ok: boolean;
  path: string;
  root: string | null;
  content: string;
};

/** preview_load 的图片载荷（只取用得到的字段）。 */
type PreviewImagePayload = {
  kind: string;
  dataUrl: string | null;
};

const { t } = useI18n();

const fileQuery = computed(() => knowledgeDocFile.value);

const loading = ref(false);
/** 加载失败 i18n key（空串 = 无错）。 */
const loadErrorKey = ref("");
const docTitle = ref("");
const docRelPath = ref("");
const docRoot = ref<string | null>(null);
const renderedHtml = ref("");
const chipInfos = ref<ChipInfo[]>([]);

const docEl = ref<HTMLElement | null>(null);

/** 手动挂载的 chip 实例槽位（文档切换/弹窗关闭时释放）。 */
let mountedSlots: HTMLElement[] = [];

let loadEpoch = 0;

const absPath = computed(() => {
  if (!docRoot.value || !docRelPath.value) return "";
  return knowledgeDocAbsPath(docRoot.value, docRelPath.value);
});

/** ---------- 弹窗内查找（Ctrl+F 查找条） ---------- */

const findOpen = ref(false);
const findQuery = ref("");
const findCount = ref(0);
/** 当前匹配序号（1-based；0 = 无匹配）。 */
const findIndex = ref(0);
const findInputEl = ref<HTMLInputElement | null>(null);
/** 查找条创建的标记列表（文档顺序；index 即 findIndex-1）。 */
let findMarks: MarkElement[] = [];
let findDebounceTimer: number | null = null;
let flashTimer: number | null = null;

function openFind(): void {
  findOpen.value = true;
  void nextTick(() => {
    findInputEl.value?.focus();
    findInputEl.value?.select();
    // 重开查找条：预填查询（打开命中带入）时恢复标记与计数。
    if (findMarks.length === 0 && findQuery.value.trim()) runFind();
  });
}

function closeFind(): void {
  findOpen.value = false;
  const host = docEl.value;
  if (host) clearFindMarks(host);
  findMarks = [];
  findCount.value = 0;
  findIndex.value = 0;
}

/** 按当前查询重跑子串查找（清旧标记 → 重新标记 → 滚到第一处）。 */
function runFind(): void {
  const host = docEl.value;
  if (!host || !renderedHtml.value) {
    findMarks = [];
    findCount.value = 0;
    findIndex.value = 0;
    return;
  }
  clearFindMarks(host);
  findMarks = [];
  const regex = buildFindRegex(findQuery.value);
  if (!regex) {
    findCount.value = 0;
    findIndex.value = 0;
    return;
  }
  findMarks = highlightMatches(host, regex, "data-afm-find");
  findCount.value = findMarks.length;
  findIndex.value = findMarks.length > 0 ? 1 : 0;
  updateCurrentMark();
}

function stepFind(delta: number): void {
  if (findMarks.length === 0) {
    // 标记丢失（如查找条关闭后重开）但有查询：先跑一次查找再步进。
    if (findQuery.value.trim()) runFind();
    return;
  }
  const next =
    (findIndex.value - 1 + delta + findMarks.length) % findMarks.length;
  findIndex.value = next + 1;
  updateCurrentMark();
}

function updateCurrentMark(): void {
  const current = findMarks[findIndex.value - 1];
  for (const mark of findMarks) {
    mark.classList.toggle("is-current", mark === current);
  }
  current?.scrollIntoView({ block: "center" });
}

// 查找输入防抖：每键只重标一次（150ms）。查找条关闭期间的预填
// （打开命中带入）不自动跑查找——标记只在条打开时维护。
watch(findQuery, () => {
  if (findDebounceTimer !== null) window.clearTimeout(findDebounceTimer);
  findDebounceTimer = window.setTimeout(() => {
    findDebounceTimer = null;
    if (!findOpen.value) return;
    runFind();
  }, 150);
});

/** 命中块短暂闪烁（data-afm-flash + 重排重启动画；2s 后移除）。 */
function flashAnchor(el: HTMLElement): void {
  if (flashTimer !== null) {
    window.clearTimeout(flashTimer);
    flashTimer = null;
  }
  el.removeAttribute("data-afm-flash");
  void el.offsetWidth;
  el.setAttribute("data-afm-flash", "");
  flashTimer = window.setTimeout(() => {
    el.removeAttribute("data-afm-flash");
    flashTimer = null;
  }, 2000);
}

/**
 * 滚动定位到 1-based 源码行：取文档序中行号 <= 目标行的最后一个
 * `data-afm-line` 锚点；`breaks: true` 下块内软换行是 `<br>`，
 * 目标行相对锚点行的第 k 个 `<br>` 之后插临时标记滚动到可视中部，
 * 最后闪烁命中块。
 */
function jumpToLine(line: number): void {
  const host = docEl.value;
  if (!host || !Number.isSafeInteger(line) || line < 1) return;
  const anchors = Array.from(
    host.querySelectorAll<HTMLElement>("[data-afm-line]"),
  );
  let target: HTMLElement | null = null;
  let targetLine = 0;
  for (const anchor of anchors) {
    const anchorLine = Number(anchor.dataset.afmLine);
    if (!Number.isSafeInteger(anchorLine) || anchorLine < 1) continue;
    if (anchorLine <= line) {
      target = anchor;
      targetLine = anchorLine;
    }
  }
  if (!target) return;
  const brs = Array.from(target.querySelectorAll("br")).filter(
    (br) => br.closest("[data-afm-line]") === target,
  );
  const k = Math.min(line - targetLine, brs.length);
  if (k > 0) {
    // 落点在锚点块内第 k 个软换行之后：插临时标记精确定位该行。
    const marker = document.createElement("span");
    marker.setAttribute("data-afm-line-jump-marker", "");
    const br = brs[k - 1];
    br.parentNode?.insertBefore(marker, br.nextSibling);
    marker.scrollIntoView({ block: "center" });
    window.setTimeout(() => marker.remove(), 400);
  } else {
    target.scrollIntoView({ block: "start" });
  }
  flashAnchor(target);
}

/**
 * 文档渲染完成后的定位收尾：清全部标记 → 命中词一次性标记
 * （data-afm-term）→ 预填查找条（不自动打开、不自动跑查找）→
 * 跳转目标源码行并闪烁。
 *
 * 服务端 chunk 是固定行窗（awam-knowledge bm25-index 的 chunkLines），
 * `line` 只是命中窗口的起始行，真实命中行可落在窗口内任意处——
 * 有命中词标记时优先取落在 [line, endLine] 行区间内的标记精确定位
 * （pickMarkInLineRange），无标记或行号不可估时回退 chunk 起始行。
 * 查找条已打开且预填非空时立即跑一次查找。
 */
function afterDocRendered(): void {
  const host = docEl.value;
  if (!host) return;
  findMarks = [];
  findCount.value = 0;
  findIndex.value = 0;
  clearAllHighlightMarks(host);
  const highlight = knowledgeDocHighlight.value;
  let termMarks: MarkElement[] = [];
  if (highlight) {
    const termRegex = buildTermRegex(highlight);
    if (termRegex) {
      termMarks = highlightMatches(host, termRegex, "data-afm-term");
    }
  }
  findQuery.value = highlight;
  if (findOpen.value && findQuery.value.trim()) runFind();
  const line = knowledgeDocLine.value;
  if (line > 0) {
    const endLine = Math.max(knowledgeDocLineEnd.value, line);
    const mark = pickMarkInLineRange(
      termMarks,
      line,
      endLine,
      highlight ? buildTermRegex(highlight) : null,
    );
    if (mark) {
      mark.scrollIntoView({ block: "center" });
      const block = mark.closest<HTMLElement>("[data-afm-line]");
      if (block) flashAnchor(block);
    } else {
      jumpToLine(line);
    }
  }
}

function unmountChips(): void {
  for (const slot of mountedSlots) render(null, slot);
  mountedSlots = [];
}

function mountChips(): void {
  const root = docEl.value;
  if (!root) return;
  const slots = root.querySelectorAll<HTMLElement>("[data-afm-chip]");
  for (const slot of slots) {
    const idx = Number(slot.dataset.afmChip);
    const chip = chipInfos.value[idx];
    if (!chip) continue;
    const vnode: VNode = createVNode(KnowledgeSecretChip, {
      entry: chip.entry,
      label: chip.label,
      t: (key: string) => t(key),
    });
    render(vnode, slot);
    mountedSlots.push(slot);
  }
}

/** 掩码 token → 私用区占位符；chips 按条目名去重（label 保留首个）。 */
function extractChips(content: string): { text: string; chips: ChipInfo[] } {
  const chips: ChipInfo[] = [];
  const index = new Map<string, number>();
  const text = content.replace(
    TOKEN_RX,
    (_match: string, label: string, hash: string): string => {
      const entry = `[REDACTED:${label}:${hash}]`;
      let chipIdx = index.get(entry);
      if (chipIdx === undefined) {
        chipIdx = chips.length;
        index.set(entry, chipIdx);
        chips.push({ entry, label });
      }
      return `${PLACEHOLDER_OPEN}${chipIdx}${PLACEHOLDER_CLOSE}`;
    },
  );
  return { text, chips };
}

/**
 * 消毒策略：禁掉 style/form/iframe 与事件属性；
 * `input` 只放行 GFM 任务列表的 disabled checkbox（其余 input 一律剔除）——
 * FORBID_TAGS 含 input 时 `- [ ] 待办` 的勾选框会被整块抹掉，只剩文字。
 */
function sanitizeMarkdown(html: string): string {
  DOMPurify.addHook("uponSanitizeElement", (currentNode, hookEvent) => {
    if (hookEvent.tagName !== "input") return;
    const el = currentNode as Element;
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (type !== "checkbox" || !el.hasAttribute("disabled")) el.remove();
  });
  try {
    return DOMPurify.sanitize(html, {
      FORBID_TAGS: ["style", "form", "iframe"],
      FORBID_ATTR: ["style", "onerror", "onload", "onclick"],
    });
  } finally {
    DOMPurify.removeHook("uponSanitizeElement");
  }
}

/**
 * 笔记里的相对图片：弹窗按应用 origin 解析必然裂图 →
 * 解析回知识根内的绝对路径，用 preview_load 取回 data: URL 内联显示。
 * 取不到（越界 / 非图片 / 超 8MiB）就保留原相对路径，行为与修复前一致。
 */
async function inlineKnowledgeImages(
  root: string | null,
  docRelPath: string,
): Promise<void> {
  const host = docEl.value;
  if (!host || !root) return;
  const imgs = Array.from(host.querySelectorAll<HTMLImageElement>("img"));
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      const abs = resolveKnowledgeAssetPath(root, docRelPath, src);
      if (!abs) return;
      try {
        const payload = await invoke<PreviewImagePayload>("preview_load", {
          path: abs,
        });
        if (payload.kind === "image" && payload.dataUrl) img.src = payload.dataUrl;
      } catch {
        // 取不到就保持原相对路径（裂图），不打断正文渲染
      }
    }),
  );
}

/** 渲染管线：token→占位符 → marked（源码行锚点注入）→ DOMPurify 消毒 → 占位符替换为 chip 槽位。 */
function renderMarkdown(content: string): { html: string; chips: ChipInfo[] } {
  const { text, chips } = extractChips(content);
  const parsed = renderMarkdownWithLineAnchors(text);
  const safe = sanitizeMarkdown(parsed);
  const html = safe.replace(
    PLACEHOLDER_RX,
    (_match: string, idx: string): string =>
      `<span data-afm-chip="${Number(idx)}"></span>`,
  );
  return { html, chips };
}

function titleFromPath(rel: string): string {
  const base = rel.split(/[\\/]/).pop() ?? rel;
  return base.replace(/\.md$/i, "");
}

function errorKeyOf(code: string): string {
  if (code === "doc_not_found") return "knowledgeView.notFound";
  if (code === "doc_too_large") return "knowledgeView.tooLarge";
  if (code === "invalid_path") return "knowledgeView.invalidPath";
  if (code === "offline") return "knowledgeView.offline";
  return "knowledgeView.loadFailed";
}

async function loadDoc(rel: string): Promise<void> {
  const seq = ++loadEpoch;
  loading.value = true;
  loadErrorKey.value = "";
  renderedHtml.value = "";
  chipInfos.value = [];
  docTitle.value = "";
  docRelPath.value = "";
  docRoot.value = null;
  unmountChips();
  try {
    const doc = await invoke<KnowledgeDoc>("knowledge_service_read_doc", {
      path: rel,
    });
    if (seq !== loadEpoch) return;
    docRelPath.value = doc.path;
    docRoot.value = doc.root;
    docTitle.value = titleFromPath(doc.path);
    const { html, chips } = renderMarkdown(doc.content);
    renderedHtml.value = html;
    chipInfos.value = chips;
    loading.value = false;
    await nextTick();
    if (seq !== loadEpoch) return;
    mountChips();
    afterDocRendered();
    void inlineKnowledgeImages(doc.root, doc.path);
  } catch (error) {
    if (seq !== loadEpoch) return;
    loadErrorKey.value = errorKeyOf(vaultErrorCode(error));
    loading.value = false;
  }
}

watch(
  fileQuery,
  (rel) => {
    if (rel) void loadDoc(rel);
    else {
      loadEpoch++;
      loading.value = false;
      loadErrorKey.value = "";
      renderedHtml.value = "";
      chipInfos.value = [];
      docTitle.value = "";
      docRelPath.value = "";
      docRoot.value = null;
      unmountChips();
    }
  },
  { immediate: true },
);

// 同文件重开（弹窗未关、fileQuery 不变 → loadDoc 不会重跑）：
// seq 变化时重放定位收尾——命中词标记 + 源码行跳转。
// 新文件的定位由 loadDoc 完成路径（afterDocRendered）覆盖。
watch(knowledgeDocSeq, () => {
  if (!knowledgeDocOpen.value) return;
  if (loading.value || loadErrorKey.value) return;
  const requested = knowledgeDocFile.value;
  const rendered = docRelPath.value;
  if (!requested || !rendered) return;
  if (requested.replace(/\\/g, "/") !== rendered.replace(/\\/g, "/")) return;
  afterDocRendered();
});

// 弹窗关闭：复位查找条（防抖计时器停止；标记随正文 DOM 卸载）。
watch(knowledgeDocOpen, (open) => {
  if (open) return;
  findOpen.value = false;
  findQuery.value = "";
  findCount.value = 0;
  findIndex.value = 0;
  findMarks = [];
  if (findDebounceTimer !== null) {
    window.clearTimeout(findDebounceTimer);
    findDebounceTimer = null;
  }
});

function onKeydown(event: KeyboardEvent): void {
  if (!knowledgeDocOpen.value) return;
  // chip 解锁确认框 / 输入框打开时由各自 Host 优先接管 Esc。
  if (confirmDialogOpen.value || promptDialogOpen.value) return;
  // 平台化查找键：Windows Ctrl+F / F3，macOS ⌘G / ⇧⌘G（兼容 Ctrl+F）。
  // 本弹窗为模态，捕获阶段拦截优先于全局 folderSearchCtrlF（冒泡阶段派发）。
  const findAction = docFindAction(
    event,
    getCachedPlatformCapabilities().primaryModifier,
    findOpen.value,
  );
  if (findAction) {
    if (findAction === "open") openFind();
    else stepFind(findAction === "previous" ? -1 : 1);
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  // Alt+Esc 等系统切换组合键会向应用派发带修饰键的 Esc：切换应用不应关掉本弹窗。
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  if (findOpen.value) {
    // 查找条打开：Esc 只关查找条（不关弹窗）；步进已由上方 docFindAction
    // 统一处理，其余按键自然落入已聚焦的查找输入框。
    if (event.key === "Escape") {
      closeFind();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    return;
  }
  if (event.key === "Escape") {
    closeKnowledgeDoc();
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown, true);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown, true);
  unmountChips();
  if (findDebounceTimer !== null) {
    window.clearTimeout(findDebounceTimer);
    findDebounceTimer = null;
  }
  if (flashTimer !== null) {
    window.clearTimeout(flashTimer);
    flashTimer = null;
  }
});

/**
 * 「在 AFM 中显示」：不离开本应用——关掉知识页，切到资源管理器路由，
 * 在标签条末尾新建标签打开笔记所在目录，并选中该 .md（ADR 0029）。
 */
async function onShowInNavigator(): Promise<void> {
  const target = absPath.value;
  if (!target) return;
  closeKnowledgeDoc();
  const { revealItemsInNavigator } = await import("../../state/revealInNavigator.ts");
  await revealItemsInNavigator([target], { appendTab: true });
}

function onReload(): void {
  if (fileQuery.value) void loadDoc(fileQuery.value);
}

/** 外链交由系统浏览器打开（拦截 Webview 默认导航）。 */
function onDocClick(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest?.("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href") ?? "";
  if (/^https?:\/\//i.test(href)) {
    event.preventDefault();
    void openUrl(href);
  }
}
</script>

<template>
  <div
    v-if="knowledgeDocOpen"
    class="knowledge-dialog-backdrop"
    role="presentation"
  >
    <!-- 背景不响应点击关闭：切换应用后点回本窗口落在遮罩上会误关；仅 Esc / 关闭按钮关闭。 -->
    <div
      class="knowledge-dialog fluent-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="docTitle || t('knowledgeView.title')"
    >
      <header class="knowledge-header">
        <FluentIcon name="library" size="sm" class="knowledge-header-icon" />
        <div class="knowledge-header-main">
          <h1 class="knowledge-title">
            {{ docTitle || t("knowledgeView.title") }}
          </h1>
          <p v-if="docRelPath" class="knowledge-path">{{ docRelPath }}</p>
        </div>
        <button
          v-if="absPath"
          type="button"
          class="knowledge-action fluent-control"
          @click="onShowInNavigator"
        >
          {{ t("knowledgeView.showInNavigator") }}
        </button>
        <button
          v-if="fileQuery"
          type="button"
          class="knowledge-action fluent-control"
          @click="onReload"
        >
          {{ t("knowledgeView.reload") }}
        </button>
        <button
          type="button"
          class="knowledge-action fluent-control"
          @click="closeKnowledgeDoc"
        >
          {{ t("chrome.close") }}
        </button>
      </header>
      <!-- 弹窗内查找条（Windows Ctrl+F / macOS ⌘G 打开；Esc 只关查找条）。 -->
      <div v-if="findOpen" class="knowledge-findbar" role="search">
        <FluentIcon name="search" size="sm" class="knowledge-findbar-icon" />
        <input
          ref="findInputEl"
          v-model="findQuery"
          type="text"
          class="knowledge-findbar-input fluent-control"
          :placeholder="t('knowledgeView.findPlaceholder')"
          :aria-label="t('knowledgeView.findPlaceholder')"
          :title="t('knowledgeView.findPlaceholder')"
          spellcheck="false"
        />
        <span class="knowledge-findbar-count" aria-live="polite">
          {{
            findCount > 0
              ? `${findIndex}/${findCount}`
              : findQuery
                ? t("knowledgeView.findNoMatch")
                : ""
          }}
        </span>
        <button
          type="button"
          class="knowledge-findbar-btn fluent-control"
          :title="t('knowledgeView.findPrev')"
          :aria-label="t('knowledgeView.findPrev')"
          :disabled="findCount === 0"
          @click="stepFind(-1)"
        >
          <FluentIcon name="arrowUp" size="sm" />
        </button>
        <button
          type="button"
          class="knowledge-findbar-btn fluent-control"
          :title="t('knowledgeView.findNext')"
          :aria-label="t('knowledgeView.findNext')"
          :disabled="findCount === 0"
          @click="stepFind(1)"
        >
          <FluentIcon name="arrowDown" size="sm" />
        </button>
        <button
          type="button"
          class="knowledge-findbar-btn fluent-control"
          :title="t('chrome.close')"
          :aria-label="t('chrome.close')"
          @click="closeFind"
        >
          <FluentIcon name="close" size="sm" />
        </button>
      </div>
      <main class="knowledge-body">
        <p v-if="loading" class="knowledge-status">
          {{ t("knowledgeView.loading") }}
        </p>
        <p
          v-else-if="loadErrorKey"
          class="knowledge-status knowledge-status--error"
        >
          {{ t(loadErrorKey) }}
        </p>
        <article
          v-else
          ref="docEl"
          class="knowledge-doc"
          @click="onDocClick"
          v-html="renderedHtml"
        ></article>
      </main>
    </div>
  </div>
</template>

<style scoped>
.knowledge-dialog-backdrop {
  position: fixed;
  inset: 0;
  /* 面板 1000 之上、解锁确认框 1100 之下：chip 解锁确认始终盖在本弹窗上（ADR 0017）。 */
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.knowledge-dialog {
  /* 近乎文件列表区域大小：随视口响应式缩放，不再固定 56rem 上限。 */
  width: min(92vw, 1720px);
  height: min(90vh, 1040px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.knowledge-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid
    var(--fluent-color-stroke-divider);
}

.knowledge-header-icon {
  color: var(--fluent-color-fill-accent);
}

.knowledge-header-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.knowledge-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.knowledge-path {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.knowledge-action {
  flex-shrink: 0;
}

/* ---------- 弹窗内查找条 ---------- */

.knowledge-findbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-xs) var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid
    var(--fluent-color-stroke-divider);
}

.knowledge-findbar-icon {
  flex-shrink: 0;
  color: var(--fluent-color-text-secondary);
}

.knowledge-findbar-input {
  flex: 1;
  min-width: 0;
  padding: 2px var(--fluent-space-xs);
  border-radius: var(--fluent-radius-sm);
  font-size: var(--fluent-font-size-body);
}

.knowledge-findbar-count {
  flex-shrink: 0;
  text-align: right;
  white-space: nowrap;
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--fluent-color-text-secondary);
}

.knowledge-findbar-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-xs);
  border-radius: var(--fluent-radius-sm);
}

/* ---------- 查找 / 命中词标记与命中块闪烁 ---------- */

.knowledge-doc :deep(mark[data-afm-find]),
.knowledge-doc :deep(mark[data-afm-term]) {
  padding: 0;
  border-radius: 2px;
  color: inherit;
  background: color-mix(
    in srgb,
    var(--fluent-color-fill-accent) 22%,
    transparent
  );
}

.knowledge-doc :deep(mark[data-afm-find].is-current) {
  background: color-mix(
    in srgb,
    var(--fluent-color-fill-accent) 60%,
    transparent
  );
}

.knowledge-doc :deep([data-afm-flash]) {
  border-radius: var(--fluent-radius-sm);
  animation: knowledge-doc-flash 2s ease-out 1;
}

@keyframes knowledge-doc-flash {
  0% {
    background: color-mix(
      in srgb,
      var(--fluent-color-fill-accent) 32%,
      transparent
    );
  }

  100% {
    background: transparent;
  }
}

.knowledge-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--fluent-space-lg);
}

.knowledge-status {
  margin: var(--fluent-space-xl) auto;
  max-width: 44rem;
  text-align: center;
  color: var(--fluent-color-text-secondary);
}

.knowledge-status--error {
  color: var(--fluent-color-text-primary);
}

/* markdown 正文（渲染产物为消毒 HTML，深度选择器穿透 v-html）。 */
.knowledge-doc {
  max-width: 52rem;
  margin: 0 auto;
  font-size: var(--fluent-font-size-body);
  line-height: 1.7;
  word-wrap: break-word;
  -webkit-user-select: text;
  user-select: text;
}

.knowledge-doc :deep(h1),
.knowledge-doc :deep(h2),
.knowledge-doc :deep(h3),
.knowledge-doc :deep(h4) {
  margin: 1.4em 0 0.6em;
  line-height: 1.3;
}

.knowledge-doc :deep(h1) {
  font-size: 1.6em;
}

.knowledge-doc :deep(h2) {
  font-size: 1.35em;
}

.knowledge-doc :deep(h3) {
  font-size: 1.15em;
}

.knowledge-doc :deep(p),
.knowledge-doc :deep(ul),
.knowledge-doc :deep(ol),
.knowledge-doc :deep(blockquote),
.knowledge-doc :deep(pre),
.knowledge-doc :deep(table) {
  margin: 0.6em 0;
}

.knowledge-doc :deep(ul),
.knowledge-doc :deep(ol) {
  padding-left: 1.5em;
}

.knowledge-doc :deep(li) {
  margin: 0.2em 0;
}

.knowledge-doc :deep(a) {
  color: var(--fluent-color-fill-accent);
}

.knowledge-doc :deep(blockquote) {
  padding: 0.2em 1em;
  border-left: 3px solid var(--fluent-color-stroke-divider);
  color: var(--fluent-color-text-secondary);
}

.knowledge-doc :deep(code) {
  padding: 0.1em 0.35em;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fluent-color-text-primary) 8%, transparent);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.9em;
}

.knowledge-doc :deep(pre) {
  padding: var(--fluent-space-sm);
  border-radius: var(--fluent-radius-md);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 8%, transparent);
  overflow-x: auto;
}

.knowledge-doc :deep(pre code) {
  padding: 0;
  background: transparent;
}

.knowledge-doc :deep(table) {
  border-collapse: collapse;
}

.knowledge-doc :deep(th),
.knowledge-doc :deep(td) {
  padding: 0.3em 0.7em;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.knowledge-doc :deep(img) {
  max-width: 100%;
}

.knowledge-doc :deep(hr) {
  margin: 1.5em 0;
  border: 0;
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

/* chip 槽位：行内块，随正文行高排布。 */
.knowledge-doc :deep([data-afm-chip]) {
  display: inline;
}
</style>
