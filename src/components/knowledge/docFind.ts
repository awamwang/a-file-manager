// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识弹窗内文档查找（Ctrl+F 查找条）与搜索命中词高亮的纯函数与 DOM 工具。
 *
 * 两种高亮互不计数：
 * - `data-afm-find`：查找条的子串匹配（大小写不敏感），有当前项/总数。
 * - `data-afm-term`：从全局搜索打开时对命中词（按空白拆词，OR 匹配）的一次性标记。
 *
 * 纯函数（escapeRegExp / buildFindRegex / buildTermRegex / parseChunkLines）
 * 不依赖 DOM，可被 Node 门禁直接 import；DOM 工具在非浏览器环境为 no-op。
 */

export type HighlightAttr = "data-afm-find" | "data-afm-term";

/** 查找标记数量上限：超大文档防止一次性拆分过多文本节点造成卡顿。 */
export const MAX_FIND_MARKS = 500;

/** chunk 行串（"3" 或 "3-5"）解析失败时的返回值。 */
export type ParsedChunkLines = { start: number; end: number } | null;

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 查找条正则：整段查询作为一个子串，大小写不敏感。空查询返回 null。 */
export function buildFindRegex(query: string): RegExp | null {
  const q = query.trim();
  if (q.length === 0) return null;
  return new RegExp(escapeRegExp(q), "gi");
}

/** 命中词正则：按空白拆词、各自转义后 OR，大小写不敏感。无可行词返回 null。 */
export function buildTermRegex(query: string): RegExp | null {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0)
    .map((term) => escapeRegExp(term));
  if (terms.length === 0) return null;
  return new RegExp(`(?:${terms.join("|")})`, "gi");
}

/**
 * 解析搜索服务的 chunk 行串：`"3"`（单行）或 `"3-5"`（范围）。
 * 非法输入（非整数、start < 1、end < start、越界大数）返回 null。
 */
export function parseChunkLines(chunk: string | undefined): ParsedChunkLines {
  if (typeof chunk !== "string") return null;
  const match = /^(\d+)(?:-(\d+))?$/.exec(chunk);
  if (match === null) return null;
  const start = Number.parseInt(match[1], 10);
  const end =
    match[2] === undefined
      ? start
      : Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start < 1 || end < start) return null;
  return { start, end };
}

function isSkipElement(node: Element): boolean {
  return (
    node.hasAttribute("data-afm-chip") ||
    node.tagName === "MARK" ||
    node.hasAttribute("data-afm-line-jump-marker")
  );
}

/** 递归收集可标记的文本节点：跳过芯片（data-afm-chip）、已有标记与临时跳转锚。 */
export function collectMarkableTextNodes(root: Element): Text[] {
  const result: Text[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node as Text).length > 0) result.push(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (isSkipElement(el)) return;
    for (const child of Array.from(el.childNodes)) walk(child);
  };
  for (const child of Array.from(root.childNodes)) walk(child);
  return result;
}

/**
 * 用正则标记 root 内的匹配文本（包裹 `<mark data-afm-find|term>`）。
 * 返回创建的标记元素列表（按文档顺序，调用方据此管理当前项）。
 * 达到 {@link MAX_FIND_MARKS} 后停止标记与计数（超大文档防卡顿）。
 */
