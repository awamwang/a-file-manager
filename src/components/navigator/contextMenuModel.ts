// SPDX-License-Identifier: GPL-3.0-or-later
/** Pure Navigator context-menu item model (labels supplied by caller / i18n). */

import type { FluentGlyphId } from "../icons/glyphs.ts";
import type { NavigatorEntry } from "../../state/navigatorBrowse.ts";
import type { PlatformCapabilities } from "../../config/platform.ts";

export type ContextMenuActionId =
  | "open"
  | "openInNewTab"
  | "openInSecondPane"
  | "openWithNative"
  | "openWithSystemDefault"
  | "openWithIde"
  | "openInTerminal"
  | "toggleFavorite"
  | "addToWorkGroup"
  | "addAsSkill"
  | "systemMenu"
  | "reveal"
  | "copy"
  | "cut"
  | "paste"
  | "rename"
  | "newFolder"
  | "newFile"
  | "copyPath"
  | "compressZip"
  | "extractZip"
  | "properties"
  | "releaseLocks"
  | "delete";

export type ContextMenuItemDef = {
  id: ContextMenuActionId | string;
  /** i18n key under `contextMenu.*`. */
  labelKey: string;
  enabled: boolean;
  danger?: boolean;
  stub?: boolean;
  separatorBefore?: boolean;
  icon?: FluentGlyphId;
  /** Nested submenu (Sigma-style). */
  children?: ContextMenuItemDef[];
  /**
   * FIL-53 / AIA-229: 悬停/聚焦时在旁弹出原生 Win32 TrackPopupMenu
   *（不把系统项转成 AFM 自研样式；无 systemMenuShow 跳转 — AIA-224）。
   */
  shellCascade?: boolean;
  /** Payload for IDE open. */
  ideId?: string;
  /** Payload for terminal open. */
  terminalId?: string;
  elevated?: boolean;
  /** Pre-resolved label (e.g. ShellNew template name); skips i18n. */
  rawLabel?: string;
  /** Radio state for Sort/Group submenu rows (v17, ADR 0030). */
  checked?: boolean;
};

export type ContextMenuBuildOptions = {
  isFavorite?: boolean;
  canPaste?: boolean;
  /** Empty-area menu (no entry): paste + new folder only. */
  emptyArea?: boolean;
  /** Recycle Bin listing: restore instead of normal file verbs. */
  recycleMode?: boolean;
  ideApps?: Array<{
    id: string;
    name: string;
    available: boolean;
    enabled?: boolean;
    foldersOnly?: boolean;
    fileExtensions?: string[];
  }>;
  terminals?: Array<{
    id: string;
    name: string;
    available: boolean;
    supportsElevation?: boolean;
  }>;
  /**
   * Host capabilities from `platform_capabilities`. Omitted/unknown keeps the
   * Windows-first menu intact; an answered IPC hides verbs the host cannot do.
   */
  caps?: PlatformCapabilities;
  /** ShellNew-backed new-file templates. */
  newFileTemplates?: Array<{ extension: string; label: string; defaultName: string }>;
  /**
   * Work Groups for “Add to Work Group” (folder selection only).
   * `name` should already be the display label (default WG localized by caller).
   * Default WG is included: members are allowed; Project bind remains forbidden elsewhere.
   */
  workGroups?: Array<{ id: string; name: string }>;
  /** Sort state for empty-area Sort submenu (v17, ADR 0030). */
  sortState?: { column: string; direction: string };
  /** Group state for empty-area Group submenu (v17, ADR 0030). */
  groupState?: { field: string; direction: string };
  /** ADR 0046 Quick Tools availability for the current selection. */
  quickTools?: { canFlatten: boolean; canMerge: boolean };
};

