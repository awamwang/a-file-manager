// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 单实例知识弹窗状态（ADR 0017）：搜索知识文件行 Enter 打开；
 * 重复打开复用同一弹窗实例并替换内容，不叠加第二个弹窗。
 * Host: `components/knowledge/KnowledgeDocDialog.vue`。
 *
 * 弹窗定位契约（全局搜索命中 → 正文源码行）：
 * - `line` / `lineEnd`：命中的 1-based 源码行（范围），用于渲染后跳转滚动。
 * - `highlight`：命中查询词，渲染后做一次性命中词标记（data-afm-term）。
 * - `seq`：每次打开请求自增；弹窗据此区分「同一文档重渲染」与「新请求」。
 */

import { ref } from "vue";

export const knowledgeDocOpen = ref(false);
/** 索引根相对路径（服务端 POST /doc 契约，客户端不拼绝对路径读取）。 */
export const knowledgeDocFile = ref("");
/** 打开请求的定位信息（对本次打开请求的快照，非当前渲染态）。 */
export const knowledgeDocLine = ref(0);
export const knowledgeDocLineEnd = ref(0);
export const knowledgeDocHighlight = ref("");
/** 打开请求序号：每次 openKnowledgeDoc 自增，标识一次新定位请求。 */
export const knowledgeDocSeq = ref(0);

export interface OpenKnowledgeDocOptions {
  /** 滚动定位目标：1-based 源码行（0 = 不定位）。 */
  line?: number;
  /** 定位范围末行（含）；缺省与 line 相同。 */
  endLine?: number;
  /** 命中词一次性标记（空白拆词 OR 匹配）。 */
  highlight?: string;
}

/** 打开（或切换到新文档）：单实例语义，至多一个弹窗。 */
export function openKnowledgeDoc(
  file: string,
  options?: OpenKnowledgeDocOptions,
): void {
  const line = options?.line ?? 0;
  const endLine = options?.endLine ?? line;
  knowledgeDocFile.value = file;
  knowledgeDocLine.value = line;
  knowledgeDocLineEnd.value = endLine;
  knowledgeDocHighlight.value = options?.highlight ?? "";
  knowledgeDocSeq.value += 1;
  knowledgeDocOpen.value = true;
}

export function closeKnowledgeDoc(): void {
  knowledgeDocOpen.value = false;
  knowledgeDocFile.value = "";
  knowledgeDocLine.value = 0;
  knowledgeDocLineEnd.value = 0;
  knowledgeDocHighlight.value = "";
}
