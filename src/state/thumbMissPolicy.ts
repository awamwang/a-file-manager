// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * G：内容缩略图「无图」负缓存的**判定规则**（纯函数，无状态）。
 *
 * 负缓存只该缓存「确定结论」：后端就这条路径给了答复、而答复里没有缩略图。整批 IPC
 * 异常 / 返回里缺该路径属**瞬时**失败，下一次视口同步必须照常重试——否则一次 COM 抖动
 * 会让一批可见图黑上整个 TTL。
 *
 * 为什么单独成模块：判定原先内联在 `shellIcons.ts` 的批量 flush 里，只能靠测试注入
 * 口（`shellIconMarkThumblessForTests`）间接验证，真实触发路径完全没被钉住。
 * 契约脚本：`scripts/shell-icons-state-checks.ts`。
 */

export type ThumbReply = {
  /** 后端结果里的图片；空/缺失表示「这条路径没拿到图」。 */
  dataUrl?: string | null;
};

/**
 * 该结果是否应写入「无缩略图」负缓存。
 *
 * - 快通道（`preferThumbnail=false`）走壳图标，与内容缩略图无关，永不拉黑；
 * - 结果缺失（`undefined`）= 整批异常 / 后端没返回这一项 → 瞬时失败，不拉黑；
 * - 有 dataUrl → 正缓存路径，不拉黑；
 * - 只有「答复存在且确实为空」才拉黑。
 */
export function shouldCacheThumbMiss(args: {
  preferThumbnail: boolean;
  result: ThumbReply | undefined;
}): boolean {
  if (!args.preferThumbnail) return false;
  if (!args.result) return false;
  if (args.result.dataUrl) return false;
  return true;
}