/** Day-1 visibility rules for a single selected Navigator entry. */
export function buildContextMenuItems(
  entry: NavigatorEntry | null,
  options: ContextMenuBuildOptions = {},
): ContextMenuItemDef[] {
  if (options.recycleMode) {
    if (!entry) return [];
    // macOS has no recycle-bin list/restore API (caps.trashListRestore=false).
    // Sidebar tab already degrades to opening ~/.Trash; hide the restore verb
    // rather than offering an action that always returns Err. Unknown caps
    // keeps the Windows-first menu intact.
    const items: ContextMenuItemDef[] = [];
    if (options.caps?.trashListRestore !== false) {
      items.push({
        id: "restore",
        labelKey: "recycleBin.restore",
        enabled: true,
        icon: "folderOpen",
      });
    }
    items.push({
      id: "properties",
      labelKey: "contextMenu.properties",
      enabled: true,
      icon: "view",
    });
    return items;
  }
  if (options.emptyArea || !entry) {
    if (!options.emptyArea) return [];
    // Paste lives in the top toolbar; empty-area list is Sort/Group + New.
    return [
      ...buildSortGroupMenuItems(options),
      {
        id: "newFolder",
        labelKey: "contextMenu.newFolder",
        enabled: true,
        icon: "folder",
        separatorBefore: true,
      },
      buildNewFileMenuItem(options.newFileTemplates),
    ];
  }
  const isDir = entry.kind === "dir";
  const isFavorite = Boolean(options.isFavorite);
  const ideChildren: ContextMenuItemDef[] = (options.ideApps ?? [])
    .filter((app) => app.available && app.enabled !== false)
    // Folder-only tools (QwenWork, plain-CLI editors, …) never open a lone file.
    .filter((app) => !app.foldersOnly || isDir)
    // Extension-scoped tools (7-Zip / browsers / VLC / Notepad++, …) only
    // match files with a listed extension; unscoped tools match everything.
    .filter((app) => openToolMatchesSelection(app.fileExtensions, entry))
    .map((app) => ({
      id: `openWithIde:${app.id}`,
      labelKey: "contextMenu.openWithIde",
      enabled: true,
      ideId: app.id,
      icon: "puzzle" as FluentGlyphId,
    }));

  const terminalChildren: ContextMenuItemDef[] = [];
  for (const term of (options.terminals ?? []).filter((t) => t.available)) {
    terminalChildren.push({
      id: `terminal:${term.id}`,
      labelKey: "contextMenu.openInTerminalApp",
      enabled: true,
      terminalId: term.id,
      elevated: false,
      icon: "commands",
    });
    if (term.supportsElevation !== false) {
      terminalChildren.push({
        id: `terminal:${term.id}:admin`,
        labelKey: "contextMenu.openInTerminalAdmin",
        enabled: true,
        terminalId: term.id,
        elevated: true,
        icon: "shield",
      });
    }
  }
  if (terminalChildren.length === 0) {
    terminalChildren.push({
      id: "openInTerminal",
      labelKey: "contextMenu.openInTerminalDefault",
      enabled: true,
      icon: "commands",
    });
  }

  const openWithChildren: ContextMenuItemDef[] = [];
  // Folders: new-tab lives under Open with (no top-level "Open current tab").
  if (isDir) {
    openWithChildren.push({
      id: "openInNewTab",
      labelKey: "contextMenu.openInNewTab",
      enabled: true,
      icon: "add",
    });
  }
  if (!isDir) {
    openWithChildren.push({
      id: "openWithSystemDefault",
      labelKey: "contextMenu.openWithSystemDefault",
      enabled: true,
      icon: "folderOpen",
    });
    if (options.caps?.nativeOpenWithDialog !== false) {
      openWithChildren.push({
        id: "openWithNative",
        labelKey: "contextMenu.openWithChoose",
        enabled: true,
        icon: "view",
      });
    }
  }
  if (ideChildren.length) {
    openWithChildren.push(
      ...ideChildren.map((child, index) => ({
        ...child,
        separatorBefore: index === 0 && openWithChildren.length > 0,
      })),
    );
  }
  // FIL-53 follow-up: the native "Open in Explorer" verb is Windows-only.
  // The file branch above already gates on nativeOpenWithDialog; apply the
  // same gate to the folder branch so macOS doesn't offer a verb whose
  // backend returns "only supported on Windows".
  if (isDir && options.caps?.nativeOpenWithDialog !== false) {
    openWithChildren.push({
      id: "openWithNative",
      labelKey: "contextMenu.openWithExplorer",
      enabled: true,
      separatorBefore: openWithChildren.length > 0,
      icon: "folder",
    });
  }

  // FIL-74: 目录专属「在第二窗口打开」。双栏未开则开启并导航副栏；
  // 已开则只替换副栏路径。文件、空白区、回收站菜单都不出现。
  const secondPaneItems: ContextMenuItemDef[] = isDir
    ? [
        {
          id: "openInSecondPane",
          labelKey: "contextMenu.openInSecondPane",
          enabled: true,
          icon: "dualPane",
        },
      ]
    : [];

  return [
    {
      id: "openWith",
      labelKey: "contextMenu.openWith",
      enabled: openWithChildren.length > 0,
      icon: "view",
      children: openWithChildren,
    },
    ...secondPaneItems,
    {
      id: "openInTerminal",
      labelKey: "contextMenu.openInTerminal",
      enabled: true,
      icon: "commands",
      children: terminalChildren,
    },
    {
      id: "toggleFavorite",
      labelKey: isFavorite
        ? "contextMenu.removeFavorite"
        : "contextMenu.addFavorite",
      enabled: true,
      icon: "star",
    },
    ...buildAddToWorkGroupItems(isDir, options.workGroups),
    ...buildAddAsSkillItems(isDir),
    // AIA-224 / FIL-53: no systemMenuShow jump; hover opens the native menu.
    // macOS has no Win32 shell cascade; hide it once capabilities are known.
    ...(options.caps?.nativeContextMenu === false
      ? []
      : [
          {
            id: "systemMenu",
            labelKey: "contextMenu.systemMenu",
            enabled: true,
            icon: "viewAll" as FluentGlyphId,
            shellCascade: true,
          },
        ]),
    // Clipboard / rename / copy-path live in the Windows-style top toolbar.
    { id: "newFolder", labelKey: "contextMenu.newFolder", enabled: true, separatorBefore: true, icon: "folder" },
    buildNewFileMenuItem(options.newFileTemplates),
    {
      id: "compressZip",
      labelKey: "contextMenu.compressZip",
      enabled: true,
      separatorBefore: true,
      icon: "document",
    },
    {
      id: "extractZip",
      labelKey: "contextMenu.extractZip",
      enabled: isZipEntry(entry),
      icon: "folderOpen",
    },
    {
      // TR-203（已拍板 2026-11-22）：复制符号链接/junction 时默认跟随链接复制
      // 内容；高级场景经此入口改为「复制为链接」（应用内 link 剪贴板 → 粘贴
      // 时创建 .lnk 快捷方式，transferEntries mode:"link"）。
      id: "copyAsLink",
      labelKey: "contextMenu.copyAsLink",
      enabled: true,
      icon: "link",
    },
    buildQuickToolsMenuItem(options.quickTools),
    {
      id: "properties",
      labelKey: "contextMenu.properties",
      enabled: true,
      icon: "settings",
    },
    // Windows Restart Manager 占用检测/解除只存在于 Windows 适配器；
    // caps.os 未返回（""）时保持 Windows-first 菜单不变。
    ...(!options.caps?.os || options.caps.os === "windows"
      ? [
          {
            id: "releaseLocks",
            labelKey: "contextMenu.releaseLocks",
            enabled: true,
            icon: "lock" as FluentGlyphId,
          },
        ]
      : []),
    {
      id: "delete",
      labelKey: "contextMenu.delete",
      enabled: true,
      danger: true,
      separatorBefore: true,
      icon: "close",
    },
  ];
}

