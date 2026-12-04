// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识弹窗 Markdown 源码行锚点渲染。
 *
 * 在 marked 渲染产物上注入 `data-afm-line="{起始源码行}"`（1-based）：
 * 每个可见块级元素（p/h1-h6/ul/ol/li/blockquote/pre/table/hr/div 等）都标出
 * 它对应 Markdown 源码的起始行，供弹窗内查找定位 / 搜索命中跳转
 * （`jumpToLine`）与命中块闪烁使用。行号随后经过 DOMPurify 消毒保留
 * （data-* 默认放行）。
 *
 * 实现约束（marked v18 行为，经实测钉死）：
 * - 顶层 token 的 raw 依次拼接 == 源码全文；块级容器的子 token raw 是
 *   「去标记 / 去缩进」版本，不能与父 raw 做子串匹配，但**行数逐行对应**
 *   （一行源码 = 容器内容一行）。因此每个容器（blockquote / list item）
 *   持有自己的 token 队列 + 行游标，跳过不产出可见块级元素的 token
 *   （space / def / checkbox / text）时累加其换行数。
 * - 列表项 raw 依次拼接 == 列表 raw（含项间空行）；列表自算每项起始行。
 * - `renderer.list()` 内部按序调 `this.listitem(item)`；`renderer.listitem()`
 *   内部调 `this.parser.parse(item.tokens)`（松散项的 text 已被 Lexer 转成
 *   paragraph token）；`renderer.blockquote()` 内部调
 *   `this.parser.parse(token.tokens)`——重写这三个方法推入子上下文即可。
 * - 块级与行内 `html` 共用 `renderer.html()`：行内 token 无 `block` 标记
 *   语义（block: false），不得动队列。
 */

import { lexer, parser, Renderer, type Token, type Tokens } from "marked";

/** 渲染选项：与知识弹窗正文渲染一致（软换行保留，「一行一块」）。 */
const MARKED_OPTIONS = { async: false, gfm: true, breaks: true } as const;

/** 会产出可见块级元素（需要行锚点）的 token 类型。 */
const ANCHORED_TOKEN_TYPES = new Set([
  "heading",
  "paragraph",
  "code",
  "blockquote",
  "list",
  "table",
  "hr",
  "html",
]);

function countNewlines(raw: string): number {
  const matches = raw.match(/\n/g);
  return matches === null ? 0 : matches.length;
}

/** 把 `data-afm-line` 注入产物首个标签（`<ol start="3">`、`<pre><code>` 等均命中标签名）。 */
function injectSourceLine(html: string, line: number): string {
  return html.replace(
    /^(\s*<[a-zA-Z][a-zA-Z0-9-]*)/,
    `$1 data-afm-line="${line}"`,
  );
}

/** 一个容器（顶层 / blockquote / list item）的 token 队列与行游标。 */
type LineContext = {
  tokens: Token[];
  index: number;
  /** tokens[index] 的起始源码行。 */
  line: number;
};

/**
 * 注入源码行锚点的 marked 渲染器。
 * 队列来自与解析同一份词法产物（单次 lex，Parser 直接消费，不二次词法）。
 */
export class SourceLineRenderer extends Renderer {
  private readonly contexts: LineContext[];
  /** 每个活跃 list 待分配的项起始行（`renderer.list()` 内按序 shift 给 listitem）。 */
  private readonly pendingItemLines: number[][] = [];

  constructor(tokens: Token[]) {
    super();
    this.contexts = [{ tokens, index: 0, line: 1 }];
  }

  private currentContext(): LineContext {
    return this.contexts[this.contexts.length - 1];
  }

  /**
   * 从当前上下文消费下一个需要锚点的 token：先跳过不出可见块级元素的
   * token（space / def / checkbox / text 等，累加其换行数），返回被消费
   * token 的起始源码行；队列耗尽返回 null（不注入锚点，优雅降级）。
   */
  private takeLine(): number | null {
    const ctx = this.currentContext();
    while (
      ctx.index < ctx.tokens.length &&
      !ANCHORED_TOKEN_TYPES.has(ctx.tokens[ctx.index].type)
    ) {
      ctx.line += countNewlines(ctx.tokens[ctx.index].raw);
      ctx.index += 1;
    }
    if (ctx.index >= ctx.tokens.length) return null;
    const line = ctx.line;
    ctx.line += countNewlines(ctx.tokens[ctx.index].raw);
    ctx.index += 1;
    return line;
  }

  /** 块级容器：先取本容器起始行，再以子 token 队列建立行上下文。 */
  override blockquote(token: Tokens.Blockquote): string {
    const line = this.takeLine();
    if (line === null) return super.blockquote(token);
    this.contexts.push({ tokens: token.tokens, index: 0, line });
    const html = super.blockquote(token);
    this.contexts.pop();
    return injectSourceLine(html, line);
  }

  override list(token: Tokens.List): string {
    const line = this.takeLine();
    if (line === null) return super.list(token);
    // 列表项 raw 依次拼接 == 列表 raw：从列表起始行推每项起始行。
    const itemLines: number[] = [];
    let cursor = line;
    for (const item of token.items) {
      itemLines.push(cursor);
      cursor += countNewlines(item.raw);
    }
    this.pendingItemLines.push(itemLines);
    const html = super.list(token);
    this.pendingItemLines.pop();
    return injectSourceLine(html, line);
  }

  override listitem(item: Tokens.ListItem): string {
    const stack = this.pendingItemLines[this.pendingItemLines.length - 1];
    const line =
      stack !== undefined && stack.length > 0
        ? (stack.shift() as number)
        : this.currentContext().line;
    this.contexts.push({ tokens: item.tokens, index: 0, line });
    const html = super.listitem(item);
    this.contexts.pop();
    return injectSourceLine(html, line);
  }

  override heading(token: Tokens.Heading): string {
    const line = this.takeLine();
    const html = super.heading(token);
    return line === null ? html : injectSourceLine(html, line);
  }

  override paragraph(token: Tokens.Paragraph): string {
    const line = this.takeLine();
    const html = super.paragraph(token);
    return line === null ? html : injectSourceLine(html, line);
  }

  override code(token: Tokens.Code): string {
    const line = this.takeLine();
    const html = super.code(token);
    return line === null ? html : injectSourceLine(html, line);
  }

  override table(token: Tokens.Table): string {
    const line = this.takeLine();
    const html = super.table(token);
    return line === null ? html : injectSourceLine(html, line);
  }

  override hr(token: Tokens.Hr): string {
    const line = this.takeLine();
    const html = super.hr(token);
    return line === null ? html : injectSourceLine(html, line);
  }

  override html(token: Tokens.HTML | Tokens.Tag): string {
    // 行内 html（block: false）不经块级队列，原样放行。
    if (!token.block) return super.html(token);
    const line = this.takeLine();
    const html = super.html(token);
    return line === null ? html : injectSourceLine(html, line);
  }
}

/**
 * 渲染 Markdown 并注入源码行锚点（`data-afm-line`）。
 * 单次词法 + 直接 Parser 消费（同一份 token 既当队列又当解析输入）。
 */
export function renderMarkdownWithLineAnchors(src: string): string {
  const tokens = lexer(src, MARKED_OPTIONS);
  const renderer = new SourceLineRenderer(tokens);
  return parser(tokens, { ...MARKED_OPTIONS, renderer });
}
