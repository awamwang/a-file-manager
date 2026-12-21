// SPDX-License-Identifier: GPL-3.0-or-later
import type { NavigatorEntry } from "../state/navigatorBrowse.ts";

export type FolderSearchResult = {
  path: string;
  query: string;
  entries: NavigatorEntry[];
  truncated: boolean;
};

export type FolderSearchState =
  | { status: "idle" | "loading" | "unsupported" }
  | { status: "failed"; reason: string }
  | { status: "ready"; result: FolderSearchResult };

const SEARCH_DEBOUNCE_MS = 250;

export function createFolderSearch(
  readQuery: () => string,
  search: (path: string, query: string) => Promise<FolderSearchResult>,
  publish: (state: FolderSearchState) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  return (path: string) => {
    // 调度时即使旧请求失效，覆盖防抖窗口、清空和切换目录的情况。
    const seq = ++generation;
    clearTimeout(timer);
    const query = readQuery().trim();
    if (!query || !path.trim()) return publish({ status: "idle" });
    // 只允许盘符、UNC 和 POSIX 绝对路径进入本地递归搜索。
    if (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path.trim())) {
      return publish({ status: "unsupported" });
    }

    const current = () => seq === generation && query === readQuery().trim();
    publish({ status: "loading" });
    timer = setTimeout(async () => {
      if (!current()) return;
      try {
        const result = await search(path, query);
        if (current()) publish({ status: "ready", result });
      } catch (err) {
        if (!current()) return;
        const reason = err instanceof Error ? err.message : String(err);
        publish({ status: "failed", reason });
      }
    }, SEARCH_DEBOUNCE_MS);
  };
}
