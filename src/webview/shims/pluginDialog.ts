// SPDX-License-Identifier: GPL-3.0-or-later
/** 扩展页面目录/文件选取：经宿主原生对话框，无 Tauri plugin-dialog IPC。 */
import { afm } from "../sdk";

type OpenDialogOptions = {
  directory?: boolean;
  multiple?: boolean;
  title?: string;
};

export async function open(
  options?: OpenDialogOptions,
): Promise<string | string[] | null> {
  if (options?.multiple) {
    return null;
  }
  if (options?.directory) {
    const path = await afm.pickDirectory(options.title);
    return path;
  }
  const path = await afm.pickFile(options?.title);
  return path;
}