const SORT_GROUP_FIELD_LABEL_KEYS: Record<string, string> = {
  none: "chrome.groupNone",
  name: "chrome.sortName",
  modified: "chrome.sortModified",
  type: "chrome.sortType",
  size: "chrome.sortSize",
};

/** Win11 empty-area「排序依据/分组依据」子菜单（v17, ADR 0030）。 */
export function buildSortGroupMenuItems(
  options: ContextMenuBuildOptions,
): ContextMenuItemDef[] {
  const sortColumn = options.sortState?.column ?? "name";
  const sortDirection = options.sortState?.direction ?? "asc";
  const groupField = options.groupState?.field ?? "none";
  const groupDirection = options.groupState?.direction ?? "asc";
  const sortChildren: ContextMenuItemDef[] = ["name", "modified", "type", "size"].map(
    (column) => ({
      id: `sortColumn:${column}`,
      labelKey: SORT_GROUP_FIELD_LABEL_KEYS[column],
      enabled: true,
      checked: sortColumn === column,
    }),
  );
  sortChildren.push(
    {
      id: "sortDirection:asc",
      labelKey: "chrome.sortAscending",
      enabled: true,
      checked: sortDirection === "asc",
      separatorBefore: true,
      icon: "arrowUp",
    },
    {
      id: "sortDirection:desc",
      labelKey: "chrome.sortDescending",
      enabled: true,
      checked: sortDirection === "desc",
      icon: "arrowDown",
    },
  );
  const groupChildren: ContextMenuItemDef[] = [
    "none",
    "name",
    "modified",
    "type",
    "size",
  ].map((field) => ({
    id: `groupBy:${field}`,
    labelKey: SORT_GROUP_FIELD_LABEL_KEYS[field],
    enabled: true,
    checked: groupField === field,
  }));
  groupChildren.push(
    {
      id: "groupDirection:asc",
      labelKey: "chrome.sortAscending",
      enabled: true,
      checked: groupDirection === "asc",
      separatorBefore: true,
      icon: "arrowUp",
    },
    {
      id: "groupDirection:desc",
      labelKey: "chrome.sortDescending",
      enabled: true,
      checked: groupDirection === "desc",
      icon: "arrowDown",
    },
  );
  return [
    {
      id: "sortBy",
      labelKey: "chrome.sortBy",
      enabled: true,
      icon: "sort",
      children: sortChildren,
    },
    {
      id: "groupBy",
      labelKey: "chrome.groupBy",
      enabled: true,
      icon: "group",
      children: groupChildren,
    },
  ];
}

