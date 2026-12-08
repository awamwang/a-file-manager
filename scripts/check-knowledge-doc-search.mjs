// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识弹窗内查找 / 搜索命中定位基线门禁（ADR 0017 / ADR 0025）。
 *
 * 覆盖三类回归信号：
 *   1. **源码行锚点渲染**（docAnchors.ts）：弹窗正文每个可见块级元素带
 *      `data-afm-line`（1-based Markdown 源码行）。锚点错位 = 搜索命中跳转
 *      落到错误块。用仓库自带 marked 真跑一份「刁钻文档」（引用定义、松散
 *      列表、嵌套列表、含空行引用、围栏代码、表格、内联 HTML、有序列表、
 *      任务列表、HTML 块），逐锚断言行号；再过一遍弹窗同款 DOMPurify 配置，
 *      断言 data-afm-line 消毒后保留。
 *   2. **纯函数**（docFind.ts）：查找/命中词正则构造、chunk 行串解析
 *      （"3" / "3-5"、非法输入拒绝）——真执行断言。
 *   3. **接线**（source needles）：搜索源把 hit.line/lines/查询词传给
 *      openKnowledgeDoc；弹窗查找条 UI / Esc 分层（确认框守卫 → 平台化
 *      查找键 → 查找条 Esc → 关弹窗 Esc）/ 渲染后定位收尾链路；
 *      6 个语言包的查找条文案键。
 *
 * DOM 标记 / 跳转滚动无法无头执行（无 jsdom，按 ADR 0025 不造假 FE 测试），
 * 用正反源码断言钉住调用链。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdownWithLineAnchors } from "../src/components/knowledge/docAnchors.ts";
import {
  MAX_FIND_MARKS,
  buildFindRegex,
  buildTermRegex,
  escapeRegExp,
  parseChunkLines,
} from "../src/components/knowledge/docFind.ts";
import { docFindAction } from "../src/components/knowledge/docFindShortcut.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Fold CRLF: keep source needle scans EOL-agnostic.
const readFrom = (rel) =>
  readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const dialog = readFrom("src/components/knowledge/KnowledgeDocDialog.vue");
const stateModule = readFrom("src/state/knowledgeDoc.ts");
const searchSource = readFrom("src/search/sources/knowledge.ts");

// ---------------------------------------------------------------------------
// 1. 源码行锚点：刁钻文档真渲染（行号 = Markdown 源 1-based 行）
// ---------------------------------------------------------------------------
const src = [
  "# T", // 1
  "", // 2
  "[ref]: https://example.com", // 3  引用定义：不出块，但占一行
  "", // 4
  "p1 line1", // 5
  "p1 line2", // 6
  "", // 7
  "- a", // 8   项间空行 → 松散列表：项内是 paragraph token
  "", // 9
  "- b", // 10
  "", // 11
  "- parent", // 12
  "  parent line2", // 13
  "  - child1", // 14 嵌套列表（缩进续行 +2）
  "  - child2", // 15
  "- after", // 16
  "", // 17
  "> q1", // 18
  "> q2", // 19
  ">", // 20  引用内空行：space token 带 2 个换行 → q3 在 21
  "> q3", // 21
  "", // 22
  "```js", // 23
  "code1", // 24
  "code2", // 25
  "```", // 26
  "", // 27
  "| h1 | h2 |", // 28
  "| -- | -- |", // 29
  "| a  | b  |", // 30
  "", // 31
  "text with [ref] link <b>bold</b>", // 32 内联 HTML：不碰块队列
  "", // 33
  "tail", // 34
  "", // 35
  "1. one", // 36 有序列表
  "2. two", // 37
  "", // 38
  "- [ ] todo A", // 39 任务列表：checkbox 是可跳过块 token
  "- [x] todo B", // 40
  "", // 41
  "<div>", // 42 HTML 块
  "html block", // 43
  "</div>", // 44
].join("\n");

const html = renderMarkdownWithLineAnchors(src);

