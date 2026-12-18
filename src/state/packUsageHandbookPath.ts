// SPDX-License-Identifier: GPL-3.0-or-later

/** 安装包根相对的操作手册路径（ADR 0041）。 */
export const PACK_USAGE_HANDBOOK_REL = "docs/usage.md" as const;

/** 手册探测为真时展示入口（扩展自有页；Packs 列表另须已安装包）。 */
export function packUsageHandbookEntryVisible(
  handbookAvailable: boolean,
): boolean {
  return handbookAvailable;
}