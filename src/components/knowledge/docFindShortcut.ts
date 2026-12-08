// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识弹窗内查找条的键盘语义（纯函数，可无头执行）。
 *
 * Windows: Ctrl+F 打开，Enter / F3 步进，Shift 反向。
 * macOS:   ⌘G 打开/步进，⇧⌘G 反向（F3 被 Mission Control 占用）；
 *          保留 Ctrl+F 打开以兼容旧习惯，Enter / Shift+Enter 仍可步进。
 */
export type DocFindAction = "open" | "next" | "previous";

type FindKeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

export function docFindAction(
  event: FindKeyEvent,
  primaryModifier: string,
  findOpen: boolean,
): DocFindAction | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  const back = event.shiftKey ? "previous" : "next";

  if (primaryModifier === "cmd") {
    if (event.metaKey && key === "g") {
      return findOpen ? back : "open";
    }
    if (!findOpen && event.ctrlKey && !event.metaKey && key === "f") {
      return "open";
    }
    if (findOpen && !event.metaKey && !event.ctrlKey && key === "enter") {
      return back;
    }
    return null;
  }

  if (event.metaKey) return null;
  if (!findOpen && event.ctrlKey && key === "f") return "open";
  if (findOpen && !event.ctrlKey && (key === "enter" || key === "f3")) {
    return back;
  }
  return null;
}