const anchors = [
  ["h1", 1, "ATX 标题"],
  ["p", 5, "段落（软换行跨行，锚在首行）"],
  ["ul", 8, "松散列表锚在首项行"],
  ["li", 8, "松散列表项 a"],
  ["p", 8, "松散项内段落与项同行"],
  ["li", 10, "松散列表项 b"],
  ["p", 10, "松散项 b 内段落"],
  ["li", 12, "带续行与嵌套列表的项 parent"],
  ["p", 12, "项内段落锚在项行（text 尾换行使续行 +1）"],
  ["ul", 14, "嵌套列表跳过续行换行（12+2）"],
  ["li", 14, "嵌套项 child1"],
  ["li", 15, "嵌套项 child2"],
  ["li", 16, "项 after"],
  ["p", 16, "项 after 内段落"],
  ["blockquote", 18, "引用块锚在首行"],
  ["p", 18, "引用内段落（q1/q2）"],
  ["p", 21, "引用内空行后的段落（space token 2 换行 → 21）"],
  ["pre", 23, "围栏代码块锚在开栏行"],
  ["table", 28, "表格锚在表头行"],
  ["p", 32, "含引用链接与内联 HTML 的段落"],
  ["p", 34, "尾段"],
  ["ol", 36, "有序列表锚在首项行"],
  ["li", 36, "有序项 one"],
  ["li", 37, "有序项 two"],
  ["ul", 39, "任务列表锚在首项行"],
  ["li", 39, "任务项 A（checkbox 跳过不吃行）"],
  ["li", 40, "任务项 B"],
  ["div", 42, "HTML 块锚在首行"],
];
for (const [tag, line, label] of anchors) {
  assert.ok(
    new RegExp(`<${tag} data-afm-line="${line}"`).test(html),
    `${label}: 期望 <${tag} data-afm-line="${line}">`,
  );
}

// 数量守恒：每个锚只注入一次，不重复不遗漏。
assert.equal(
  (html.match(/<li data-afm-line/g) || []).length,
  10,
  "列表项锚数量（主列表 6 + 有序 2 + 任务 2）",
);
assert.equal(
  (html.match(/<p data-afm-line/g) || []).length,
  9,
  "段落锚数量（5 顶层 + 4 松散项内）",
);
assert.equal(
  (html.match(/data-afm-line=/g) || []).length,
  anchors.length,
  "锚点总数与逐条断言一致（无多余注入）",
);
// 内联 HTML 不注入、不消费块队列。
assert.ok(
  !/<b data-afm-line/.test(html),
  "内联 HTML 标签不得注入锚点",
);
assert.ok(
  !/<input data-afm-line/.test(html),
  "任务列表 checkbox 不得注入锚点",
);

// 锚点注入必须在 DOMPurify 消毒之前（渲染管线顺序），data-* 属性
// 由 DOMPurify 默认放行（ALLOW_DATA_ATTR）——弹窗管线真跑无法无头执行，
// 此处钉住管线顺序：先锚点后消毒。
const renderPipelineAt = dialog.indexOf("renderMarkdownWithLineAnchors(text)");
const sanitizeAt = dialog.indexOf("sanitizeMarkdown(parsed)");
assert.ok(
  renderPipelineAt >= 0 && sanitizeAt > renderPipelineAt,
  "弹窗渲染管线必须先注入源码行锚点、再 DOMPurify 消毒（data-afm-line 默认保留）",
);

// ---------------------------------------------------------------------------
// 2. docFind 纯函数（真执行）
// ---------------------------------------------------------------------------
assert.equal(escapeRegExp("a.b*c(d)[e]f$g^h?i"), String.raw`a\.b\*c\(d\)\[e\]f\$g\^h\?i`, "escapeRegExp 全量转义");
assert.equal(escapeRegExp("plain"), "plain", "escapeRegExp 无特殊字符原样");

// 查找条正则：整段查询作子串、大小写不敏感。
assert.ok(buildFindRegex("Line2").test("p1 LINE2 here"), "查找子串大小写不敏感");
assert.equal(buildFindRegex(""), null, "空查询不建正则");
assert.equal(buildFindRegex("   "), null, "纯空白查询不建正则");
assert.ok(
  buildFindRegex("a.b").test("xa.by"),
  "查询中的点号按字面量匹配（a.b 不匹配 axb）",
);
assert.ok(!buildFindRegex("a.b").test("axb"), "转义后的点号不得当通配符");

// 命中词正则：按空白拆词 OR 匹配（g 标志有 lastIndex 状态，逐次复位）。
const termRx = buildTermRegex("foo  bar");
termRx.lastIndex = 0;
assert.ok(termRx.test("a foo"), "命中词 OR 匹配 foo");
termRx.lastIndex = 0;
assert.ok(termRx.test("bar b"), "命中词 OR 匹配 bar");
termRx.lastIndex = 0;
assert.ok(!termRx.test("baz qux"), "无命中词的文本不得匹配");
assert.ok(buildTermRegex("A.B").test("xa.by"), "命中词特殊字符转义");
assert.equal(buildTermRegex("  "), null, "纯空白不建命中词正则");

