// SPDX-License-Identifier: GPL-3.0-or-later
/** 扩展页面目录选取：经宿主原生对话框，无 Tauri plugin-dialog IPC。 */
import { afm } from "../sdk";

type OpenDialogOptions = {
  directory?: boolean;
  multiple?: boolean;
  title?: string;
};

export async function open(
  options?: OpenDialogOptions,
): Promise<string | string[] | null> {
  if (!options?.directory) {
    throw new Error(
      "扩展 Webview 仅支持 directory: true 的目录选取，请经宿主桥接",
    );
  }
  if (options.multiple) {
    return null;
  }
  const path = await afm.pickDirectory(options.title);
  return path;
}