// SPDX-License-Identifier: GPL-3.0-or-later
/** 扩展页面内打开操作手册：经宿主弹窗渲染，不在 iframe 里 toggle 宿主状态。 */
import { afm } from "../sdk";

export function openPackUsageHandbook(packId: string): void {
  afm.openPackUsageHandbook(packId);
}