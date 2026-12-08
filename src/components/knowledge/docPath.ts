// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识索引相对路径 → 宿主绝对路径。
 *
 * 搜索命中（root + hit.path）与弹窗（doc.root + doc.path）过去各自写
 * `${root}\\${rel}`，在 macOS 上得到 `/Users/me/notes\sub\note.md`：
 * shell icon 加载不到、弹窗「在 AFM 中显示」定位到不存在的路径。
 * 路径语义统一走 state/fsPath.ts，这里是唯一的知识域入口。
 */
import { isPosixAbsolute, joinFsPath } from "../../state/fsPath.ts";

/**
 * @param root 知识根绝对路径（服务端 /search 与 /doc 返回）；可为空
 * @param relPath 相对知识根的路径（索引里通常是正斜杠）
 * @returns 宿主原生绝对路径；无 root 时返回归一化后的相对路径
 */
export function knowledgeDocAbsPath(
  root: string | null | undefined,
  relPath: string,
): string {
  const posixRel = relPath.replace(/\\/g, "/");
  if (!root) return posixRel;
  const nativeRel = isPosixAbsolute(root) ? posixRel : posixRel.replace(/\//g, "\\");
  return joinFsPath(root, nativeRel);
}
