// SPDX-License-Identifier: GPL-3.0-or-later

import DOMPurify from "dompurify";

/**
 * 与知识文档弹窗一致的 Markdown HTML 消毒：禁危险标签/属性；
 * GFM 任务列表 checkbox 仅放行 disabled input。
 */
export function sanitizeMarkdownHtml(html: string): string {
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