export function highlightMatches(
  root: Element,
  regex: RegExp,
  attr: HighlightAttr,
): MarkElement[] {
  if (typeof document === "undefined") return [];
  const marks: MarkElement[] = [];
  // collectMarkableTextNodes 收集的是拆分前的文本节点；
  // 逐个处理后新拆出的 mark 不再进入遍历（快照数组）。
  const textNodes = collectMarkableTextNodes(root);
  for (const textNode of textNodes) {
    if (marks.length >= MAX_FIND_MARKS) break;
    const text = textNode.data;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    let last = 0;
    while ((match = regex.exec(text)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      if (marks.length >= MAX_FIND_MARKS) break;
      const start = match.index;
      if (start > last) {
        textNode.parentNode?.insertBefore(
          document.createTextNode(text.slice(last, start)),
          textNode,
        );
      }
      const mark = document.createElement("mark");
      mark.setAttribute(attr, "");
      mark.textContent = text.slice(start, start + match[0].length);
      textNode.parentNode?.insertBefore(mark, textNode);
      marks.push(mark);
      last = start + match[0].length;
    }
    if (marks.length >= MAX_FIND_MARKS) break;
    if (last > 0) {
      textNode.data = text.slice(last);
    }
  }
  return marks;
}

/** 查找条标记元素（供当前项高亮 / 计数；classList 即够用）。 */
export type MarkElement = Element;

/**
 * 估算标记所在的 1-based 源码行：取包裹标记的最内层行锚点
 * （`data-afm-line`），再按锚点块内位于标记之前的 `<br>` 个数推算
 * （`breaks: true` 下块内每个软换行对应一行源码）。
 * 与弹窗 `jumpToLine` 的「第 k 个 `<br>` 之后 = 锚点行 + k」同一映射，
 * 方向相反。无锚点 / 行号非法返回 NaN。
 */
function markSourceLine(mark: Element): number {
  const anchor = mark.closest<HTMLElement>("[data-afm-line]");
  if (!anchor) return Number.NaN;
  const line = Number(anchor.dataset.afmLine);
  if (!Number.isSafeInteger(line) || line < 1) return Number.NaN;
  const brs = Array.from(anchor.querySelectorAll("br")).filter(
    (br) => br.closest("[data-afm-line]") === anchor,
  );
  let count = 0;
  for (const br of brs) {
    // br 按文档序排列；统计位于标记之前的 br
    // （compareDocumentPosition 返回 PRECEDING = 参数节点在 this 之前）。
    if (mark.compareDocumentPosition(br) & Node.DOCUMENT_POSITION_PRECEDING) {
      count += 1;
    } else {
      break;
    }
  }
  return line + count;
}

/**
 * 统计块内查询词（命中词正则）出现次数：块取包裹标记的最内层
 * 行锚点（`data-afm-line`），计数其全部可见文本。
 */
function countBlockTermMatches(mark: Element, regex: RegExp): number {
  const block = mark.closest("[data-afm-line]");
  const text = block?.textContent ?? "";
  if (text.length === 0) return 0;
  regex.lastIndex = 0;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    count += 1;
  }
  return count;
}

/**
 * 从命中词标记里挑出最贴近源码行区间 [start, end] 的一个：
 * - 区间内有标记：取查询词在所属块内出现次数最多的（同次数取文档序
 *   靠前的）——服务端 chunk 是固定行窗、会横跨多个主题块，块内词密度
 *   比行距更能代表命中的主题块；
 * - 区间内没有标记：退回按行距最近（同距离取密度高者）。
 * 无可用标记返回 null。
 */
export function pickMarkInLineRange(
  marks: MarkElement[],
  start: number,
  end: number,
  termRegex: RegExp | null,
): MarkElement | null {
  let best: MarkElement | null = null;
  let bestInWindow = -1;
  let bestDensity = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const mark of marks) {
    const line = markSourceLine(mark);
    const hasLine = Number.isSafeInteger(line);
    const inWindow = hasLine && line >= start && line <= end ? 1 : 0;
    const dist = !hasLine
      ? Number.POSITIVE_INFINITY
      : line < start
        ? start - line
        : line > end
          ? line - end
          : 0;
    const density =
      inWindow === 1 && termRegex !== null
        ? countBlockTermMatches(mark, termRegex)
        : 0;
    const better =
      inWindow > bestInWindow ||
      (inWindow === bestInWindow &&
        (inWindow === 1
          ? density > bestDensity
          : dist < bestDist ||
            (dist === bestDist && density > bestDensity)));
    if (better) {
      best = mark;
      bestInWindow = inWindow;
      bestDensity = density;
      bestDist = dist;
    }
  }
  return best;
}

/** 拆除查找条标记（unwrap，保留文本），随后合并相邻文本节点。 */
export function clearFindMarks(root: Element): void {
  unwrapMarks(root, "mark[data-afm-find]");
}

/** 拆除全部高亮标记（查找 data-afm-find + 命中词 data-afm-term）。 */
export function clearAllHighlightMarks(root: Element): void {
  unwrapMarks(root, "mark[data-afm-find], mark[data-afm-term]");
}

function unwrapMarks(root: Element, selector: string): void {
  const marks = root.querySelectorAll(selector);
  for (const mark of Array.from(marks)) {
    const parent = mark.parentNode;
    if (parent === null) continue;
    while (mark.firstChild !== null) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  }
  root.normalize();
}
