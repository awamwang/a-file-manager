// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Enter 的「备用动作」修饰键判定（搜索面板：Enter 打开 / 修饰键+Enter 定位）。
 *
 * 宿主的主修饰键来自 platform capabilities：Windows 是 Ctrl，macOS 是 Cmd。
 * 这里保留 Ctrl+Enter 在 macOS 上的旧行为，避免既有用户习惯被切断；Windows
 * 上 Win/Super 键不得触发备用动作。
 */
export function isAlternateActivate(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">,
  primaryModifier: string,
): boolean {
  return primaryModifier === "cmd"
    ? event.metaKey || event.ctrlKey
    : event.ctrlKey;
}