/** Win11-style icon strip: Cut / Copy / Paste / Rename / Copy path. */export function buildContextToolbarItems(
  options: ContextMenuBuildOptions = {},
): ContextMenuItemDef[] {
  const entryMode = !options.emptyArea;
  return [
    {
      id: "cut",
      labelKey: "contextMenu.cut",
      enabled: entryMode,
      icon: "cut",
    },
    {
      id: "copy",
      labelKey: "contextMenu.copy",
      enabled: entryMode,
      icon: "copy",
    },
    {
      id: "paste",
      labelKey: "contextMenu.paste",
      enabled: Boolean(options.canPaste),
      icon: "paste",
    },
    {
      id: "rename",
      labelKey: "contextMenu.rename",
      enabled: entryMode,
      icon: "rename",
    },
    {
      id: "copyPath",
      labelKey: "contextMenu.copyPath",
      enabled: entryMode,
      icon: "copyPath",
    },
  ];
}

/** ADR 0046: Quick Tools submenu (穿透 / 拆解文件夹… / 合并文件到文件夹…).
 *  Available only in the entry menu; 拆解 / 合并 are enabled dynamically from
 *  the current selection. */
function buildQuickToolsMenuItem(
  availability: ContextMenuBuildOptions["quickTools"],
): ContextMenuItemDef {
  return {
    id: "quickTools",
    labelKey: "quickTools.title",
    enabled: true,
    icon: "drill",
    children: [
      {
        id: "quickToolsDrill",
        labelKey: "quickTools.drill.menu",
        enabled: true,
        icon: "drill",
      },
      {
        id: "quickToolsFlatten",
        labelKey: "quickTools.flatten.menu",
        enabled: Boolean(availability?.canFlatten),
        icon: "folderOpen",
      },
      {
        id: "quickToolsMerge",
        labelKey: "quickTools.merge.menu",
        enabled: Boolean(availability?.canMerge),
        icon: "folder",
      },
    ],
  };
}

