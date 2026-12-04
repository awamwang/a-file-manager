// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `state/navigatorSelection` 的 shim（仅扩展页面构建使用）。
 *
 * 选中项由宿主在 `afm:init` 时下发快照——页面打开后宿主侧的选择变化不追（扩展页面
 * 是独立上下文，实时跟随会让「用选中文件填表」在用户切走时被悄悄改掉）。
 */
import { ref } from "vue";

export const selectedPaths = ref<string[]>([]);
