// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * G：内容缩略图「无图」负缓存的**判定规则**（纯函数，无状态）。
 *
 * 负缓存只该缓存「确定结论」。后端在缩略图与兜底图标都失败时会回一个空 `dataUrl`，
 * 但那既可能是「这个文件真的没有缩略图」（快失败），也可能是「这次取不到」（COM 超时 /
 * 文件被占用 / 网络盘慢）。只有前者可以拉黑，否则一次抖动会让一批可见图黑满整个 TTL。
 * 归因由后端 `classify_thumb_miss` 给出、随结果带 `thumbMiss` 字段回传。
 *
 * 整批 IPC 异常 / 返回里缺该路径属**瞬时**失败：结果对象根本不存在，必须照常重试。
 *
 * 为什么单独成模块：判定原先内联在 `shellIcons.ts` 的批量 flush 里，只能靠测试注入
 * 口（`shellIconMarkThumblessForTests`）间接验证，真实触发路径完全没被钉住。
 * 契约脚本：`scripts/shell-icons-state-checks.ts`。
 */

export type ThumbReply = {
  /** 后端结果里的图片；空/缺失表示「这条路径没拿到图」。 */
  dataUrl?: string | null;
  /**
   * 空结果的归因：`"none"` 明确无内容缩略图；`"unavailable"` 这次取不到（瞬时）。
   * 缺失表示后端未归因（旧版本 / 快通道），一律不拉黑。
   */
  thumbMiss?: "none" | "unavailable" | null;
};

/**
 * 该结果是否应写入「无缩略图」负缓存。
 *
 * - 快通道（`preferThumbnail=false`）走壳图标，与内容缩略图无关，永不拉黑；
 * - 结果缺失（`undefined`）= 整批异常 / 后端没返回这一项 → 瞬时失败，不拉黑；
 * - 有 dataUrl → 正缓存路径，不拉黑；
 * - 空结果只有在后端明确归因 `thumbMiss === "none"` 时才拉黑。
 */
export function shouldCacheThumbMiss(args: {
  preferThumbnail: boolean;
  result: ThumbReply | undefined;
}): boolean {
  if (!args.preferThumbnail) return false;
  if (!args.result) return false;
  if (args.result.dataUrl) return false;
  return args.result.thumbMiss === "none";
}
