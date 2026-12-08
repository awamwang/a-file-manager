// SPDX-License-Identifier: GPL-3.0-or-later

import { ref } from "vue";

/** 通用 Markdown 文档弹窗是否打开。 */
export const markdownDocumentOpen = ref(false);

/** 当前要读取手册的扩展 pack id（安装目录由后端解析）。 */
export const markdownDocumentPackId = ref<string | null>(null);

export function closeMarkdownDocument(): void {
  markdownDocumentOpen.value = false;
  markdownDocumentPackId.value = null;
}

/** 打开某已安装扩展的包内操作手册（不走知识索引读文档）。 */
export function openPackUsageHandbook(packId: string): void {
  markdownDocumentPackId.value = packId;
  markdownDocumentOpen.value = true;
}