// chunk 行串解析（服务端 /search 的 hit.lines）。
assert.deepEqual(parseChunkLines("3"), { start: 3, end: 3 }, "单行 chunk");
assert.deepEqual(parseChunkLines("3-5"), { start: 3, end: 5 }, "范围 chunk");
assert.equal(parseChunkLines(undefined), null, "缺省 chunk 拒");
assert.equal(parseChunkLines(""), null, "空串拒");
assert.equal(parseChunkLines("abc"), null, "非数字拒");
assert.equal(parseChunkLines("0"), null, "0 行拒（1-based）");
assert.equal(parseChunkLines("-3"), null, "负数拒");
assert.equal(parseChunkLines("5-3"), null, "end < start 拒");
assert.equal(parseChunkLines("3-"), null, "悬空范围拒");
assert.equal(parseChunkLines("99999999999999999999"), null, "超安全整数拒");
assert.deepEqual(parseChunkLines("10-10"), { start: 10, end: 10 }, "同始末范围");
assert.equal(MAX_FIND_MARKS, 500, "查找标记上限 500（超大文档防卡顿）");

// ---------------------------------------------------------------------------
// 3. 接线：搜索源 → 弹窗定位请求 → 弹窗内查找条
// ---------------------------------------------------------------------------
// 3a. 状态：定位请求字段与打开入口。
assert.ok(
  /knowledgeDocLine\b/.test(stateModule) &&
    /knowledgeDocLineEnd\b/.test(stateModule) &&
    /knowledgeDocHighlight\b/.test(stateModule) &&
    /knowledgeDocSeq\b/.test(stateModule),
  "knowledgeDoc 状态必须暴露 line/lineEnd/highlight/seq 定位请求字段",
);
assert.ok(
  /export function openKnowledgeDoc\(\s*file: string,\s*options\?: OpenKnowledgeDocOptions/.test(
    stateModule,
  ),
  "openKnowledgeDoc 必须接受定位选项（line/endLine/highlight）",
);
assert.ok(
  /line = options\?\.line \?\? 0/.test(stateModule) &&
    /endLine = options\?\.endLine \?\? line/.test(stateModule) &&
    /knowledgeDocHighlight\.value = options\?\.highlight \?\? ""/.test(stateModule),
  "定位选项必须带缺省（不传 = 不定位 / 不标记）",
);
assert.ok(
  /knowledgeDocSeq\.value \+= 1/.test(stateModule),
  "每次打开请求必须自增 seq（同文件重开可被观察到）",
);

// 3b. 搜索源：Enter 打开必须带命中行与命中词。
assert.ok(
  /parseChunkLines\(hit\.lines\)/.test(searchSource),
  "搜索源必须解析服务端 chunk 行串",
);
assert.ok(
  /openKnowledgeDoc\(hit\.path, \{\s*\n\s*line: hit\.line,\s*\n\s*endLine: chunk\?\.end,\s*\n\s*highlight: q,\s*\n\s*\}\)/.test(
    searchSource,
  ),
  "Enter 打开知识弹窗必须传 line/endLine/highlight（定位 + 命中词）",
);

// 3c. 弹窗：渲染用带锚点渲染器；渲染后定位收尾。
assert.ok(
  /renderMarkdownWithLineAnchors\(text\)/.test(dialog),
  "弹窗渲染管线必须用源码行锚点渲染器",
);
assert.ok(
  /function afterDocRendered\(\)/.test(dialog) &&
    /clearAllHighlightMarks\(host\)/.test(dialog) &&
    /buildTermRegex\(highlight\)/.test(dialog) &&
    /highlightMatches\(host, termRegex, "data-afm-term"\)/.test(dialog) &&
    /jumpToLine\(line\)/.test(dialog),
  "渲染完成后必须执行定位收尾（清标记 → 命中词标记 → 跳转源码行）",
);
assert.ok(
  /mountChips\(\);\s*\n\s*afterDocRendered\(\);/.test(dialog),
  "定位收尾必须挂在文档渲染完成后（mountChips 之后）",
);
assert.ok(
  /watch\(knowledgeDocSeq, \(\) => \{/.test(dialog),
  "同文件重开（seq 变化）必须重放定位收尾",
);
assert.ok(
  /function jumpToLine\(line: number\)/.test(dialog) &&
    /querySelectorAll<HTMLElement>\("\[data-afm-line\]"\)/.test(dialog) &&
    /data-afm-flash/.test(dialog),
  "跳转必须按 data-afm-line 锚点定位并闪烁命中块",
);

// 3d. 弹窗内查找条 UI。
assert.ok(
  /class="knowledge-findbar"/.test(dialog) &&
    /findPlaceholder/.test(dialog) &&
    /findNoMatch/.test(dialog) &&
    /aria-live="polite"/.test(dialog),
  "查找条必须带输入占位 / 无匹配提示 / 计数 aria-live",
);
assert.ok(
  /@click="stepFind\(-1\)"/.test(dialog) &&
    /@click="stepFind\(1\)"/.test(dialog) &&
    /@click="closeFind"/.test(dialog),
  "查找条必须有上一个 / 下一个 / 关闭按钮",
);
assert.ok(
  /buildFindRegex\(findQuery\.value\)/.test(dialog) &&
    /highlightMatches\(host, regex, "data-afm-find"\)/.test(dialog) &&
    /clearFindMarks\(host\)/.test(dialog),
  "查找必须走子串正则标记（data-afm-find）并支持清除",
);
assert.ok(
  /window\.setTimeout\(\(\) => \{\s*\n\s*findDebounceTimer = null;\s*\n\s*if \(!findOpen\.value\) return;\s*\n\s*runFind\(\);/.test(
    dialog,
  ),
  "查找输入必须防抖，且查找条关闭期间不自动跑查找",
);

// 3e. 键盘分层顺序（indexOf 钉住先后）：确认/输入框守卫 → 平台化查找键 →
//     查找条分支（Esc 只关条）→ 关弹窗 Esc。
const guardAt = dialog.indexOf(
  "if (confirmDialogOpen.value || promptDialogOpen.value) return;",
);
const findActionAt = dialog.indexOf("const findAction = docFindAction(");
const findOpenAt = dialog.indexOf("if (findOpen.value) {");
const findEscAt = dialog.indexOf(
  'if (event.key === "Escape") {\n      closeFind();',
);
const closeDialogAt = dialog.indexOf(
  'if (event.key === "Escape") {\n    closeKnowledgeDoc();',
);
assert.ok(guardAt >= 0, "必须有确认/输入框守卫");
assert.ok(findActionAt > guardAt, "查找键判定必须在守卫之后");
assert.ok(
  dialog.includes("getCachedPlatformCapabilities().primaryModifier"),
  "查找键必须按宿主主修饰键判定",
);
assert.ok(findOpenAt > findActionAt, "查找条分支必须在查找键判定之后");
assert.ok(findEscAt > findOpenAt, "查找条 Esc 只关查找条");
assert.ok(closeDialogAt > findEscAt, "关弹窗 Esc 必须在查找条分支之后");
assert.ok(
  dialog.indexOf("if (findAction === \"open\") openFind();") > findActionAt &&
    dialog.indexOf("stepFind(findAction === \"previous\" ? -1 : 1)") > findActionAt,
  "查找键必须能打开查找条并步进，且阻断全局 folderSearchCtrlF",
);
assert.ok(
  !dialog.includes('event.key.toLowerCase() === "f"') &&
    !dialog.includes('event.key === "F3"'),
  "平台键判定必须收在 docFindShortcut 纯函数里",
);

// 真执行：Windows 与 macOS 的查找键矩阵。
const keyEvent = (init) => ({
  key: "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});
assert.equal(docFindAction(keyEvent({ key: "f", ctrlKey: true }), "ctrl", false), "open");
assert.equal(docFindAction(keyEvent({ key: "F3" }), "ctrl", true), "next");
assert.equal(
  docFindAction(keyEvent({ key: "F3", shiftKey: true }), "ctrl", true),
  "previous",
);
assert.equal(docFindAction(keyEvent({ key: "g", metaKey: true }), "cmd", false), "open");
assert.equal(docFindAction(keyEvent({ key: "G", metaKey: true }), "cmd", true), "next");
assert.equal(
  docFindAction(keyEvent({ key: "g", metaKey: true, shiftKey: true }), "cmd", true),
  "previous",
);
assert.equal(docFindAction(keyEvent({ key: "f", ctrlKey: true }), "cmd", false), "open");
assert.equal(docFindAction(keyEvent({ key: "F3" }), "cmd", true), null, "F3 on macOS is Mission Control");
assert.equal(docFindAction(keyEvent({ key: "g", metaKey: true }), "ctrl", false), null);

// 3f. 6 个语言包的查找条文案。
for (const locale of ["en", "zh-CN", "zh-TW", "ja", "de", "fr"]) {
  const content = readFrom(`src/i18n/locales/${locale}.json`);
  for (const key of [
    "findPlaceholder",
    "findNoMatch",
    "findPrev",
    "findNext",
  ]) {
    assert.ok(
      content.includes(`"knowledgeView"`) && content.includes(`"${key}"`),
      `${locale}.json 缺少 knowledgeView.${key}`,
    );
  }
}

console.log(
  "knowledge-doc-search OK (源码行锚点真渲染 28 锚 + 管线先锚点后消毒；docFind 纯函数断言；搜索源→弹窗定位接线、平台化查找键、Esc 分层顺序、6 语言包文案齐全).",
);