/** Folder-only submenu: each Work Group by display name (AIA-248). */
function buildAddToWorkGroupItems(
  isDir: boolean,
  workGroups: ContextMenuBuildOptions["workGroups"],
): ContextMenuItemDef[] {
  if (!isDir) return [];
  const children: ContextMenuItemDef[] = (workGroups ?? []).map((group) => ({
    id: `addToWorkGroup:${group.id}`,
    labelKey: "contextMenu.addToWorkGroup",
    enabled: true,
    rawLabel: group.name,
    icon: "folder",
  }));
  return [
    {
      id: "addToWorkGroup",
      labelKey: "contextMenu.addToWorkGroup",
      enabled: children.length > 0,
      icon: "folder",
      children: children.length
        ? children
        : [
            {
              id: "addToWorkGroup:empty",
              labelKey: "contextMenu.addToWorkGroupEmpty",
              enabled: false,
              icon: "folder",
            },
          ],
    },
  ];
}

/** Folder-only: import into AFM public Skill library (AI 板块全局 skill). */
function buildAddAsSkillItems(isDir: boolean): ContextMenuItemDef[] {
  if (!isDir) return [];
  return [
    {
      id: "addAsSkill",
      labelKey: "contextMenu.addAsSkill",
      enabled: true,
      icon: "puzzle",
    },
  ];
}

function buildNewFileMenuItem(
  templates: ContextMenuBuildOptions["newFileTemplates"],
): ContextMenuItemDef {
  const children: ContextMenuItemDef[] = (templates ?? []).map((tpl) => ({
    id: `newFileTemplate:${tpl.extension}`,
    labelKey: "contextMenu.newFile",
    enabled: true,
    rawLabel: tpl.label,
    icon: "document",
  }));
  if (!children.length) {
    return {
      id: "newFile",
      labelKey: "contextMenu.newFile",
      enabled: true,
      icon: "document",
    };
  }
  return {
    id: "newFile",
    labelKey: "contextMenu.newFile",
    enabled: true,
    icon: "document",
    children: [
      ...children,
      {
        id: "newFileCustom",
        labelKey: "contextMenu.newFileCustom",
        enabled: true,
        separatorBefore: true,
        icon: "document",
      },
    ],
  };
}

function isZipEntry(entry: NavigatorEntry): boolean {
  if (entry.kind !== "file") return false;
  const name = entry.name.toLowerCase();
  return name.endsWith(".zip");
}

/**
 * Extension-scope filter for Open tools: an empty/missing list applies to
 * every selection (files and folders); a non-empty list only matches files
 * whose extension is listed (`"*"` = any file); directories never match a
 * non-empty list. Case-insensitive, no leading dot, presentation-level only.
 */
export function openToolMatchesSelection(
  fileExtensions: string[] | undefined,
  entry: Pick<NavigatorEntry, "kind" | "name"> | null,
): boolean {
  const list = (fileExtensions ?? []).map((ext) => ext.toLowerCase());
  if (list.length === 0) return true;
  if (!entry || entry.kind !== "file") return false;
  if (list.includes("*")) return true;
  const name = entry.name.toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1) : "";
  return ext !== "" && list.includes(ext);
}

/** True when Open in new tab should run (directory selection only). */
export function canOpenInNewTab(entry: NavigatorEntry | null): boolean {
  return entry?.kind === "dir";
}

/** FIL-74: 「在第二窗口打开」也只对目录可用。 */
export function canOpenInSecondPane(entry: NavigatorEntry | null): boolean {
  return entry?.kind === "dir";
}
