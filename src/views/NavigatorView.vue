<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  bootstrapNavigatorOpenState,
  bumpFolderTreeRevision,
  closeNavigatorTab,
  currentPath,
  listing,
  listError,
  listLoading,
  liveOpenState,
  navigateTo,
  openEntry,
  refreshActiveListing,
  refreshChangedListing,
  removePathsFromListings,
  switchNavigatorTab,
  type NavigatorEntry,
} from "../state/navigatorBrowse";
import {
  afterFileMutation,
  afterTransfer,
  afterUndoMutation,
} from "../state/fileMutation";
import { revealItemsInNavigator, scrollSelectionIntoView } from "../state/revealInNavigator";
import {
  dirEntryFromPath,
  folderContextMenuRequest,
} from "../state/folderContextMenu";
import {
  propertiesRequest,
  type PropertiesSection,
} from "../state/propertiesRequest";
import { isGuidePath } from "../state/guide";
import { isRecyclePath } from "../state/recycle";
import { isProviderPath } from "../state/provider";
import { restoreRecyclePaths } from "../state/recycle";
import NavigatorGuide from "../components/navigator/NavigatorGuide.vue";
import ProviderErrorBanner from "../components/common/ProviderErrorBanner.vue";
import HelpLink from "../help/components/HelpLink.vue";
import HintBubble from "../help/components/HintBubble.vue";
import { hydrateSettings } from "../state/settingsHydrate";
import { onListDensityChange } from "../state/uiChrome";
import {
  cancelShellIconRequests,
  clearShellIconQueue,
  hasShellIconCached,
  isShellIconKnownThumbless,
  requestShellIcons,
  setShellIconPinnedPaths,
  shellIconCacheStatsForTests,
  shellIconQueueSizeForTests,
  suspendQueuedContentThumbnails,
} from "../state/shellIcons";
import { perfEnabled, perfMark } from "../state/perfProbe";
import {
  CONTENT_THUMB_FLING_PX_PER_MS,
  CONTENT_THUMB_SETTLE_MS,
  entryWantsContentThumbnail,
} from "../state/shellIconThumbPolicy";
import { loadFavorites, loadFavoritesOsHookStatus } from "../state/favorites";
import { scheduleAfterPaint, scheduleIdle } from "../state/scheduleIdle";
import { startupMark } from "../state/startupTiming";
import {
  clearClipboard,
  createFile,
  createFolder,
  isClipboardCutPath,
  pasteClipboard,
  pathsWithoutRecycle,
  nameExists,
  refreshClipboardFromSystem,
  renameBatch,
  renameEntry,
  setClipboard,
} from "../state/fileClipboard";
import { localizeFileOpError } from "../state/fileOpsError";
import { deleteWithRetry } from "../state/unlock";
import { resetNameConflictBatch, resolveNameConflictChoice } from "../state/nameConflict";
import {
  recordCreateUndo,
  recordDeleteUndo,
  recordRenameUndo,
  undoLast,
} from "../state/fileUndo";
import { planMultiRename } from "../state/multiRename";
import { loadNewFileTemplates } from "../state/newFileTemplates";
import { confirmDeleteIfNeeded, confirmPermanentDelete } from "../state/confirmBeforeDelete";
import { openPromptDialog } from "../state/promptDialog";
import {
  resolveNewFileDefaultName,
  resolveNewFolderDefaultName,
} from "../state/newItemNames";
import {
  clearSelection,
  escSemantics,
  isSelected,
  nextSelectionAfterRemoval,
  selectOnly,
  selectRange,
  selectionAnchor,
  selectedEntries,
  selectedPaths,
  setSelection,
  toggleInSelection,
} from "../state/navigatorSelection";
import { resolvePasteTarget } from "../state/pasteTarget";
import {
  arrowDirectionFromKey,
  enterActivatePath,
  moveSelectionByArrow,
  primarySelectionIndex,
  selectionRangePaths,
  type ArrowSelectionState,
} from "../state/navigatorKeyboardNav";
import {
  feedChar,
  findTypeAheadMatch,
  initialTypeAheadState,
  resetTypeAhead,
} from "../state/navigatorTypeAhead";
import {
  hitTestMarqueeEntries,
  marqueeHitMode,
  resolveMarqueeHitRect,
  type MarqueeHitEntry,
} from "../state/marqueeHitTest";
import {
  DETAILS_HEADER_HEIGHT_PX,
  estimatePlaceholderCount,
  ICON_CAPTION_EXTRA_PX,
  iconSlotCssSize,
  type PlaceholderViewMode,
} from "../state/listPlaceholders";
import {
  computeListVirtualWindow,
  computeVariableListVirtualWindow,
  estimateListColumns,
  resolveListRowHeightPx,
  scrollTopForIndex,
  scrollTopForVirtIndex,
  THUMB_REQUEST_CANCEL_OVERSCAN_ROWS,
  THUMB_REQUEST_OVERSCAN_ROWS,
  type ListVirtualWindow,
} from "../state/listVirtualWindow";
import {
  pathsLeavingWindow,
  planThumbRequestSync,
  strictThumbWindow,
  thumbScreenSettled,
} from "../state/thumbRequestPlan";
import {
  buildGroupedGridLayout,
  buildGridRows,
  computeGridListVirtualWindow,
  computeGridThumbRequestWindow,
  flattenEntryItems,
  flattenGroupedItems,
  LIST_GROUP_HEADER_HEIGHT_PX,
  nextGroupedGridPath,
  virtItemHeightPx,
  type GroupedGridLayout,
  type ListVirtGridRow,
  type ListVirtItem,
} from "../state/listVirtItems";
import { sortedEntries, sortColumn, sortDirection, toggleSort } from "../state/navigatorSort";
import {
  collapsedGroupKeys,
  isContentView,
  isDetailsView,
  isIconView,
  isListView,
  isTilesView,
  loadNavigatorViewMode,
  navigatorGroupBy,
  navigatorGroupDirection,
  navigatorViewMode,
  nudgeIconViewMode,
  setNavigatorViewMode,
  toggleGroupCollapsed,
  effectiveIconSize,
} from "../state/navigatorViewMode";
import {
  groupEntriesBy,
  type GroupDirection,
  type NavigatorGroup,
  type NavigatorGroupField,
} from "../state/navigatorGrouping";
import { entryTypeLabel } from "../state/entryType";
import { specialEntryIcon } from "../state/entryIcon";
import { isCloudFileEntry } from "../state/providerFileIcon";
import { isLinkEntry, linkTargetForEntry } from "../state/linkTarget";
import {
  DEFAULT_DETAILS_COLUMN_WIDTHS,
  detailsGridTemplate,
  detailsColumnVisible,
  detailsColumnGridIndex,
  visibleDetailsColumns,
  detailsColumnWidthOverrides,
  resizeColumnWidth,
  type DetailsColumnId,
  type DetailsColumnWidths,
} from "../state/navigatorColumns";
import { isEditableTarget } from "../shortcuts/chord.ts";
import { selectionInPane } from "../state/dualPane/session";
import {
  activePane,
  activePath,
  dualPaneEnabled,
  navigateSecondary,
  secondaryError,
  secondaryListing,
  secondaryLoading,
  secondaryPath,
  setActivePane,
  type PaneId,
} from "../state/dualPane";
import {
  navigatorFilterQuery,
  primarySearch,
  primarySearchLoading,
  primarySearchState,
  scheduleFolderSearch,
  secondarySearch,
  clearNavigatorFilter,
} from "../state/navigatorFilter";
import {
  drillTargetPath,
  entryRelativePath,
  loadMoreDrill,
  primaryDrill,
  refreshDrill,
  secondaryDrill,
} from "../state/navigatorDrill";
import {
  clearTypeFilter,
  filterEntriesByType,
  setTypeFilterFacetEntries,
  typeFilterActive,
  typeFilterCategories,
  typeFilterExtensions,
} from "../state/navigatorTypeFilter";
import { toastError, toastInfo, toastSuccess, toastSuccessAction } from "../state/toast";
import {
  isTipCapabilityLearned,
  recordColResizeDone,
  recordMarqueeDone,
  recordMultiSelectCombo,
  recordNativeDropDone,
  recordPasteSuccess,
} from "../help/tips/index.ts";
import {
  planTabScroll,
  saveTabScroll,
} from "../state/navigatorTabScroll";
import { normalizePathKey, pathsEqual } from "../state/pathKey";
import {
  invalidateListingCache,
  listingWatchNeedsSubtree,
  markListingDirty,
  visibleWatchPaths,
} from "../state/navigatorListingCache";
import { showHiddenItems } from "../state/showHidden";
import {
  acceptFolderDragOver,
  armOutboundPathsForPress,
  clearOutboundPathsForPress,
  commitFolderDrop,
  hideDropHint,
  noticeKeyForDropMode,
  previewSourcePaths,
  resolveFolderDrop,
  showDropHint,
  startNativeFileDragOut,
} from "../state/dnd";
import { isMacPlatform } from "../config/platform.ts";
import {
  dismissPreviewBridge,
  invokePreviewBridge,
  previewBridgeForcePane,
  previewBridgeSessionActive,
  switchPreviewBridge,
} from "../state/previewBridge";
import { isVirtualEntryPath } from "../state/virtualEntryInfo.ts";
import {
  registerShortcutHandler,
  unregisterShortcutHandler,
} from "../shortcuts/index.ts";
import NavigatorContextMenu from "../components/navigator/NavigatorContextMenu.vue";
import PreviewPane from "../components/navigator/PreviewPane.vue";
import DetailsPane from "../components/navigator/DetailsPane.vue";
import PropertiesPanel from "../components/navigator/PropertiesPanel.vue";
import ShellIconImg from "../components/navigator/ShellIconImg.vue";
import CloudFileIcon from "../components/navigator/CloudFileIcon.vue";
import FluentIcon from "../components/icons/FluentIcon.vue";

/** KeepAlive include name in App.vue (AIA-276). */
defineOptions({ name: "NavigatorView" });

const { t } = useI18n();

const menuOpen = ref(false);
const menuEntry = ref<NavigatorEntry | null>(null);
const menuEmpty = ref(false);
/** 空白区菜单的新建/粘贴目标目录；行内/面包屑菜单为 null（沿用当前标签页）。 */
const menuBaseDir = ref<string | null>(null);
const menuX = ref(0);
const menuY = ref(0);
const propertiesOpen = ref(false);
const propertiesPath = ref<string | null>(null);
/** Section the panel should reveal on open ("view" = the per-folder view config). */
const propertiesSection = ref<PropertiesSection>("general");
/** Bumped per external request so the panel re-reveals even for the same path. */
const propertiesRevealSeq = ref(0);
const previewPaneSetting = ref(false);
/** Session override for Alt+P. Null follows experimental.previewPane. */
const previewPaneSession = ref<boolean | null>(null);
/** AIA-235: Alt+Shift+P details pane (separate from Alt+Enter properties). */
const detailsPaneOpen = ref(false);

/**
 * 引导页与目录列表互斥展示，但各自首次出现后用 v-show 保活，
 * 避免从 afm://guide 切回目录时整表 DOM 卸载/重挂造成关标签卡顿。
 */
const guideSurfaceMounted = ref(false);
const listSurfaceMounted = ref(false);
const showingGuide = computed(() => isGuidePath(currentPath.value));
watch(
  currentPath,
  (path) => {
    if (isGuidePath(path)) guideSurfaceMounted.value = true;
    else if (path.trim()) listSurfaceMounted.value = true;
  },
  { immediate: true },
);

const previewPaneEnabled = computed(() => {
  const base = previewPaneSession.value ?? previewPaneSetting.value;
  return base || previewBridgeForcePane.value;
});

const previewPath = computed(() => {
  const paths = selectedPaths.value;
  if (paths.length === 1) return paths[0] ?? null;
  return null;
});

async function refreshPreviewSetting() {
  try {
    const doc = await hydrateSettings();
    previewPaneSetting.value = doc.values["experimental.previewPane"] === true;
  } catch {
    previewPaneSetting.value = false;
  }
}

/**
 * AIA-174: while a preview session is open, push selection changes so the
 * preview window keeps following the latest selected file. The session stays
 * connected across navigation, tab switches and Work Group switches (and
 * across an empty selection while the next context settles) — it ends only
 * when the user closes the preview itself: QuickLook/Peek window closed by
 * hand (backend reports sessionActive false), Space toggle, or the pane ×.
 */
let followTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * End the preview session and drop the sticky flag. Also tears down the
 * backend Peek/QL session when the user explicitly closed the preview (pane ×).
 */
function endPreviewSession(): void {
  if (followTimer) {
    clearTimeout(followTimer);
    followTimer = null;
  }
  if (previewBridgeSessionActive.value) {
    void dismissPreviewBridge();
  }
}

async function shortcutPreviewBridge() {
  if (isGuidePath(activePath.value)) return;
  const paths = selectionPaths();
  if (!paths.length) return;
  // SFTP / rclone remotes and other virtual items have no local file for
  // QuickLook / Peek. Toggle the built-in pane so its info card is shown
  // instead of a "No existing local path in selection" toast.
  if (paths.every((path) => isVirtualEntryPath(path))) {
    previewBridgeForcePane.value = !previewBridgeForcePane.value;
    return;
  }
  // Local selection: hand preview back to QuickLook / Peek / built-in bridge.
  previewBridgeForcePane.value = false;
  try {
    const result = await invokePreviewBridge(paths);
    if (result.backend === "off") {
      return;
    }
    if (!result.success && result.backend === "none") {
      toastInfo(result.error ?? t("previewBridge.noPath"));
      return;
    }
    if (result.fallbackBuiltin && result.error) {
      toastInfo(t("previewBridge.fallbackBuiltin"));
    }
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

watch(
  selectedPaths,
  (paths) => {
    if (!previewBridgeSessionActive.value) return;
    if (isGuidePath(activePath.value)) return;
    if (!paths.length) {
      // Tab / Work Group switches and navigation clear the selection before
      // the next click: keep the session and the last preview until a file is
      // selected again. Only closing the preview window ends the session.
      return;
    }
    if (followTimer) clearTimeout(followTimer);
    // Debounce Peek kill/respawn under arrow-key scrubbing; QL Switch is cheap.
    followTimer = setTimeout(() => {
      followTimer = null;
      const snapshot = [...paths];
      void (async () => {
        try {
          // Backend ends the session (sessionActive false) when the user
          // closed the preview window by hand or the bridge is gone.
          await switchPreviewBridge(snapshot);
        } catch {
          // Selection follow is best-effort; avoid toast spam while scrubbing.
        }
      })();
    }, 120);
  },
  { deep: true },
);

function shortcutProperties() {
  const selected = selectionPaths().find((path) => path && !isGuidePath(path));
  const path = selected || (isGuidePath(activePath.value) ? "" : activePath.value);
  if (!path) return;
  openProperties(path);
}

function openProperties(path: string, section: PropertiesSection = "general") {
  propertiesPath.value = path;
  propertiesSection.value = section;
  propertiesOpen.value = true;
}

/** Toolbar "view settings" request: open the panel on the current folder and
 *  reveal its view-config section. The seq bump lets the panel re-reveal even
 *  when it is already open on the same path. */
function revealPropertiesSection(path: string, section: PropertiesSection, seq: number) {
  propertiesRevealSeq.value = seq;
  openProperties(path, section);
}

function shortcutTogglePreviewPane() {
  const currently = previewPaneSession.value ?? previewPaneSetting.value;
  previewPaneSession.value = !currently;
}

/**
 * AIA-244: × on PreviewPane. Hide the pane and end any Space bridge session so
 * selection changes alone do not force it open again.
 */
function closePreviewPane() {
  previewPaneSession.value = false;
  // Also drops the session directory so selection follow cannot resurrect it.
  endPreviewSession();
}

function shortcutToggleDetailsPane() {
  detailsPaneOpen.value = !detailsPaneOpen.value;
}

function closeDetailsPane() {
  detailsPaneOpen.value = false;
}

function closeProperties() {
  propertiesOpen.value = false;
  propertiesPath.value = null;
  // A later plain open (Alt+Enter / right click) must not scroll to the view
  // section left over from the last toolbar request.
  propertiesSection.value = "general";
}

const listRoot = ref<HTMLElement | null>(null);
const secondaryListRoot = ref<HTMLElement | null>(null);
/**
 * 键入定位缓冲（type-ahead，仅主栏）。collator 与 navigatorSort 同配置，
 * 保证定位顺序 = 视觉排序顺序（大小写/重音不敏感）。
 */
const TYPE_AHEAD_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });
let typeAheadState = initialTypeAheadState();
/** AIA-267: measure list surface so loading placeholders match the viewport. */
const listViewport = ref({ w: 0, h: 0 });
const secondaryViewport = ref({ w: 0, h: 0 });
/** 大目录窗口化：跟踪滚动位置以切片挂载行。 */
const primaryScrollTop = ref(0);
const secondaryScrollTop = ref(0);
/**
 * 活动标签 id：切换标签时变化，标签内导航（同标签换路径）不变。
 * 用于区分「切标签恢复滚动」与「进新目录回顶部」。
 */
const activeTabId = computed((): string | null => {
  const state = liveOpenState.value;
  const group = state.tabGroups[state.currentTabGroupIndex];
  const tab = group?.[state.currentTabIndex] ?? group?.[0];
  return tab?.id ?? null;
});
/**
 * 每标签滚动位置（运行态，session 内存不落盘）：
 * scrollOwnerTabId = 当前 primaryScrollTop 归属的标签；
 * pendingScrollTarget = 切标签后待恢复的 scrollTop，listing 就绪（内容足够高）再落 DOM，
 * 避免对占位内容写深滚动被浏览器 clamp 吞掉；
 * ownerScrollSettled = 当前 scrollTop 是否已反映归属标签的已呈现内容
 * （未呈现就切走时不回写，防止把上一个标签的深度串进本标签记忆）。
 */
let scrollOwnerTabId: string | null = null;
let pendingScrollTarget: number | null = null;
let ownerScrollSettled = false;
/**
 * 实测网格几何（动态发现，不预设一屏数目）：
 * columns = grid auto-fill 按容器宽度解析后的真实轨道数；rowHeight = 首行真实高度。
 * 0 表示尚未测到，调用方回退估算（estimateListColumns / resolveListRowHeightPx）。
 * 估算列数与 CSS auto-fill（含 column-gap/padding/滚动条）不一致时，行↔索引
 * 换算会随滚动深度漂移，请求窗指向不可见条目——缩略图"只加载一两行"的直接根因。
 */
const primaryGridGeometry = ref({ columns: 0, rowHeight: 0 });
const secondaryGridGeometry = ref({ columns: 0, rowHeight: 0 });
let listSizeObserver: ResizeObserver | null = null;
let secondarySizeObserver: ResizeObserver | null = null;
let stopListDensityListener: (() => void) | null = null;
const marquee = ref<{ x: number; y: number; w: number; h: number } | null>(null);
let marqueeOrigin: { x: number; y: number } | null = null;
let marqueeActive = false;
/** 本次按下后选框是否已超过命中阈值（用于区分空单击与拖选）。 */
let marqueeDidDrag = false;
/**
 * 拖选结束后吞掉紧随的 click：否则空白处 click.self 会清空选中，
 * 或落在条目上的 click 会 selectOnly 冲掉多选（表现为「一个也选不中」）。
 */
let suppressClickAfterMarquee = false;
const dragOverPath = ref<string | null>(null);

/** Windows Explorer–style inline rename (no modal). */
const renamingPath = ref<string | null>(null);
const renamingPane = ref<PaneId>("primary");
const renameDraft = ref("");
const renameInputEl = ref<HTMLTextAreaElement | null>(null);
/** Delay before name-click rename so double-click can still open. */
const NAME_RENAME_DELAY_MS = 500;
let pendingNameRenameTimer: ReturnType<typeof setTimeout> | null = null;
let pendingNameRenamePath: string | null = null;
/** 改名期间监听框外 pointerdown；仅点击/快捷键结束，鼠标移出不退出。 */
let renameOutsideListening = false;

function setRenameInputEl(el: unknown) {
  renameInputEl.value = el instanceof HTMLTextAreaElement ? el : null;
}

function clearPendingNameRename() {
  if (pendingNameRenameTimer != null) {
    clearTimeout(pendingNameRenameTimer);
    pendingNameRenameTimer = null;
  }
  pendingNameRenamePath = null;
}

function armRenameOutsideListener() {
  if (renameOutsideListening) return;
  renameOutsideListening = true;
  window.addEventListener("pointerdown", onRenameOutsidePointerDown, true);
}

function disarmRenameOutsideListener() {
  if (!renameOutsideListening) return;
  renameOutsideListening = false;
  window.removeEventListener("pointerdown", onRenameOutsidePointerDown, true);
}

/**
 * 资源管理器：在改名框外按下才结束改名（提交）；鼠标移出或拖选松开不结束。
 */
function onRenameOutsidePointerDown(event: PointerEvent) {
  if (!renamingPath.value) return;
  const input = renameInputEl.value;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (input && (target === input || input.contains(target))) return;
  void commitInlineRename();
}

/**
 * 改名框紧贴文字：高度随 wrap 行数（图标最多 2 行）；宽度跟内容。
 * 图标视图下最小与图标同宽，短文本不收缩；更长文本仍可长到格子上限。
 */
function syncRenameInputSize() {
  const input = renameInputEl.value;
  if (!input) return;
  const maxLines = isIconView.value ? 3 : 1;
  input.rows = 1;
  input.style.height = "auto";
  input.style.width = "auto";
  const style = getComputedStyle(input);
  const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.25 || 16;
  const padY =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
  const borderY =
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  const padX =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const borderX =
    (Number.parseFloat(style.borderLeftWidth) || 0) +
    (Number.parseFloat(style.borderRightWidth) || 0);
  const parent = input.parentElement;
  const maxWidth = parent?.clientWidth || input.clientWidth || 0;
  let iconMinWidth = 0;
  if (isIconView.value) {
    const kind = parent?.querySelector(".kind");
    if (kind instanceof HTMLElement) {
      iconMinWidth = Math.ceil(kind.getBoundingClientRect().width);
    }
    if (iconMinWidth <= 0) {
      iconMinWidth = Math.ceil(Number.parseFloat(style.getPropertyValue("--nav-icon-size")) || 0);
    }
  }
  const contentWidth = Math.ceil(input.scrollWidth + borderX);
  const fitted = Math.max(
    contentWidth,
    iconMinWidth,
    Math.ceil(lineHeight + padX + borderX),
  );
  const widthPx = maxWidth > 0 ? Math.min(fitted, maxWidth) : fitted;
  input.style.width = `${widthPx}px`;
  const maxHeight = lineHeight * maxLines + padY + borderY;
  const next = Math.min(input.scrollHeight, maxHeight);
  input.style.height = `${Math.max(next, lineHeight + padY + borderY)}px`;
}

/** Select basename for files (keep extension); full name for folders. */
function focusRenameInput(name: string, kind: NavigatorEntry["kind"]) {
  const input = renameInputEl.value;
  if (!input) return;
  syncRenameInputSize();
  input.focus();
  if (kind === "dir") {
    input.select();
    return;
  }
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    input.setSelectionRange(0, dot);
  } else {
    input.select();
  }
}

function onRenameDraftInput() {
  // Filenames are single-line tokens; keep Enter for commit, never embed newlines.
  if (renameDraft.value.includes("\n") || renameDraft.value.includes("\r")) {
    renameDraft.value = renameDraft.value.replace(/[\r\n]+/g, "");
  }
  syncRenameInputSize();
}

function startInlineRename(entry: NavigatorEntry) {
  clearPendingNameRename();
  if (!isSelected(entry.path)) selectOnly(entry.path);
  renamingPane.value = activePane.value;
  renamingPath.value = entry.path;
  renameDraft.value = entry.name;
  armRenameOutsideListener();
  void nextTick(() => {
    focusRenameInput(entry.name, entry.kind);
  });
}

function cancelInlineRename() {
  clearPendingNameRename();
  disarmRenameOutsideListener();
  renamingPath.value = null;
  renameDraft.value = "";
}

/**
 * 短暂失焦（如拖选文字后在框外松开、行被 focus）不退出改名；拉回焦点。
 * 正式退出：Enter 提交 / Esc 取消 / 框外 pointerdown 提交。
 */
function onRenameBlur(event: FocusEvent) {
  // Let Tab / programmatic focus move away; only reclaim when focus would be
  // lost to a non-focusable target (drag-release outside the field).
  if (event.relatedTarget) return;
  queueMicrotask(() => {
    if (!renamingPath.value) return;
    const input = renameInputEl.value;
    if (!input || document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

async function commitInlineRename() {
  const path = renamingPath.value;
  if (!path) return;
  disarmRenameOutsideListener();
  const pane = renamingPane.value;
  const dir = activePath.value;
  const stillHere = () => activePane.value === pane && activePath.value === dir;
  const entry = stillHere() ? findVisibleEntry(path) : null;
  const next = renameDraft.value.trim();
  renamingPath.value = null;
  renameDraft.value = "";
  if (!entry || !next) return;
  try {
    const selection = new Set(selectedPaths.value);
    const selected = selection.has(entry.path)
      ? activeOrderedPaths.value.filter((path) => selection.has(path))
      : [entry.path];
    if (selected.length > 1) {
      // 批量重命名走单次后端调用（任务中心 + 逐条进度 + 可取消，ADR 0036 D6），
      // 不再 N 次 IPC 往返。失败即停、已改名的保留并逐条记录 undo（D10）。
      const plan = planMultiRename(selected, next);
      const firstSep = Math.max(
        (selected[0] ?? "").lastIndexOf("/"),
        (selected[0] ?? "").lastIndexOf("\\"),
      );
      const renameDest = firstSep > 0 ? (selected[0] as string).slice(0, firstSep) : "";
      const batch = await renameBatch(plan, renameDest);
      const renamedPaths: string[] = [];
      for (const pair of batch.renamed) {
        recordRenameUndo(pair.from, pair.to);
        renamedPaths.push(pair.to);
      }
      if (batch.cancelled) {
        onNotice(
          t("contextMenu.renamedMulti", { count: renamedPaths.length }),
          "success",
          renamedPaths.length > 0,
        );
      } else if (!batch.ok) {
        // 失败项保留原样；告知成功数量并展示错误。
        onNotice(
          `${t("contextMenu.renamedMulti", { count: renamedPaths.length })} · ${
            batch.error ?? t("contextMenu.opFailed")
          }`,
          "error",
        );
      } else {
        onNotice(
          t("contextMenu.renamedMulti", { count: renamedPaths.length || plan.length }),
          "success",
          renamedPaths.length > 0,
        );
      }
      await refreshListing();
      if (stillHere() && renamedPaths.length) setSelection(renamedPaths);
      return;
    }
    if (next === entry.name) return;
    const sepIdx = Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\"));
    const parentDir = sepIdx > 0 ? entry.path.slice(0, sepIdx) : entry.path;
    if (await nameExists(parentDir, next)) {
      // NM-002: a rename collision asks Replace / Skip (reuse the paste
      // name-conflict dialog) instead of failing outright. Reset first so a
      // remembered "apply-to-all" from a prior paste never auto-answers a
      // rename (renames are single, not batched). Replace overwrites the
      // existing file via the backend replace flag; Skip / Cancel / Keep leave
      // the name untouched (Keep has no auto-number meaning on a rename).
      resetNameConflictBatch();
      const choice = await resolveNameConflictChoice(next, false);
      if (choice !== "replace") {
        await refreshListing();
        return;
      }
      const replaced = await renameEntry(entry.path, next, true);
      if (!replaced.ok) {
        onNotice(localizeFileOpError(replaced, t, "contextMenu.opFailed"), "error");
        await refreshListing();
        return;
      }
      const replacedPath = replaced.paths[0];
      if (replacedPath && !replaced.changes?.some((item) => item.kind === "movedReplace")) {
        recordRenameUndo(entry.path, replacedPath);
      }
      onNotice(t("contextMenu.renamed"), "success", true);
      await refreshListing();
      if (stillHere() && replacedPath) selectOnly(replacedPath);
      return;
    }
    const result = await renameEntry(entry.path, next);
    if (!result.ok) {
      onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"), "error");
      return;
    }
    const renamed = result.paths[0];
    if (renamed) recordRenameUndo(entry.path, renamed);
    onNotice(t("contextMenu.renamed"), "success", true);
    await refreshListing();
    if (stillHere() && renamed) selectOnly(renamed);
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err), "error");
  }
}

/**
 * Explorer-like: click the name of an already-selected sole item → rename
 * (delayed so dblclick still opens).
 */
function onNameClick(event: MouseEvent, entry: NavigatorEntry) {
  if (event.shiftKey || event.ctrlKey || event.metaKey) return;
  if (renamingPath.value === entry.path) {
    event.stopPropagation();
    return;
  }
  const soleSelected =
    isSelected(entry.path) &&
    selectedPaths.value.length === 1 &&
    selectedPaths.value[0] === entry.path;
  if (!soleSelected) return;
  event.stopPropagation();
  clearPendingNameRename();
  pendingNameRenamePath = entry.path;
  pendingNameRenameTimer = setTimeout(() => {
    pendingNameRenameTimer = null;
    if (pendingNameRenamePath !== entry.path) return;
    pendingNameRenamePath = null;
    if (
      isSelected(entry.path) &&
      selectedPaths.value.length === 1 &&
      selectedPaths.value[0] === entry.path
    ) {
      startInlineRename(entry);
    }
  }, NAME_RENAME_DELAY_MS);
}

function onRequestRename(path: string) {
  const entry = findVisibleEntry(path);
  if (entry) startInlineRename(entry);
}

const folderSearchActive = computed(() => navigatorFilterQuery.value.trim().length > 0);

/**
 * ADR 0031: drill-through state.
 *  - `drillActive` — the pane is in drill-through mode (may be covered by a
 *    running in-folder search).
 *  - `drillRowsActive` — the rows really come from the flattened tree (false
 *    while a search takes precedence).
 *
 * The depth comes from the pane's own state, not the global preference: each
 * pane runs at the depth it was drilled with, so two panes can differ.
 */
const drillActive = computed(
  () => primaryDrill.enabled.value && primaryDrill.depth.value > 0,
);
const drillRowsActive = computed(
  () =>
    !folderSearchActive.value &&
    primaryDrill.enabled.value &&
    primaryDrill.depth.value > 0,
);
const drillTruncated = computed(() => primaryDrill.truncated.value);
const drillLimitReached = computed(() => primaryDrill.limitReached.value);
const drillLoading = computed(() => primaryDrill.loading.value);
const drillError = computed(() => primaryDrill.error.value);
const drillSourceDirCount = computed(() => primaryDrill.sourceDirCount.value);
const secondaryDrillActive = computed(
  () => secondaryDrill.enabled.value && secondaryDrill.depth.value > 0,
);
const secondaryDrillRowsActive = computed(
  () =>
    !folderSearchActive.value &&
    secondaryDrill.enabled.value &&
    secondaryDrill.depth.value > 0,
);
const secondaryDrillTruncated = computed(() => secondaryDrill.truncated.value);
const secondaryDrillLimitReached = computed(
  () => secondaryDrill.limitReached.value,
);
const secondaryDrillLoading = computed(() => secondaryDrill.loading.value);
const secondaryDrillError = computed(() => secondaryDrill.error.value);

/**
 * Show more flattened rows: widen the row cap and walk again. Not paging —
 * the whole result set comes back and is sorted here, so "the first N rows"
 * stays "the first N rows after sorting".
 */
async function drillLoadMore(pane: "primary" | "secondary"): Promise<void> {
  await loadMoreDrill(pane);
}

async function secondaryDrillLoadMore(): Promise<void> {
  await loadMoreDrill("secondary");
}

/** Retry a failed drill load with the same depth and row cap. */
async function drillRetry(pane: "primary" | "secondary"): Promise<void> {
  await refreshDrill(pane);
}

/**
 * Unfiltered row source behind the primary list — search hits, drill-through
 * rows or the plain folder listing. The type filter applies to whichever is
 * active (so it filters the drill-through view too), and this same source
 * feeds the filter dialog's dynamic type facets.
 */
const primaryRowSource = computed<NavigatorEntry[]>(() => {
  if (folderSearchActive.value) {
    return primarySearch.value?.entries ?? [];
  }
  if (primaryDrill.enabled.value) {
    return primaryDrill.entries.value;
  }
  return listing.value?.entries ?? [];
});

const visibleEntries = computed(() => {
  return sortedEntries(
    filterEntriesByType(
      primaryRowSource.value,
      typeFilterCategories.value,
      typeFilterExtensions.value,
    ),
  );
});

/** Listing rows backing the preview/properties panels (virtual-entry info source). */
function findVisibleEntry(path: string | null): NavigatorEntry | null {
  if (!path) return null;
  return activeEntries.value.find((e) => e.path === path) ?? null;
}

const previewEntry = computed(() => findVisibleEntry(previewPath.value));
const propertiesEntry = computed(() => findVisibleEntry(propertiesPath.value));

/** Unfiltered secondary row source (same precedence as the primary pane). */
const secondaryRowSource = computed<NavigatorEntry[]>(() => {
  if (folderSearchActive.value) {
    return secondarySearch.value?.entries ?? [];
  }
  if (secondaryDrill.enabled.value) {
    return secondaryDrill.entries.value;
  }
  return secondaryListing.value?.entries ?? [];
});

const secondaryEntries = computed(() => {
  return sortedEntries(
    filterEntriesByType(
      secondaryRowSource.value,
      typeFilterCategories.value,
      typeFilterExtensions.value,
    ),
  );
});

const inSecondary = computed(() => dualPaneEnabled.value && activePane.value === "secondary");
const activeEntries = computed(() => inSecondary.value ? secondaryEntries.value : visibleEntries.value);
const activeDrill = computed(() => inSecondary.value ? secondaryDrill : primaryDrill);

watch(
  primaryRowSource,
  (entries) => {
    // 筛选弹窗的类型清单跟随主窗格当前行来源（搜索/穿透/普通列表）。
    setTypeFilterFacetEntries(entries);
  },
  { immediate: true },
);

watch([navigatorFilterQuery, currentPath], () => {
  // 目录或搜索词变化会让可见顺序失效，重置键入定位缓冲。
  typeAheadState = resetTypeAhead();
  scheduleFolderSearch("primary", currentPath.value);
});

// 排序变化同样改变可见顺序，重置缓冲（排序按钮直接调用 toggleSort，无集中入口）。
watch([sortColumn, sortDirection], () => {
  typeAheadState = resetTypeAhead();
});

// 主栏失去焦点（切到副栏/其它区域）时重置缓冲，避免跨区域累积前缀。
watch(activePane, () => {
  typeAheadState = resetTypeAhead();
  clearPendingNameRename();
  if (renamingPath.value) cancelInlineRename();
  clearSelection();
}, { flush: "sync" });

watch([navigatorFilterQuery, secondaryPath, dualPaneEnabled], () => {
  if (!dualPaneEnabled.value) return;
  scheduleFolderSearch("secondary", secondaryPath.value);
});

// Hidden-item visibility is a view setting now (panel toggle / saved folder view).
// Whenever the live flag actually flips — the panel toggle, reset, forgetting a
// folder's memory, or opening a folder whose saved view owns the flag — re-list
// the panes and their folder searches (the listing cache is dropped by the
// setter already; refreshing bypasses it explicitly).
watch(showHiddenItems, (next, prev) => {
  if (next === prev) return;
  if (!isGuidePath(currentPath.value)) {
    refreshActiveListing();
  }
  if (
    dualPaneEnabled.value &&
    secondaryPath.value.trim() &&
    !isGuidePath(secondaryPath.value)
  ) {
    invalidateListingCache(secondaryPath.value);
    void navigateSecondary(secondaryPath.value);
  }
  scheduleFolderSearch("primary", currentPath.value);
  if (dualPaneEnabled.value) {
    scheduleFolderSearch("secondary", secondaryPath.value);
  }
});

function entryLocation(path: string): string {
  const norm = path.replace(/\//g, "\\");
  const idx = norm.lastIndexOf("\\");
  return idx > 0 ? norm.slice(0, idx) : norm;
}

/** 分组开启（v17：navigatorGroupBy ≠ "none"）。 */
const isGrouped = computed(() => navigatorGroupBy.value !== "none");

/**
 * 分组 + 图标/平铺视图：组头横跨整行，组内条目按列流动（Explorer 的
 * 「组头 + 组内图标网格」）。副窗格不分组，永远走平铺网格。
 */
const groupedGridView = computed(
  () => isGrouped.value && (isIconView.value || isTilesView.value),
);

/**
 * 分组网格的列数。
 *
 * 显式写进 CSS（`repeat(N, ...)`）而不是用 `auto-fill`：虚拟化要按「组内
 * 条目占几行」算块高，列数必须与浏览器实际排出的完全一致，否则高度对不上、
 * 滚动位置会漂。用估算值而非实测值 —— 实测依赖已渲染的 DOM，分组切换的
 * 第一帧拿不到，且会与 CSS 的显式列数互相污染。
 */
const groupedGridColumns = computed(() =>
  Math.max(1, estimateListColumns(navigatorViewMode.value, listViewport.value.w)),
);

/** 分组桶（仅主窗格；副窗格保持平铺）。 */
const primaryGroups = computed((): NavigatorGroup<NavigatorEntry>[] => {
  const field: NavigatorGroupField = navigatorGroupBy.value;
  if (field === "none") return [];
  const direction: GroupDirection = navigatorGroupDirection.value;
  return groupEntriesBy(
    visibleEntries.value,
    field,
    direction,
    typeLabels.value,
    Date.now(),
  );
});

const orderedPaths = computed(() => {
  // Grouped view renders rows in bucket order (headers + per-group entries),
  // which diverges from the flat sortedEntries order. Selection ranges, keyboard
  // nav and type-ahead index by orderedPaths, so it must mirror the VISUAL order
  // or Shift-select spans the wrong rows (Phase5 Bug3).
  if (isGrouped.value) {
    return primaryVirtItems.value
      .filter((i) => i.kind === "entry")
      .map((i) => (i as { entry: { path: string } }).entry.path);
  }
  return visibleEntries.value.map((e) => e.path);
});

/** 删除后保持选中：按活动窗格取可见顺序（键盘删除可能发生在双栏副窗格）。 */
const activeOrderedPaths = computed(() =>
  activePane.value === "secondary" && dualPaneEnabled.value
    ? secondaryEntries.value.map((e) => e.path)
    : orderedPaths.value,
);

function isCompactListDensity(): boolean {
  try {
    return document.documentElement.dataset.listDensity === "compact";
  } catch {
    return false;
  }
}

function listViewportHeightPx(viewport: { w: number; h: number }): number {
  const mode = navigatorViewMode.value as PlaceholderViewMode;
  if (mode === "details") {
    return Math.max(0, viewport.h - DETAILS_HEADER_HEIGHT_PX);
  }
  return viewport.h;
}

let lastListWindowProbeKey = "";

function probeListWindow(win: ListVirtualWindow, total: number, grouped: boolean): void {
  try {
    if (globalThis.localStorage?.getItem("afm.perfProbe") !== "1") return;
    if (!win.active) return;
    const mounted = win.endIndex - win.startIndex;
    const key = `${grouped ? 1 : 0}:${total}:${mounted}:${win.startIndex}`;
    if (key === lastListWindowProbeKey) return;
    lastListWindowProbeKey = key;
    console.info(
      `[AFM_perf] list_window mounted=${mounted} total=${total} grouped=${grouped ? 1 : 0}`,
    );
  } catch {
    // ignore
  }
}

const primaryVirtItems = computed((): ListVirtItem[] => {
  const entries = visibleEntries.value;
  if (navigatorGroupBy.value !== "none") {
    return flattenGroupedItems(primaryGroups.value, collapsedGroupKeys.value);
  }
  return flattenEntryItems(entries);
});

/**
 * 实测 grid 列数：优先读 computed `grid-template-columns`（auto-fill 已按
 * 容器宽度解析为真实轨道数，天然含 gap/padding/滚动条影响）；样式不可用时
 * 回退统计首行同 offsetTop 的格子数。非网格视图恒为 1。返回 0 表示未测到。
 */
function measureGridColumns(el: HTMLElement | null): number {
  if (!el) return 0;
  const mode = navigatorViewMode.value;
  if (!mode.startsWith("icons") && mode !== "tiles") return 1;
  // FIL-71：网格轨道已挪到 .list__canvas；非网格视图它 display:contents，
  // computed 为 none 会自然落到下面的 DOM 探测，行为与原先一致。
  const gridEl = el.querySelector<HTMLElement>(".list__canvas") ?? el;
  try {
    const tracks = getComputedStyle(gridEl).gridTemplateColumns;
    if (tracks && tracks !== "none") {
      const count = tracks.trim().split(/\s+/).length;
      if (count >= 1) return count;
    }
  } catch {
    // 开发环境样式未就绪等场景：落到 DOM 探测。
  }
  const rows = gridEl.querySelectorAll<HTMLElement>(".row--icon, .row--tile");
  const first = rows[0];
  if (!first) return 0;
  const top = first.offsetTop;
  let count = 0;
  for (const row of rows) {
    if (row.offsetTop !== top) break;
    count += 1;
  }
  return count;
}

/** 实测当前视图首行高度（px）；未测到返回 0。 */
function measureRowHeight(el: HTMLElement | null): number {
  if (!el) return 0;
  const mode = navigatorViewMode.value;
  const selector =
    mode.startsWith("icons") || mode === "tiles"
      ? ".row--icon, .row--tile"
      : ".fluent-list-row";
  const row = el.querySelector<HTMLElement>(selector);
  return row ? row.offsetHeight : 0;
}

/** 读取并写回实测几何；仅在数值变化时触发响应式更新。 */
function measurePaneGeometry(
  el: HTMLElement | null,
  geom: typeof primaryGridGeometry,
): void {
  const columns = measureGridColumns(el);
  const rowHeight = measureRowHeight(el);
  const prev = geom.value;
  if (prev.columns === columns && prev.rowHeight === rowHeight) return;
  geom.value = { columns, rowHeight };
}

/** 列数：实测优先，未测到回退估算。 */
function paneColumns(
  containerWidth: number,
  geom: { columns: number; rowHeight: number },
): number {
  if (geom.columns >= 1) return geom.columns;
  return estimateListColumns(navigatorViewMode.value, containerWidth);
}

/** 行高：实测优先，未测到回退估算。 */
function paneRowHeight(geom: { columns: number; rowHeight: number }): number {
  if (geom.rowHeight > 0) return geom.rowHeight;
  return resolveListRowHeightPx(
    navigatorViewMode.value as PlaceholderViewMode,
    isCompactListDensity(),
  );
}

/**
 * 分组网格的行映射：组头独占一行，组内条目按列流动。
 * 仅在分组 + 图标/平铺视图下有意义。
 */
const primaryGridRows = computed((): ListVirtGridRow[] => {
  if (!groupedGridView.value) return [];
  return buildGridRows(primaryVirtItems.value, {
    columns: groupedGridColumns.value,
    headerHeight: LIST_GROUP_HEADER_HEIGHT_PX,
    entryRowHeight: paneRowHeight(primaryGridGeometry.value),
  });
});

/** 分组网格的视觉布局（方向键按视觉行列走）。 */
const primaryGridLayout = computed((): GroupedGridLayout =>
  buildGroupedGridLayout(primaryVirtItems.value, primaryGridRows.value),
);

/**
 * FIL-58：图标/平铺重新窗口化。
 * 用容器 padding 承担前后偏移（见 gridVirtualPaddingStyle），避免 grid 内插
 * virt-spacer 把缩略图压成细条的老问题。
 */
const primaryVirtual = computed((): ListVirtualWindow => {
  const items = primaryVirtItems.value;
  const mode = navigatorViewMode.value as PlaceholderViewMode;
  const viewportHeight = listViewportHeightPx(listViewport.value);
  const rowHeight = paneRowHeight(primaryGridGeometry.value);
  const grouped = isGrouped.value;
  let win: ListVirtualWindow;
  if (grouped && groupedGridView.value) {
    // 分组网格：按「行」窗口化（组头独占行、组内按列流动），并对齐组边界。
    const gridWin = computeGridListVirtualWindow({
      rows: primaryGridRows.value,
      scrollTop: primaryScrollTop.value,
      viewportHeight,
    });
    win = {
      active: gridWin.active,
      startIndex: gridWin.startIndex,
      endIndex: gridWin.endIndex,
      offsetBeforePx: gridWin.offsetBeforePx,
      offsetAfterPx: gridWin.offsetAfterPx,
    };
  } else if (grouped && !(mode.startsWith("icons") || mode === "tiles")) {
    // 组头变高：按项高前缀和窗口化（仅纵向列表视图）。
    const heights = items.map((item) => virtItemHeightPx(item, rowHeight));
    win = computeVariableListVirtualWindow({
      heights,
      scrollTop: primaryScrollTop.value,
      viewportHeight,
    });
  } else if (grouped && (mode.startsWith("icons") || mode === "tiles")) {
    // 分组图标/平铺走 flatten + 定高窗口（list--virt-flat）。
    win = computeListVirtualWindow({
      total: items.length,
      scrollTop: primaryScrollTop.value,
      viewportHeight,
      rowHeight,
      columns: 1,
      mode: "list",
    });
  } else {
    win = computeListVirtualWindow({
      total: items.length,
      scrollTop: primaryScrollTop.value,
      viewportHeight,
      rowHeight,
      columns: paneColumns(listViewport.value.w, primaryGridGeometry.value),
      mode,
    });
  }
  probeListWindow(win, items.length, grouped);
  return win;
});

const secondaryVirtual = computed((): ListVirtualWindow => {
  const total = secondaryEntries.value.length;
  const mode = navigatorViewMode.value as PlaceholderViewMode;
  return computeListVirtualWindow({
    total,
    scrollTop: secondaryScrollTop.value,
    viewportHeight: listViewportHeightPx(secondaryViewport.value),
    rowHeight: paneRowHeight(secondaryGridGeometry.value),
    columns: paneColumns(secondaryViewport.value.w, secondaryGridGeometry.value),
    mode,
  });
});

const primaryWindowedItems = computed(() => {
  const win = primaryVirtual.value;
  const items = primaryVirtItems.value;
  if (!win.active) return items;
  return items.slice(win.startIndex, win.endIndex);
});

const secondaryWindowedEntries = computed(() => {
  const win = secondaryVirtual.value;
  if (!win.active) return secondaryEntries.value;
  return secondaryEntries.value.slice(win.startIndex, win.endIndex);
});

function onPrimaryListScroll(event: Event) {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  noteIconScrollSample(el.scrollTop);
  primaryScrollTop.value = el.scrollTop;
  scheduleViewportIconObservers();
}

function onSecondaryListScroll(event: Event) {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  noteIconScrollSample(el.scrollTop);
  secondaryScrollTop.value = el.scrollTop;
  scheduleViewportIconObservers();
}

/** listing 指向当前路径时把待恢复的滚动落到 DOM；未就绪则留给 listing watcher 重试。 */
function maybeApplyPendingTabScroll(): void {
  if (pendingScrollTarget == null) return;
  const lst = listing.value;
  // 无缓存加载中内容是占位块：此刻写深滚动会被 clamp，等 listing 到位。
  if (!lst) return;
  if (!pathsEqual(lst.path, currentPath.value)) return;
  const target = pendingScrollTarget;
  pendingScrollTarget = null;
  const ownerAtSchedule = scrollOwnerTabId;
  void nextTick(() => {
    if (!listRoot.value) return;
    // 排程期间又切了标签：本次恢复作废，交给新一轮 maybeApply。
    if (scrollOwnerTabId !== ownerAtSchedule) return;
    primaryScrollTop.value = target;
    listRoot.value.scrollTop = target;
    // 目标视图可能比记忆滚动时的视图更矮，浏览器会把越界 scrollTop clamp 到
    // 内容总高；读回真实值同步，避免响应式滚动位置停在越界深度切出空窗口。
    primaryScrollTop.value = listRoot.value.scrollTop;
    ownerScrollSettled = true;
  });
}

/**
 * 活动标签/路径变化后的主栏滚动处置（决策见 planTabScroll）：
 * 切标签 → 保存旧标签位置、恢复新标签位置；标签内导航 → 回顶部；刷新 → 不动。
 */
function syncPrimaryScrollForContextChange(pathChanged: boolean): void {
  const plan = planTabScroll({
    prevOwnerTabId: scrollOwnerTabId,
    nextOwnerTabId: activeTabId.value,
    pathChanged,
  });
  if (plan.kind === "none") return;
  if (plan.kind === "tabSwitch") {
    // 只回写已呈现内容的标签：加载中切走时保留其原有记忆，不串入旧标签深度。
    if (plan.saveTabId && ownerScrollSettled) {
      saveTabScroll(
        plan.saveTabId,
        listRoot.value ? listRoot.value.scrollTop : primaryScrollTop.value,
      );
    }
    scrollOwnerTabId = plan.restoreTabId;
    pendingScrollTarget = plan.restoreScrollTop;
    ownerScrollSettled = false;
    maybeApplyPendingTabScroll();
    return;
  }
  // 标签内导航：进入新目录回顶部（资源管理器惯例）。
  pendingScrollTarget = null;
  ownerScrollSettled = true;
  primaryScrollTop.value = 0;
  if (listRoot.value) listRoot.value.scrollTop = 0;
}

watch(currentPath, (next, prev) => {
  syncPrimaryScrollForContextChange(next !== prev);
});

// 同路径双标签互切不会触发 currentPath watcher：单独盯活动标签变化。
watch(activeTabId, () => {
  syncPrimaryScrollForContextChange(false);
});

watch(listing, () => {
  maybeApplyPendingTabScroll();
});

// 折叠组/切分组字段/切视图模式/改列表密度/面板开合改列数会让行高、列数与内容
// 总高骤缩：浏览器 clamp 滚动条之前，滚动状态仍指向旧深度，虚拟窗口会切到尾部
// 空切片（整目录文件不展示，F5 不动滚动无法自愈，只能重载窗口）。DOM 更新后
// 重测两栏几何并读回浏览器已 clamp 的 scrollTop 同步进状态，窗口即归位。
async function resyncListScrollAfterGeometryChange(): Promise<void> {
  await nextTick();
  measurePaneGeometry(listRoot.value, primaryGridGeometry);
  measurePaneGeometry(secondaryListRoot.value, secondaryGridGeometry);
  if (listRoot.value) primaryScrollTop.value = listRoot.value.scrollTop;
  if (secondaryListRoot.value) secondaryScrollTop.value = secondaryListRoot.value.scrollTop;
}

watch([collapsedGroupKeys, navigatorGroupBy, navigatorViewMode], () => {
  void resyncListScrollAfterGeometryChange();
});

watch(secondaryPath, () => {
  secondaryScrollTop.value = 0;
  if (secondaryListRoot.value) secondaryListRoot.value.scrollTop = 0;
});

/** 内容缩略图是否允许入队（甩动或视口未量到时为 false）。 */
let contentThumbnailsAllowed = true;
let iconScrollSample = { t: 0, top: 0 };
let contentThumbSettleTimer: ReturnType<typeof setTimeout> | null = null;

function resetContentThumbScrollGate() {
  contentThumbnailsAllowed = true;
  iconScrollSample = { t: 0, top: 0 };
  if (contentThumbSettleTimer != null) {
    clearTimeout(contentThumbSettleTimer);
    contentThumbSettleTimer = null;
  }
}

function noteIconScrollSample(scrollTop: number) {
  const now =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const dt = now - iconScrollSample.t;
  const dy = Math.abs(scrollTop - iconScrollSample.top);
  iconScrollSample = { t: now, top: scrollTop };
  if (dt > 0 && dt < 120 && dy / dt >= CONTENT_THUMB_FLING_PX_PER_MS) {
    if (contentThumbnailsAllowed) {
      contentThumbnailsAllowed = false;
      suspendQueuedContentThumbnails();
    }
  }
  if (contentThumbSettleTimer != null) clearTimeout(contentThumbSettleTimer);
  contentThumbSettleTimer = setTimeout(() => {
    contentThumbSettleTimer = null;
    if (!contentThumbnailsAllowed) {
      contentThumbnailsAllowed = true;
      scheduleViewportIconObservers();
    }
  }, CONTENT_THUMB_SETTLE_MS);
}

function requestIconsFor(
  entries: { path: string; kind?: string }[],
  priority = false,
  options?: { allowContentThumbnails?: boolean },
) {
  // Provider URI 无本地 shell 图标；走 Fluent 回退即可。
  const localEntries = entries.filter((entry) => !isProviderPath(entry.path));
  if (!localEntries.length) return;
  const size = effectiveIconSize.value;
  const iconView = isIconView.value;
  const allowContent =
    iconView &&
    options?.allowContentThumbnails !== false &&
    contentThumbnailsAllowed;
  // 图标视图：仅图像/视频等走内容缩略图；目录与公共壳图标类型走快通道。
  // 不做壳图标→缩略图两阶段跳变：媒体在挂起时保持占位，停稳后再请求缩略图。
  const requests: { path: string; preferThumbnail: boolean }[] = [];
  for (const entry of localEntries) {
    const wantsContent =
      iconView && entryWantsContentThumbnail(entry.kind, entry.path);
    if (wantsContent && !allowContent) continue;
    requests.push({
      path: entry.path,
      preferThumbnail: Boolean(wantsContent && allowContent),
    });
  }
  if (!requests.length) return;
  if (iconView) {
    // 快通道在前（稳定相对序），再排内容缩略图。
    requests.sort((a, b) => Number(a.preferThumbnail) - Number(b.preferThumbnail));
  }
  requestShellIcons(requests, size, iconView, { priority });
}

/**
 * AIA-182 / AIA-278 / FIL-50：按滚动几何请求缩略图（整屏 + 行高 overscan）。
 * 不用 IntersectionObserver 重绑：图标格全量 DOM 时每次滚动 disconnect/observe
 * 会把慢速外部缩略图器进行中的视口排队项 leave/cancel，最终只剩约一批（≈两行）。
 * 策略见 docs/shell-icon-thumbnail-loading.md。
 */
let iconRequestSyncTimer: ReturnType<typeof requestAnimationFrame> | null = null;
/** 当前缩略图请求窗（窄）内的路径；作为视口固定集（FIL-68）。 */
let primaryThumbPaths = new Set<string>();
let secondaryThumbPaths = new Set<string>();
/** 取消窗（宽）内的路径：只有离开此窗才 diff cancel，消除边缘行反复进出（重载抖动）。 */
let primaryThumbRetainedPaths = new Set<string>();
let secondaryThumbRetainedPaths = new Set<string>();

function resetThumbRequestWindows() {
  primaryThumbPaths = new Set();
  secondaryThumbPaths = new Set();
  primaryThumbRetainedPaths = new Set();
  secondaryThumbRetainedPaths = new Set();
  setShellIconPinnedPaths([]);
}

function syncThumbRequestsForPane(
  pane: string,
  entries: { path: string; kind?: string }[],
  scrollTop: number,
  viewport: { w: number; h: number },
  previousRetained: Set<string>,
  geom: { columns: number; rowHeight: number },
): {
  paths: Set<string>;
  retained: Set<string>;
  entries: { path: string; kind?: string }[];
} {
  const mode = navigatorViewMode.value;
  const size = effectiveIconSize.value;
  // 动态发现：实测列数/行高优先，未测到回退估算。
  const columns = geom.columns >= 1
    ? geom.columns
    : estimateListColumns(mode, viewport.w);
  const rowHeight = geom.rowHeight > 0
    ? geom.rowHeight
    : resolveListRowHeightPx(
        mode as PlaceholderViewMode,
        isCompactListDensity(),
      );
  const windowBase = {
    total: entries.length,
    scrollTop,
    viewportHeight: listViewportHeightPx(viewport),
    rowHeight,
    columns,
    mode,
  };
  // 请求窗/取消窗、C′ 冷期收窗、H 中心优先下发都在纯模块里
  // （src/state/thumbRequestPlan.ts，契约见 scripts/check-thumb-request-plan.mjs）；
  // 这里只提供几何与「可见屏是否已结算」的现状。
  //   C′：冷生成期把超扫收到 0，串行 COM 吞吐全留给可见行，消除「逐行扫描」；结算后恢复超扫预取。
  //   H：串行管线被慢文件堵住时先补齐用户正盯着的中间行，视觉收敛成由中心向外扩张的带状。
  //  取消窗（宽）不受冷期影响，warm 回滚保护（§4.3 / Fix1）保持不变。
  const iconView = isIconView.value;
  const strictWin = strictThumbWindow(windowBase);
  const coldStart = !thumbScreenSettled({
    enabled: iconView,
    entries,
    requestWindow: strictWin,
    wantsContent: (entry) =>
      !isProviderPath(entry.path) && entryWantsContentThumbnail(entry.kind, entry.path),
    isCached: (entry) => hasShellIconCached(entry.path, size),
    isKnownThumbless: (entry) => isShellIconKnownThumbless(entry.path, size),
  });
  const plan = planThumbRequestSync({
    entries,
    base: windowBase,
    coldStart,
    // H 只对「扁平图标/平铺」生效：这两种视图一行有多个条目，慢行会堵住其后的整行；
    // 列表/详情的视觉契约是自上而下的渲染序（§2.5「优先窗整块上→下入队」），
    // 中途先出中间行会变成一眼可见的跳序。
    order:
      isIconView.value || isTilesView.value ? "center-first" : "top-down",
    previousRetained,
  });
  // 仅取消离开宽窗的排队/in-flight；请求窗 ⊂ 宽窗，边缘抖动不再触发 cancel。
  if (plan.leavingPaths.length) cancelShellIconRequests(plan.leavingPaths, size);
  probeThumbSync(
    pane,
    scrollTop,
    plan.requestWindow,
    plan.cancelWindow,
    plan.leavingPaths.length,
    entries.length,
    coldStart,
  );
  return {
    paths: plan.requestPaths,
    retained: plan.retainedPaths,
    entries: plan.orderedEntries,
  };
}

let lastThumbSyncProbeKey = "";
/** 诊断（afm.perfProbe=1）：记录请求窗/取消窗/cancel 数/甩动态/缓存，区分边缘抖动与批失败。 */
function probeThumbSync(
  pane: string,
  scrollTop: number,
  win: { startIndex: number; endIndex: number },
  keepWin: { startIndex: number; endIndex: number },
  leftCount: number,
  total: number,
  cold: boolean,
): void {
  if (!perfEnabled()) return;
  const stats = shellIconCacheStatsForTests();
  const roundedTop = Math.round(scrollTop);
  const key =
    `${pane}:${roundedTop}:${win.startIndex}-${win.endIndex}:` +
    `${keepWin.startIndex}-${keepWin.endIndex}:${leftCount}:${stats.entries}:${contentThumbnailsAllowed ? 1 : 0}:${cold ? 1 : 0}`;
  if (key === lastThumbSyncProbeKey) return;
  lastThumbSyncProbeKey = key;
  perfMark("thumb_sync", {
    pane,
    top: roundedTop,
    win: `${win.startIndex}-${win.endIndex}`,
    keep: `${keepWin.startIndex}-${keepWin.endIndex}`,
    cancelled: leftCount,
    cold: cold ? 1 : 0,
    total,
    allowed: contentThumbnailsAllowed ? 1 : 0,
    cache: stats.entries,
    kb: Math.round(stats.bytes / 1024),
    soft: stats.soft,
    q: shellIconQueueSizeForTests(),
  });
}

/**
 * 分组视图的缩略图请求/取消窗（虚拟项区间）。
 *
 * 2026-11-27 真机 bug：此前分组沿用了扁平几何（computeThumbRequestWindow over
 * visibleEntries），而分组渲染按桶序 + 含组头高度——桶序 ≠ 排序序时请求打到
 * 屏幕外条目（首屏即不加载）；组头累计高度让深滚映射超前，请求窗漂移甚至越过
 * totalRows 变空窗（请求清零 + 全量 cancel）。修复：窗跟分组视觉模型走——
 * 分组网格用行窗（computeGridThumbRequestWindow），分组纵向用变高项窗，
 * 均不做组边界对齐（渲染窗的整组挂载语义不进请求侧）。
 */
function groupedThumbItemRange(overscanRows: number): { startIndex: number; endIndex: number } {
  const viewportHeight = listViewportHeightPx(listViewport.value);
  if (groupedGridView.value) {
    return computeGridThumbRequestWindow({
      rows: primaryGridRows.value,
      scrollTop: primaryScrollTop.value,
      viewportHeight,
      overscanRows,
    });
  }
  const rowHeight = paneRowHeight(primaryGridGeometry.value);
  const heights = primaryVirtItems.value.map((item) => virtItemHeightPx(item, rowHeight));
  const win = computeVariableListVirtualWindow({
    heights,
    scrollTop: primaryScrollTop.value,
    viewportHeight,
    overscanItems: overscanRows,
  });
  return { startIndex: win.startIndex, endIndex: win.endIndex };
}

/** 分组主栏的缩略图视口同步：与 syncThumbRequestsForPane 同契约，条目按分组渲染序。 */
function syncGroupedThumbRequests(
  previousRetained: Set<string>,
): {
  paths: Set<string>;
  retained: Set<string>;
  entries: { path: string; kind?: string }[];
} {
  const items = primaryVirtItems.value;
  const win = groupedThumbItemRange(THUMB_REQUEST_OVERSCAN_ROWS);
  const keepWin = groupedThumbItemRange(THUMB_REQUEST_CANCEL_OVERSCAN_ROWS);
  const clampIndex = (index: number): number =>
    Math.min(Math.max(0, index), items.length);
  const entriesInRange = (start: number, end: number): { path: string; kind?: string }[] => {
    const list: { path: string; kind?: string }[] = [];
    for (let i = clampIndex(start); i < clampIndex(end); i += 1) {
      const item = items[i];
      if (item && item.kind === "entry") {
        list.push({ path: item.entry.path, kind: item.entry.kind });
      }
    }
    return list;
  };
  const nextEntries = entriesInRange(win.startIndex, win.endIndex);
  const retained = new Set(
    entriesInRange(keepWin.startIndex, keepWin.endIndex).map((entry) => entry.path),
  );
  const left = pathsLeavingWindow(previousRetained, retained);
  const size = effectiveIconSize.value;
  if (left.length) cancelShellIconRequests(left, size);
  probeThumbSync("primary", primaryScrollTop.value, win, keepWin, left.length, items.length, false);
  return {
    paths: new Set(nextEntries.map((entry) => entry.path)),
    retained,
    entries: nextEntries,
  };
}

function refreshViewportIconRequests() {
  // 每次同步前实测几何：滚动中若列数/行高因滚动条出现等变化，窗口立刻跟随。
  measurePaneGeometry(listRoot.value, primaryGridGeometry);
  measurePaneGeometry(secondaryListRoot.value, secondaryGridGeometry);
  const primary = isGrouped.value
    ? syncGroupedThumbRequests(primaryThumbRetainedPaths)
    : syncThumbRequestsForPane(
        "primary",
        visibleEntries.value,
        primaryScrollTop.value,
        listViewport.value,
        primaryThumbRetainedPaths,
        primaryGridGeometry.value,
      );
  const secondary = syncThumbRequestsForPane(
    "secondary",
    secondaryEntries.value,
    secondaryScrollTop.value,
    secondaryViewport.value,
    secondaryThumbRetainedPaths,
    secondaryGridGeometry.value,
  );
  primaryThumbPaths = primary.paths;
  secondaryThumbPaths = secondary.paths;
  primaryThumbRetainedPaths = primary.retained;
  secondaryThumbRetainedPaths = secondary.retained;
  // FIL-68：固定当前缩略图请求窗，LRU/字节预算淘汰时最后考虑，
  // 防止可见缩略图被新到结果挤掉后回落成占位图并反复震荡。
  setShellIconPinnedPaths([...primaryThumbPaths, ...secondaryThumbPaths]);
  // 主栏在前、副栏在后，合并为一次优先窗，避免后同步的一栏把第一屏挤到队尾。
  const combined = [...primary.entries, ...secondary.entries];
  // 视口高度未量到：只跑快通道，避免兜底大窗先吞内容缩略图。
  const viewportReady =
    listViewportHeightPx(listViewport.value) > 0 ||
    listViewportHeightPx(secondaryViewport.value) > 0;
  if (combined.length) {
    requestIconsFor(combined, true, {
      allowContentThumbnails: viewportReady && contentThumbnailsAllowed,
    });
  }
}

function scheduleViewportIconObservers() {
  if (iconRequestSyncTimer != null) return;
  iconRequestSyncTimer = requestAnimationFrame(() => {
    iconRequestSyncTimer = null;
    refreshViewportIconRequests();
  });
}

watch(
  [
    visibleEntries,
    secondaryEntries,
    navigatorViewMode,
    // 分组切换/折叠改变渲染序与几何，但不动 visibleEntries——必须单独监听，
    // 否则切分组后到下一次滚动前缩略图请求完全不重同步（2026-11-27 真机 bug）。
    navigatorGroupBy,
    navigatorGroupDirection,
    collapsedGroupKeys,
    listViewport,
    secondaryViewport,
  ],
  () => {
    scheduleViewportIconObservers();
  },
  { immediate: true },
);

/**
 * AIA-238 / AIA-269: debounce overlapping DOM focus + Tauri onFocusChanged.
 * Returning from Explorer often fires both; keep work to clipboard + re-list only
 * (view-mode / preview settings do not change on focus).
 */
let lastFocusRefreshAt = 0;
let unlistenWindowFocus: (() => void) | null = null;
const FOCUS_REFRESH_DEBOUNCE_MS = 400;

function onWindowFocus() {
  const now = Date.now();
  if (now - lastFocusRefreshAt < FOCUS_REFRESH_DEBOUNCE_MS) return;
  lastFocusRefreshAt = now;
  void refreshClipboardFromSystem();
  if (!listLoading.value) refreshActiveListing();
  if (dualPaneEnabled.value && !secondaryLoading.value && secondaryPath.value.trim()) {
    void navigateSecondary(secondaryPath.value);
  }
}

const LISTING_CHANGE_RETRY_MS = 400;
let listingWatchChannel: Channel<string> | null = null;
let listingWatchTimer: ReturnType<typeof setTimeout> | null = null;
const pendingListingChanges = new Set<string>();

function listingRefreshBlocked(): boolean {
  return Boolean(renamingPath.value || marquee.value);
}

function queueListingChange(path: string): void {
  markListingDirty(path);
  pendingListingChanges.add(normalizePathKey(path));
  scheduleListingFlush(listingRefreshBlocked() ? LISTING_CHANGE_RETRY_MS : 0);
}

function scheduleListingFlush(delay: number): void {
  if (listingWatchTimer != null) return;
  listingWatchTimer = setTimeout(() => {
    listingWatchTimer = null;
    void flushListingChanges();
  }, delay);
}

async function flushListingChanges(): Promise<void> {
  if (!pendingListingChanges.size) return;
  if (listingRefreshBlocked()) {
    scheduleListingFlush(LISTING_CHANGE_RETRY_MS);
    return;
  }
  const pending = new Set(pendingListingChanges);
  pendingListingChanges.clear();
  const primary = currentPath.value;
  const secondary = secondaryPath.value;
  if (pending.has(normalizePathKey(primary))) {
    if (listLoading.value) {
      pendingListingChanges.add(normalizePathKey(primary));
    } else {
      const changed = await refreshChangedListing("primary");
      // 子树变化不一定改当前目录 listing；穿透行和搜索结果仍要重取。
      if (changed || primaryDrill.enabled.value) void refreshDrill("primary");
      if (navigatorFilterQuery.value.trim()) scheduleFolderSearch("primary", primary);
      if (changed && !inSecondary.value) keepVisibleSelection();
    }
  }
  if (dualPaneEnabled.value && pending.has(normalizePathKey(secondary))) {
    if (secondaryLoading.value) {
      pendingListingChanges.add(normalizePathKey(secondary));
    } else {
      const changed = await refreshChangedListing("secondary");
      if (changed || secondaryDrill.enabled.value) void refreshDrill("secondary");
      if (navigatorFilterQuery.value.trim()) scheduleFolderSearch("secondary", secondary);
      if (changed && inSecondary.value) keepVisibleSelection();
    }
  }
  if (pendingListingChanges.size) scheduleListingFlush(LISTING_CHANGE_RETRY_MS);
}

/** 外部刷新后只去掉已消失的选中项，仍在列表中的选择和滚动保持不动。 */
function keepVisibleSelection(): void {
  const kept = selectionInPane(activeOrderedPaths.value, selectedPaths.value);
  if (kept.length === selectedPaths.value.length) return;
  if (kept.length) setSelection(kept);
  else clearSelection();
}

async function watchVisibleListings(paths: string[], recursive = false): Promise<void> {
  try {
    const channel = new Channel<string>();
    channel.onmessage = (path) => {
      if (listingWatchChannel !== channel) return;
      queueListingChange(path);
    };
    listingWatchChannel = channel;
    await invoke("navigator_watch_listings", { paths, recursive, onChange: channel });
  } catch {
    /* 命令未注册或非 Windows：继续用焦点刷新和 F5 */
  }
}

function visibleListingPaths(): string[] {
  return visibleWatchPaths(
    currentPath.value,
    dualPaneEnabled.value ? secondaryPath.value : "",
  );
}

function listingWatchRecursive(): boolean {
  return listingWatchNeedsSubtree(
    primaryDrill.enabled.value,
    dualPaneEnabled.value && secondaryDrill.enabled.value,
    navigatorFilterQuery.value,
  );
}

function syncListingWatch(): void {
  void watchVisibleListings(visibleListingPaths(), listingWatchRecursive());
}

/** 回到文件页或监视刚挂上时，按当前画面再对一次账。 */
function reconcileVisibleListings(): void {
  const primary = currentPath.value.trim();
  if (primary) queueListingChange(primary);
  const secondary = secondaryPath.value.trim();
  if (dualPaneEnabled.value && secondary) queueListingChange(secondary);
}

watch(
  [
    currentPath,
    secondaryPath,
    dualPaneEnabled,
    () => primaryDrill.enabled.value,
    () => secondaryDrill.enabled.value,
    navigatorFilterQuery,
  ],
  () => {
    syncListingWatch();
  },
);

/** KeepAlive 保活时 onUnmounted 不跑；进出页面时挂/卸文件快捷键，避免抢走其它页的 Ctrl+C。 */
onActivated(() => {
  registerNavFileShortcuts();
  syncListingWatch();
  reconcileVisibleListings();
});

onDeactivated(() => {
  unregisterNavFileShortcuts();
  void watchVisibleListings([]);
});

onMounted(() => {
  window.addEventListener("mousemove", onMarqueeMove);
  window.addEventListener("mouseup", onMarqueeEnd);
  window.addEventListener("focus", onWindowFocus);
  // 设置页改列表密度（standard ↔ compact）通过 <html> dataset 非响应式生效，
  // 不触发任何监听 ref；订阅其变化以便在 CSS 行高骤缩后重测几何 + 回读两栏 scrollTop。
  stopListDensityListener?.();
  stopListDensityListener = onListDensityChange(() => {
    void resyncListScrollAfterGeometryChange();
  });
  syncListingWatch();
  // Tauri: returning from Explorer often skips DOM focus; listen to OS focus.
  void getCurrentWindow()
    .onFocusChanged(({ payload: focused }) => {
      // Losing OS focus only means the user looked elsewhere (or clicked the
      // preview window itself) — it must never end the preview session. The
      // session ends only when the preview window is actually closed.
      if (focused) {
        onWindowFocus();
      }
    })
    .then((unlisten) => {
      unlistenWindowFocus = unlisten;
    })
    .catch(() => {
      /* non-Tauri / permission — DOM focus still covers browser/dev */
    });
  // Critical: OpenState + listing first. Preview/viewMode already sync-applied
  // from main.ts settings hydrate (viewMode) or default until after-paint.
  startupMark("navigator:bootstrap_start");
  void (async () => {
    await bootstrapNavigatorOpenState();
    startupMark("navigator:open_state_ready");
    if (
      currentPath.value &&
      !isGuidePath(currentPath.value) &&
      !listing.value &&
      !listError.value &&
      !listLoading.value
    ) {
      await navigateTo(currentPath.value, { syncOpenState: false });
    }
  })();
  scheduleAfterPaint(() => {
    void refreshPreviewSetting();
    void loadNavigatorViewMode();
  });
  scheduleIdle(() => {
    void loadNewFileTemplates();
    void loadFavoritesOsHookStatus().catch(() => undefined);
  }, 3000);
});

onUnmounted(() => {
  clearPendingNameRename();
  clearColResizeTipTimers();
  disarmRenameOutsideListener();
  resetThumbRequestWindows();
  resetContentThumbScrollGate();
  if (iconRequestSyncTimer != null) {
    cancelAnimationFrame(iconRequestSyncTimer);
    iconRequestSyncTimer = null;
  }
  clearShellIconQueue();
  listSizeObserver?.disconnect();
  listSizeObserver = null;
  secondarySizeObserver?.disconnect();
  secondarySizeObserver = null;
  stopListDensityListener?.();
  stopListDensityListener = null;
  unregisterNavFileShortcuts();
  window.removeEventListener("mousemove", onMarqueeMove);
  window.removeEventListener("mouseup", onMarqueeEnd);
  window.removeEventListener("focus", onWindowFocus);
  if (listingWatchTimer != null) {
    clearTimeout(listingWatchTimer);
    listingWatchTimer = null;
  }
  pendingListingChanges.clear();
  void watchVisibleListings([]);
  listingWatchChannel = null;
  if (unlistenWindowFocus) {
    unlistenWindowFocus();
    unlistenWindowFocus = null;
  }
});

watch(currentPath, () => {
  // AIA-278: abandon prior-folder thumb IPC before the new listing paints.
  resetContentThumbScrollGate();
  clearShellIconQueue();
  if (renamingPane.value === "primary" && renamingPath.value) cancelInlineRename();
});

watch(secondaryPath, (next, prev) => {
  if (next === prev) return;
  if (renamingPane.value === "secondary" && renamingPath.value) cancelInlineRename();
  if (inSecondary.value) typeAheadState = resetTypeAhead();
  resetContentThumbScrollGate();
  clearShellIconQueue();
});

watch(navigatorViewMode, () => {
  // Size-keyed cache; drop prior-size queue so scroll does not wait on stale work.
  resetContentThumbScrollGate();
  clearShellIconQueue();
  // 实测几何按视图模式而异：重置后首帧回退估算，下一帧 rAF 重新实测。
  primaryGridGeometry.value = { columns: 0, rowHeight: 0 };
  secondaryGridGeometry.value = { columns: 0, rowHeight: 0 };
});

function formatSize(entry: NavigatorEntry): string {
  if (entry.kind === "dir") return "—";
  if (entry.size < 1024) return `${entry.size} B`;
  if (entry.size < 1024 * 1024) return `${(entry.size / 1024).toFixed(1)} KB`;
  if (entry.size < 1024 * 1024 * 1024) return `${(entry.size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(entry.size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** AIA-269: reuse one formatter — toLocaleString-per-row was costly on large details lists. */
let modifiedDateFormatter: Intl.DateTimeFormat | null = null;
function formatModified(entry: NavigatorEntry): string {
  const ms = entry.modifiedMs;
  if (ms == null || !Number.isFinite(ms)) return "—";
  try {
    if (!modifiedDateFormatter) {
      modifiedDateFormatter = new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return modifiedDateFormatter.format(ms);
  } catch {
    return "—";
  }
}

/** Native hover tip (Win Explorer–like): full name first, then kind + size (files) + locale modified time. */
function entryHoverTitle(entry: NavigatorEntry): string {
  const lines: string[] = [
    entry.name,
    entry.kind === "dir" ? t("navigator.folder") : t("navigator.file"),
  ];
  // Folders: omit size (no listing child-count field today). Files: human size.
  if (entry.kind !== "dir") {
    lines.push(`${t("navigator.colSize")}: ${formatSize(entry)}`);
  }
  const modified = formatModified(entry);
  if (modified !== "—") {
    lines.push(`${t("navigator.colModified")}: ${modified}`);
  }
  return lines.join("\n");
}

/** F34: Details 视图用 role=grid，排序列头需 aria-sort 暴露当前排序方向。 */
function ariaSortFor(
  column: "name" | "size" | "modified" | "type",
): "ascending" | "descending" | "none" {
  if (sortColumn.value !== column) return "none";
  return sortDirection.value === "asc" ? "ascending" : "descending";
}
function sortIndicator(column: "name" | "size" | "modified" | "type"): string {
  if (sortColumn.value !== column) return "";
  return sortDirection.value === "asc" ? " ▲" : " ▼";
}

const columnWidths = ref<DetailsColumnWidths>({ ...DEFAULT_DETAILS_COLUMN_WIDTHS });
const detailsGridStyle = computed(() => ({
  gridTemplateColumns: detailsGridTemplate(
    detailsColumnWidthOverrides.value ?? columnWidths.value,
    visibleDetailsColumns.value,
  ),
}));

/** Grid column of a Details column (1-based); hidden columns get 0. */
function detailsGridIndex(id: DetailsColumnId): number {
  if (!detailsColumnVisible(id)) return 0;
  return detailsColumnGridIndex(id);
}

const typeLabels = computed(() => ({
  folder: t("navigator.typeFolder"),
  file: t("navigator.typeFile"),
  shortcut: t("navigator.typeShortcut"),
  typedFile: (ext: string) => t("navigator.typeFileExt", { ext }),
  nameOther: t("navigator.groupNameOther"),
  sizeEmpty: t("navigator.groupSizeEmpty"),
  sizeTiny: t("navigator.groupSizeTiny"),
  sizeSmall: t("navigator.groupSizeSmall"),
  sizeMedium: t("navigator.groupSizeMedium"),
  sizeLarge: t("navigator.groupSizeLarge"),
  sizeHuge: t("navigator.groupSizeHuge"),
  sizeUnspecified: t("navigator.groupSizeUnspecified"),
  dateUnknown: t("navigator.groupDateUnknown"),
  dateToday: t("navigator.groupDateToday"),
  dateYesterday: t("navigator.groupDateYesterday"),
  dateThisWeek: t("navigator.groupDateThisWeek"),
  dateLastWeek: t("navigator.groupDateLastWeek"),
  dateEarlier: t("navigator.groupDateEarlier"),
}));

function formatEntryType(entry: NavigatorEntry): string {
  return entryTypeLabel(entry.kind, entry.name, typeLabels.value);
}

let columnResize: {
  column: DetailsColumnId;
  startX: number;
  widths: DetailsColumnWidths;
} | null = null;

/* D3: safe-anchor tooltip for the column separator (does not use tip quota). */
const COL_RESIZE_TIP_DWELL_MS = 400;
const COL_RESIZE_TIP_LEAVE_MS = 500;
const colResizeTip = ref<{ left: number; top: number } | null>(null);
let colResizeTipShowTimer: ReturnType<typeof setTimeout> | null = null;
let colResizeTipHideTimer: ReturnType<typeof setTimeout> | null = null;

function clearColResizeTipTimers() {
  if (colResizeTipShowTimer) {
    clearTimeout(colResizeTipShowTimer);
    colResizeTipShowTimer = null;
  }
  if (colResizeTipHideTimer) {
    clearTimeout(colResizeTipHideTimer);
    colResizeTipHideTimer = null;
  }
}

function hideColResizeTip() {
  clearColResizeTipTimers();
  colResizeTip.value = null;
}

function onColResizerEnter(event: PointerEvent) {
  if (columnResize || colResizeTip.value) return;
  if (isTipCapabilityLearned("col.resize")) return;
  if (colResizeTipHideTimer) {
    clearTimeout(colResizeTipHideTimer);
    colResizeTipHideTimer = null;
  }
  const target = event.currentTarget;
  if (colResizeTipShowTimer) clearTimeout(colResizeTipShowTimer);
  colResizeTipShowTimer = setTimeout(() => {
    colResizeTipShowTimer = null;
    if (columnResize || isTipCapabilityLearned("col.resize")) return;
    if (!(target instanceof HTMLElement) || !target.isConnected) return;
    const rect = target.getBoundingClientRect();
    const width = 132;
    const height = 32;
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - width / 2),
      Math.max(8, window.innerWidth - width - 8),
    );
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - height - 6);
    }
    colResizeTip.value = { left, top };
  }, COL_RESIZE_TIP_DWELL_MS);
}

function onColResizerLeave() {
  if (colResizeTipShowTimer) {
    clearTimeout(colResizeTipShowTimer);
    colResizeTipShowTimer = null;
  }
  if (!colResizeTip.value) return;
  if (colResizeTipHideTimer) clearTimeout(colResizeTipHideTimer);
  colResizeTipHideTimer = setTimeout(() => {
    colResizeTipHideTimer = null;
    colResizeTip.value = null;
  }, COL_RESIZE_TIP_LEAVE_MS);
}

function onColumnResizeStart(event: PointerEvent, column: DetailsColumnId) {
  event.preventDefault();
  event.stopPropagation();
  hideColResizeTip();
  columnResize = {
    column,
    startX: event.clientX,
    widths: { ...columnWidths.value },
  };
  const target = event.currentTarget;
  if (target instanceof HTMLElement) {
    target.setPointerCapture(event.pointerId);
  }
  window.addEventListener("pointermove", onColumnResizeMove);
  window.addEventListener("pointerup", onColumnResizeEnd);
}

function onColumnResizeMove(event: PointerEvent) {
  if (!columnResize) return;
  const delta = event.clientX - columnResize.startX;
  columnWidths.value = resizeColumnWidth(
    columnResize.widths,
    columnResize.column,
    delta,
  );
}

function onColumnResizeEnd() {
  const finished = columnResize;
  columnResize = null;
  window.removeEventListener("pointermove", onColumnResizeMove);
  window.removeEventListener("pointerup", onColumnResizeEnd);
  if (
    finished &&
    columnWidths.value[finished.column] !== finished.widths[finished.column]
  ) {
    recordColResizeDone();
  }
}

const iconPixelSize = computed(() => effectiveIconSize.value);

/**
 * 图标/平铺为 CSS grid：用 padding 承担窗口化前后偏移。
 * grid 内再插 virt-spacer 会挤乱行高，大目录缩略图会被压成细条。
 *
 * FIL-71：这段 padding 必须挂在 .list__canvas，不能挂在滚动容器 .list 上。
 * .list 是 flex:1 / min-height:0 的受限高元素，超大 padding-bottom 无法被
 * 压缩（border-box 也会被撑到 padding 之和），会让 main.content 冒出外层
 * 滚动条；ResizeObserver 又读到被撑高的 clientHeight，窗口重算后 padding
 * 缩小、容器恢复……形成「外层滚动条出现/消失」的往返震荡。
 */
/**
 * 窗口化偏移的承载方式。
 *
 * `groupedFlat` = 该窗格是否处于「分组 + 纵向流」：那种形态用 flex spacer
 * 承担偏移；其余（图标/平铺网格）用内层 canvas 的 padding（FIL-71：grid 内
 * 插 spacer 会把缩略图压成细条）。
 */
function gridVirtualPaddingStyle(
  win: ListVirtualWindow,
  groupedFlat: boolean,
): Record<string, string> {
  if (!win.active) return {};
  if (!(isIconView.value || isTilesView.value)) return {};
  if (groupedFlat) return {};
  return {
    paddingTop: `calc(var(--fluent-space-sm, 8px) + ${win.offsetBeforePx}px)`,
    paddingBottom: `calc(var(--fluent-space-sm, 8px) + ${win.offsetAfterPx}px)`,
  };
}

function usesVirtSpacers(win: ListVirtualWindow): boolean {
  if (!win.active) return false;
  if (isIconView.value || isTilesView.value) {
    // 图标/平铺视图的偏移挂在内层 canvas 的 padding 上（FIL-71）。
    return false;
  }
  return true;
}

/** Reserve shell-icon slot at the active view size (AIA-267). */
const primaryListStyle = computed(() => ({
  "--nav-icon-size": iconSlotCssSize(navigatorViewMode.value),
  "--nav-icon-caption-extra": `${ICON_CAPTION_EXTRA_PX}px`,
  // 分组网格的显式列数：必须与虚拟化算块高时用的列数一致。
  "--group-cols": String(groupedGridColumns.value),
}));

const secondaryListStyle = computed(() => ({
  "--nav-icon-size": iconSlotCssSize(navigatorViewMode.value),
  "--nav-icon-caption-extra": `${ICON_CAPTION_EXTRA_PX}px`,
}));

// 窗口化偏移只作用于内层 canvas，.list 自身的高度不再随内容变化（FIL-71）。
// 副窗格永远平铺（不分组），不受全局分组开关影响。
const primaryCanvasStyle = computed(() =>
  gridVirtualPaddingStyle(
    primaryVirtual.value,
    isGrouped.value && !groupedGridView.value,
  ),
);
const secondaryCanvasStyle = computed(() =>
  gridVirtualPaddingStyle(secondaryVirtual.value, false),
);

const showPrimaryVirtSpacers = computed(() => usesVirtSpacers(primaryVirtual.value));
const showSecondaryVirtSpacers = computed(() => usesVirtSpacers(secondaryVirtual.value));

const showListPlaceholders = computed(
  () => listLoading.value && visibleEntries.value.length === 0,
);
const showSecondaryPlaceholders = computed(
  () => secondaryLoading.value && secondaryEntries.value.length === 0,
);
const placeholderCount = computed(() =>
  estimatePlaceholderCount(
    navigatorViewMode.value,
    listViewport.value.w,
    listViewport.value.h,
  ),
);
const secondaryPlaceholderCount = computed(() =>
  estimatePlaceholderCount(
    navigatorViewMode.value,
    secondaryViewport.value.w,
    secondaryViewport.value.h,
  ),
);
const placeholderIndices = computed(() =>
  Array.from({ length: placeholderCount.value }, (_, i) => i),
);
const secondaryPlaceholderIndices = computed(() =>
  Array.from({ length: secondaryPlaceholderCount.value }, (_, i) => i),
);

function syncListViewport(
  el: HTMLElement | null,
  target: typeof listViewport,
  geom: typeof primaryGridGeometry,
  scrollTopRef: typeof primaryScrollTop,
): void {
  if (!el) {
    target.value = { w: 0, h: 0 };
    measurePaneGeometry(null, geom);
    return;
  }
  target.value = { w: el.clientWidth, h: el.clientHeight };
  const prev = geom.value;
  measurePaneGeometry(el, geom);
  // 预览/详情面板开合、双栏切换会缩窄容器并改网格列数，内容总高随之骤缩；
  // 几何变化时读回浏览器已 clamp 的 scrollTop，避免残留深度让窗口错位。
  if (geom.value.columns !== prev.columns || geom.value.rowHeight !== prev.rowHeight) {
    scrollTopRef.value = el.scrollTop;
  }
}

function bindListSizeObserver(
  el: HTMLElement | null,
  previous: ResizeObserver | null,
  target: typeof listViewport,
  geom: typeof primaryGridGeometry,
  scrollTopRef: typeof primaryScrollTop,
): ResizeObserver | null {
  previous?.disconnect();
  syncListViewport(el, target, geom, scrollTopRef);
  if (!el || typeof ResizeObserver === "undefined") return null;
  const observer = new ResizeObserver(() =>
    syncListViewport(el, target, geom, scrollTopRef),
  );
  observer.observe(el);
  return observer;
}

watch([listRoot, secondaryListRoot], () => {
  listSizeObserver = bindListSizeObserver(
    listRoot.value,
    listSizeObserver,
    listViewport,
    primaryGridGeometry,
    primaryScrollTop,
  );
  secondarySizeObserver = bindListSizeObserver(
    secondaryListRoot.value,
    secondarySizeObserver,
    secondaryViewport,
    secondaryGridGeometry,
    secondaryScrollTop,
  );
});

async function restoreSelection() {
  const paths = selectionPaths();
  if (!paths.length) return;
  try {
    const result = await restoreRecyclePaths(paths);
    if (!result.ok) {
      onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"), "error");
      return;
    }
    if (!result.paths.length) {
      // 条目已不在回收站（被还原/清空）：静默刷新即可。
      await refreshListing();
      return;
    }
    onNotice(t("recycleBin.restored", { count: result.paths.length }));
    clearSelection();
    await refreshListing();
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err), "error");
  }
}

function onActivate(entry: NavigatorEntry) {
  clearPendingNameRename();
  if (renamingPath.value) cancelInlineRename();
  if (isRecyclePath(currentPath.value)) {
    selectOnly(entry.path);
    void restoreSelection();
    return;
  }
  // ADR 0031: activating a subfolder in drill-through mode is a jump inside
  // the tree — the root stays, the list stays the whole tree, and the target
  // row is highlighted and scrolled into view.
  if (entry.kind === "dir" && primaryDrill.enabled.value) {
    const target = linkTargetForEntry(entry) ?? entry.path;
    selectOnly(entry.path);
    void navigateTo(target)
      .then(() => {
        scrollSelectionIntoView(entry.path);
      })
      .catch((err) => {
        toastError(err instanceof Error ? err.message : String(err));
      });
    return;
  }
  // Primary list always uses openEntry; secondary pane has its own handler.
  void openEntry(entry).catch((err) => {
    toastError(err instanceof Error ? err.message : String(err));
  });
}

function onActivateSecondary(entry: NavigatorEntry) {
  setActivePane("secondary");
  clearPendingNameRename();
  if (renamingPath.value) cancelInlineRename();
  // Links navigate into their target directory in both panes.
  const target = linkTargetForEntry(entry);
  if (target) {
    void navigateSecondary(target);
    return;
  }
  // ADR 0031: the secondary pane jumps inside the tree the same way.
  if (entry.kind === "dir" && secondaryDrill.enabled.value) {
    selectOnly(entry.path);
    void navigateSecondary(entry.path).then(() => {
      scrollSelectionIntoView(entry.path);
    });
    return;
  }
  if (entry.kind === "dir") {
    void navigateSecondary(entry.path);
    return;
  }
  void openEntry(entry).catch((err) => {
    toastError(err instanceof Error ? err.message : String(err));
  });
}

function focusEntryRow(path: string) {
  const root = inSecondary.value ? secondaryListRoot.value : listRoot.value;
  if (!root) return;
  const row = root.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(path)}"]`);
  row?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** AIA-232: Ctrl+wheel zooms icon size (Explorer-like). */
function onListWheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return;
  if (isGuidePath(activePath.value)) return;
  event.preventDefault();
  if (event.deltaY === 0) return;
  const direction: 1 | -1 = event.deltaY < 0 ? 1 : -1;
  const next = nudgeIconViewMode(navigatorViewMode.value, direction);
  if (next === navigatorViewMode.value) return;
  void setNavigatorViewMode(next);
}

/**
 * 分组网格里某个虚拟项所在行的顶部像素（组头行独占行、组内按列流动）。
 * 与 `buildGridRows` 的行高口径一致，滚动定位才不会漂。
 */
function groupedGridRowTop(itemIndex: number): number {
  let top = 0;
  for (const row of primaryGridRows.value) {
    if (itemIndex >= row.startItem && itemIndex < row.endItem) return top;
    top += row.height;
  }
  return top;
}

/**
 * 键入定位命中远项：先按几何把目标行滚入虚拟窗口，待行挂载后再聚焦。
 * `focusEntryRow` 依赖 DOM 中已挂载目标行，虚拟列表 > 阈值时需先设 scrollTop
 * 触发 primaryVirtual 重算，再用有界 rAF 重试聚焦（参考 scrollSelectionIntoView）。
 */
function revealTypeAheadRow(index: number, path: string): void {
  const pane = activePane.value;
  const root = inSecondary.value ? secondaryListRoot.value : listRoot.value;
  if (!root) return;
  const geometry = inSecondary.value ? secondaryGridGeometry.value : primaryGridGeometry.value;
  const viewport = inSecondary.value ? secondaryViewport.value : listViewport.value;
  const mode = navigatorViewMode.value;
  const columnCount = isIconView.value
    ? paneColumns(viewport.w, geometry)
    : 1;
  const rowHeight = paneRowHeight(geometry);

  let targetTop: number;
  if (!inSecondary.value && isGrouped.value) {
    // 分组视图 virt item 含组头：先按 path 找到展平后的真实索引。
    const virtIndex = primaryVirtItems.value.findIndex(
      (item) => item.kind === "entry" && item.entry.path === path,
    );
    const flatIndex = virtIndex < 0 ? index : virtIndex;
    if (groupedGridView.value) {
      // 分组网格：行级坐标（组头独占行、组内按列流动）。
      targetTop = groupedGridRowTop(flatIndex);
    } else if (!isIconView.value && mode !== "tiles") {
      // 纵向列表：组头变高，用变高前缀和（对齐 computeVariableListVirtualWindow）。
      const heights = primaryVirtItems.value.map((item) =>
        virtItemHeightPx(item, rowHeight),
      );
      targetTop = scrollTopForVirtIndex(heights, flatIndex);
    } else {
      // 分组图标/平铺：flatten 后定高单列窗口（对齐 list--virt-flat）。
      targetTop = scrollTopForIndex({
        index: flatIndex,
        columns: 1,
        mode: "list",
        rowHeight,
      });
    }
  } else {
    targetTop = scrollTopForIndex({
      index,
      columns: columnCount,
      mode,
      rowHeight,
    });
  }

  root.scrollTop = Math.max(0, targetTop);
  let attempts = 10;
  const tryFocus = () => {
    if (activePane.value !== pane || !isSelected(path)) return;
    const row = root.querySelector<HTMLElement>(
      `[data-entry-path="${CSS.escape(path)}"]`,
    );
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    if (attempts > 1) {
      attempts -= 1;
      requestAnimationFrame(tryFocus);
    }
  };
  void nextTick(() => requestAnimationFrame(tryFocus));
}

/**
 * 键入定位：单个字母/数字字符 → 累积缓冲 → 前缀匹配 → 选中并滚动到命中项。
 * IME 组字期（isComposing / keyCode 229 / Process / Unidentified）一律忽略，
 * 避免拼音/假名上屏前的字母被当作定位键。
 */
function onTypeAheadKey(event: KeyboardEvent): boolean {
  // IME 组字期放过（WebView2 对非编辑元素可能只送 229，无 composition 事件）。
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Unidentified"
  ) {
    return false;
  }
  const key = event.key;
  // 单码点、字母或数字；空格与反引号有裸键快捷键，排除。
  const points = Array.from(key);
  if (points.length !== 1 || !/[\p{L}\p{N}]/u.test(key)) return false;
  if (key === " " || key === "`") return false;

  const entries = activeEntries.value;
  if (!entries.length) return false;

  const now =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  typeAheadState = feedChar(typeAheadState, key, now);
  const names = entries.map((entry) => entry.name);
  const primaryIndex = primarySelectionIndex(
    activeOrderedPaths.value,
    selectedPaths.value,
    selectionAnchor.value,
  );
  const matched = findTypeAheadMatch({
    names,
    buffer: typeAheadState.buffer,
    fromIndex: typeAheadState.cycle
      ? typeAheadState.lastMatchedIndex
      : primaryIndex,
    collator: TYPE_AHEAD_COLLATOR,
    cycle: typeAheadState.cycle,
  });
  if (matched < 0) return false;

  const path = activeOrderedPaths.value[matched];
  if (!path) return false;
  selectOnly(path);
  typeAheadState = { ...typeAheadState, lastMatchedIndex: matched };
  event.preventDefault();
  event.stopPropagation();
  revealTypeAheadRow(matched, path);
  return true;
}

function onListKeyDown(event: KeyboardEvent) {
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  if (isEditableTarget(event.target)) return;
  if (event.key === "Enter") {
    activateSelectionFromContainer(event, activePane.value);
    return;
  }
  // SEL-010: Esc 三层 — rename inline（重命名输入框自行拦截，优先级最高）
  // → 有选中清空选中（消费）→ 无选中不消费（交给全局）。键入缓冲始终重置。
  if (event.key === "Escape") {
    typeAheadState = resetTypeAhead();
    if (escSemantics(false, selectedPaths.value.length) === "clear-selection") {
      clearSelection();
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const direction = arrowDirectionFromKey(event.key);
  if (!direction) {
    onTypeAheadKey(event);
    return;
  }
  typeAheadState = resetTypeAhead();
  const moved = !inSecondary.value && groupedGridView.value
    ? moveSelectionInGroupedGrid(direction, event.shiftKey)
    : moveSelectionByArrow(
        activeOrderedPaths.value,
        direction,
        isIconView.value
          ? inSecondary.value
            ? paneColumns(secondaryViewport.value.w, secondaryGridGeometry.value)
            : paneColumns(listViewport.value.w, primaryGridGeometry.value)
          : 1,
        event.shiftKey,
        {
          selectedPaths: selectedPaths.value,
          selectionAnchor: selectionAnchor.value,
        },
      );
  if (!moved) return;
  selectedPaths.value = moved.state.selectedPaths;
  selectionAnchor.value = moved.state.selectionAnchor;
  event.preventDefault();
  event.stopPropagation();
  void nextTick(() => focusEntryRow(moved.path));
}

/**
 * 选中后回车打开：焦点不在行上（框选、任务中心/外部跳转定位后焦点仍在
 * 列表容器或画布）时，列表容器兜底响应 Enter，激活当前主选中项——
 * 与行内 `@keydown.enter` → onActivate 同语义。
 * 行、组头、列头等自身已处理 Enter 的目标不在此兜底（closest 排除），
 * 避免双激活；无选中不消费，交给全局快捷键层。
 */
function activateSelectionFromContainer(
  event: KeyboardEvent,
  pane: "primary" | "secondary",
): void {
  const target = event.target as Element | null;
  if (
    target?.closest(
      "[data-entry-path], button, a, input, textarea, select, [contenteditable='true']",
    )
  ) {
    return;
  }
  const path = enterActivatePath(
    activeOrderedPaths.value,
    selectedPaths.value,
    selectionAnchor.value,
  );
  if (!path) return;
  const entry = findVisibleEntry(path);
  if (!entry) return;
  event.preventDefault();
  event.stopPropagation();
  if (pane === "secondary") {
    onActivateSecondary(entry);
  } else {
    onActivate(entry);
  }
}

/** 副栏容器级 Enter：与主栏同语义，激活副栏内的主选中项。 */
function onSecondaryListKeyDown(event: KeyboardEvent) {
  onListKeyDown(event);
}

/**
 * 分组网格里的方向键移动：按视觉行列走，不按「条目序号 ÷ 列数」——
 * 组的条目数通常不是列数的整数倍，后者跨组就会错位。
 */
function moveSelectionInGroupedGrid(
  direction: "up" | "down" | "left" | "right",
  extend: boolean,
): { path: string; state: ArrowSelectionState } | null {
  const paths = orderedPaths.value;
  if (!paths.length) return null;
  const anchor =
    selectionAnchor.value && paths.includes(selectionAnchor.value)
      ? selectionAnchor.value
      : null;
  const current =
    primarySelectionIndex(paths, selectedPaths.value, selectionAnchor.value);
  const from = current >= 0 ? paths[current]! : paths[0]!;
  const next = nextGroupedGridPath(primaryGridLayout.value, from, direction);
  if (!next) return null;
  if (extend) {
    const anchorPath = anchor ?? from;
    return {
      path: next,
      state: {
        selectedPaths: selectionRangePaths(paths, anchorPath, next),
        selectionAnchor: anchorPath,
      },
    };
  }
  return {
    path: next,
    state: { selectedPaths: [next], selectionAnchor: next },
  };
}

/**
 * AIA-280：mousedown 仍不 preventDefault（以免误伤其它指针手势）。
 * FIL-45：按下即登记出站路径，供宿主在 SM_CXDRAG 阈值直启 OLE（早于 dragstart）；
 * 禁止在此 focus()/setFocus；选中与行焦点在 `@click`（mouse-up）完成。
 */
function onRowMouseDown(event: MouseEvent, entry: NavigatorEntry) {
  if (event.button !== 0) return;
  const paths = isSelected(entry.path) ? selectionPaths() : [entry.path];
  armOutboundPathsForPress(paths);
}

function onRowClick(event: MouseEvent, entry: NavigatorEntry) {
  // 单击无拖势：清掉按下时登记的出站路径。
  clearOutboundPathsForPress();
  // 框选拖动手势结束后的合成 click 不得改写多选结果。
  if (consumeMarqueeClickGuard()) return;
  // 改名会话占有焦点：框外 pointerdown 已先提交并清空 renamingPath；
  // 拖选文字后在框外松开触发的 click 仍带着 renamingPath，忽略以免抢焦点。
  if (renamingPath.value) return;
  // Clicking away from a pending name-rename (or another row) cancels the delay.
  if (pendingNameRenamePath && pendingNameRenamePath !== entry.path) {
    clearPendingNameRename();
  }
  // Mouse-up without a completed drag — finalize selection (click path).
  if (event.shiftKey) {
    clearPendingNameRename();
    selectRange(activeOrderedPaths.value, selectionAnchor.value, entry.path);
    focusEntryRow(entry.path);
    recordMultiSelectCombo(selectionPaths().length);
    return;
  }
  if (event.ctrlKey || event.metaKey) {
    clearPendingNameRename();
    toggleInSelection(entry.path);
    focusEntryRow(entry.path);
    recordMultiSelectCombo(selectionPaths().length);
    return;
  }
  selectOnly(entry.path);
  focusEntryRow(entry.path);
}

function onContextMenu(event: MouseEvent, entry: NavigatorEntry) {
  event.preventDefault();
  event.stopPropagation();
  if (!isSelected(entry.path)) {
    selectOnly(entry.path);
  }
  openFolderMenu(entry, event.clientX, event.clientY);
}

function openFolderMenu(
  entry: NavigatorEntry,
  x: number,
  y: number,
  /** 新建/粘贴的目标目录（空白区菜单 = 该文件夹自身）。 */
  baseDir?: string | null,
) {
  menuEntry.value = entry;
  menuEmpty.value = false;
  menuBaseDir.value = baseDir ?? null;
  menuX.value = x;
  menuY.value = y;
  menuOpen.value = true;
}

function onListContextMenu(event: MouseEvent) {
  // 空白区域：展示当前文件夹自身的右键菜单（与右键该文件夹所在行一致）。
  // 行内右键已 stopPropagation，能冒泡到这里的都是背景（滚动容器 / 虚拟
  // canvas / 占位 spacer）；仅详细信息视图的列头保持中性。
  const target = event.target as Element | null;
  if (target?.closest(".list-header")) return;
  event.preventDefault();
  const path = currentPath.value;
  if (!path || isGuidePath(path)) return;
  openFolderMenu(dirEntryFromPath(path), event.clientX, event.clientY, path);
}

function onSecondaryListContextMenu(event: MouseEvent) {
  // 副栏空白区：同样展示副栏文件夹自身的右键菜单。
  const target = event.target as Element | null;
  if (target?.closest(".list-header")) return;
  event.preventDefault();
  const path = secondaryPath.value;
  if (!path || isGuidePath(path)) return;
  openFolderMenu(dirEntryFromPath(path), event.clientX, event.clientY, path);
}

function closeMenu() {
  menuOpen.value = false;
  menuEmpty.value = false;
  menuBaseDir.value = null;
}

watch(folderContextMenuRequest, (req) => {
  if (!req) return;
  openFolderMenu(req.entry, req.x, req.y);
});

// Toolbar "view settings" button (shell) → open the properties panel on the
// current folder and reveal its view-config section.
watch(propertiesRequest, (req) => {
  if (!req) return;
  revealPropertiesSection(req.path, req.section, req.seq);
});

function onNotice(
  message: string,
  kind: "success" | "error" = "success",
  undoable = false,
) {
  if (kind === "error") {
    toastError(message);
    return;
  }
  if (undoable) {
    toastSuccessAction(message, {
      label: t("contextMenu.undoAction"),
      run: () => {
        void shortcutUndo();
      },
    });
    return;
  }
  toastSuccess(message);
}

async function refreshListing(options?: {
  invalidateEntryPaths?: string[];
  invalidateDirs?: string[];
}) {
  // FIL-61：统一 mutation 钩子（作废相关缓存 + bypass 重列）。
  await afterFileMutation({
    invalidateEntryPaths: options?.invalidateEntryPaths,
    invalidateDirs: options?.invalidateDirs,
    includeSecondary: dualPaneEnabled.value,
  });
}

function primaryEntry(): NavigatorEntry | null {
  return findVisibleEntry(selectionPaths()[0] ?? null);
}

function selectionPaths(): string[] {
  return selectionInPane(activeOrderedPaths.value, selectedPaths.value);
}

async function shortcutCopy() {
  const paths = selectionPaths();
  if (!paths.length) return;
  setClipboard(paths, "copy");
  onNotice(t("contextMenu.copied"));
}

async function shortcutCut() {
  const paths = selectionPaths();
  if (!paths.length) return;
  setClipboard(paths, "cut");
  onNotice(t("contextMenu.cutDone"));
}

async function shortcutPaste() {
  const pane = activePane.value;
  const dir = activePath.value;
  if (!dir || isGuidePath(dir)) return;
  try {
    // CLIP-101/102/104: a single selected folder → paste into it; a single selected file →
    // its parent; mixed / no single container → the current dir.
    // ADR 0031: in drill-through mode every paste lands in the drill root — a
    // selected row in a flattened list is not a write target.
    const pasteTarget = activeDrill.value.enabled.value
      ? drillTargetPath(pane, dir)
      : resolvePasteTarget(
          selectedEntries(activeEntries.value).map((entry) => ({
            path: entry.path,
            isDirectory: entry.kind === "dir",
          })),
          dir,
        );
    const result = await pasteClipboard(pasteTarget);
    await afterTransfer(result, pasteTarget, dualPaneEnabled.value);
    if (!result.ok) {
      if (result.error === "Clipboard is empty") return;
      onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"));
      return;
    }
    onNotice(t("contextMenu.pasted", { count: result.paths.length }), "success", true);
    // D1: a successful clipboard transfer is the "standard way" that precedes
    // teaching drag-and-drop, after any conflict dialog has resolved.
    recordPasteSuccess();
    // Explorer 式反馈：粘贴完成后选中新粘贴的条目并滚动到可见。
    if (pane !== activePane.value || dir !== activePath.value) return;
    if (pane === "secondary") {
      if (!pathsEqual(dir, pasteTarget)) await navigateSecondary(pasteTarget);
      if (!inSecondary.value || !pathsEqual(secondaryPath.value, pasteTarget)) return;
      const paths = selectionInPane(activeOrderedPaths.value, result.paths);
      if (paths.length) {
        setSelection(paths);
        void nextTick(() => focusEntryRow(paths[0]!));
      }
    } else {
      await revealItemsInNavigator(result.paths);
    }
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err));
  }
}

async function shortcutUndo() {
  try {
    const result = await undoLast();
    if (!result.ok) {
      if (result.undone) {
        await afterUndoMutation(result.undone, { includeSecondary: dualPaneEnabled.value });
      }
      if (result.error && result.error !== "Nothing to undo") {
        onNotice(result.error, "error");
      }
      return;
    }
    onNotice(t("contextMenu.undone"));
    if (result.undone) {
      await afterUndoMutation(result.undone, {
        includeSecondary: dualPaneEnabled.value,
      });
    } else {
      await refreshListing();
    }
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err), "error");
  }
}

async function shortcutCopyPath() {
  const entry = primaryEntry();
  if (!entry) return;
  try {
    await navigator.clipboard.writeText(entry.path);
    onNotice(t("contextMenu.pathCopied"));
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err));
  }
}

function shortcutRename() {
  const entry = primaryEntry();
  if (!entry) return;
  startInlineRename(entry);
}

async function shortcutNewFolder() {
  const pane = activePane.value;
  const dir = activePath.value;
  if (!dir || isGuidePath(dir)) return;
  // ADR 0031: in drill-through mode writes land in the drill root, and the
  // prompt states the target.
  const target = drillTargetPath(pane, dir);
  const drilled = activeDrill.value.enabled.value;
  const suggested = await resolveNewFolderDefaultName(t("contextMenu.newFolderDefault"));
  const prompted = await openPromptDialog({
    title: t("contextMenu.newFolder"),
    message: drilled
      ? t("navigator.drillWriteTarget", { path: target })
      : undefined,
    label: t("contextMenu.newFolderPrompt"),
    defaultValue: suggested,
    confirmLabel: t("common.create"),
  });
  if (!prompted.confirmed) return;
  const trimmed = prompted.value.trim();
  if (!trimmed) return;
  try {
    const result = await createFolder(target, trimmed);
    if (!result.ok) {
      onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"));
      return;
    }
    const createdPath = result.paths[0];
    if (createdPath) recordCreateUndo(createdPath);
    onNotice(t("contextMenu.folderCreated"), "success", !!createdPath);
    await refreshListing();
    // Explorer 式反馈：选中新建项并滚动到可见。
    if (pane !== activePane.value || dir !== activePath.value) return;
    if (createdPath) {
      selectOnly(createdPath);
      if (pane === "secondary") void nextTick(() => focusEntryRow(createdPath));
      else scrollSelectionIntoView(createdPath);
    }
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err));
  }
}

async function shortcutNewFile() {
  const pane = activePane.value;
  const dir = activePath.value;
  if (!dir || isGuidePath(dir)) return;
  // ADR 0031: in drill-through mode writes land in the drill root, and the
  // prompt states the target.
  const target = drillTargetPath(pane, dir);
  const drilled = activeDrill.value.enabled.value;
  const suggested = await resolveNewFileDefaultName(t("contextMenu.newFileDefault"));
  const prompted = await openPromptDialog({
    title: t("contextMenu.newFile"),
    message: drilled
      ? t("navigator.drillWriteTarget", { path: target })
      : undefined,
    label: t("contextMenu.newFilePrompt"),
    defaultValue: suggested,
    confirmLabel: t("common.create"),
  });
  if (!prompted.confirmed) return;
  const trimmed = prompted.value.trim();
  if (!trimmed) return;
  try {
    const result = await createFile(target, trimmed);
    if (!result.ok) {
      onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"));
      return;
    }
    const createdPath = result.paths[0];
    if (createdPath) recordCreateUndo(createdPath);
    onNotice(t("contextMenu.fileCreated"), "success", !!createdPath);
    await refreshListing();
    // Explorer 式反馈：选中新建项并滚动到可见。
    if (pane !== activePane.value || dir !== activePath.value) return;
    if (createdPath) {
      selectOnly(createdPath);
      if (pane === "secondary") void nextTick(() => focusEntryRow(createdPath));
      else scrollSelectionIntoView(createdPath);
    }
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err));
  }
}

async function afterShortcutDelete(
  paths: string[],
  notice: string,
  undoable = false,
) {
  // 先用删除前的可见顺序算出下一个应选中条目（Explorer 习惯），再清列表。
  const nextPath = nextSelectionAfterRemoval(activeOrderedPaths.value, paths);
  clearSelection();
  clearClipboard();
  removePathsFromListings(paths);
  bumpFolderTreeRevision();
  onNotice(notice, "success", undoable);
  await refreshListing();
  if (nextPath) {
    selectOnly(nextPath);
    scrollSelectionIntoView(nextPath);
  }
}

async function shortcutDelete(permanent = false) {
  const paths = selectionPaths();
  if (!paths.length) return;
  try {
    const blocked = permanent ? paths : await pathsWithoutRecycle(paths);
    const label =
      paths.length === 1
        ? findVisibleEntry(paths[0] ?? null)?.name ?? paths[0]
        : t("navigator.nItems", { count: paths.length });
    if (permanent || blocked.length) {
      const ok = await confirmPermanentDelete({
        title: t("dialog.deleteTitle"),
        message: t("contextMenu.deletePermanentConfirm", { name: label }),
        confirmLabel: t("common.delete"),
        cancelLabel: t("common.cancel"),
      });
      if (!ok) return;
      const recyclable = permanent ? [] : paths.filter((path) => !blocked.includes(path));
      const doomed = permanent ? paths : blocked;
      const done: string[] = [];
      if (recyclable.length) {
        const recycled = await deleteWithRetry(
          recyclable,
          false,
          recyclable.length === 1
            ? findVisibleEntry(recyclable[0] ?? null)?.name ?? recyclable[0] ?? ""
            : t("navigator.nItems", { count: recyclable.length }),
          t,
        );
        recordDeleteUndo(recycled.paths);
        if (!recycled.ok) {
          if (!recycled.failureDismissed) {
            onNotice(localizeFileOpError(recycled, t, "contextMenu.opFailed"), "error");
          }
          await refreshListing({ invalidateEntryPaths: recycled.paths });
          return;
        }
        done.push(...recycled.paths);
      }
      const result = await deleteWithRetry(
        doomed,
        true,
        doomed.length === 1
          ? findVisibleEntry(doomed[0] ?? null)?.name ?? doomed[0] ?? ""
          : t("navigator.nItems", { count: doomed.length }),
        t,
      );
      if (!result.ok) {
        done.push(...result.paths);
        if (done.length) removePathsFromListings(done);
        if (!result.failureDismissed) {
          onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"), "error");
        }
        await refreshListing({ invalidateEntryPaths: done });
        return;
      }
      done.push(...doomed);
      await afterShortcutDelete(done, t("contextMenu.deletedPermanent"));
      return;
    }
    const ok = await confirmDeleteIfNeeded({
      title: t("dialog.deleteTitle"),
      message: t("contextMenu.deleteConfirm", { name: label }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    const result = await deleteWithRetry(paths, false, label, t);
    recordDeleteUndo(result.paths);
    if (!result.ok) {
      if (!result.failureDismissed) {
        onNotice(localizeFileOpError(result, t, "contextMenu.opFailed"), "error");
      }
      await refreshListing({ invalidateEntryPaths: result.paths });
      return;
    }
    await afterShortcutDelete(paths, t("contextMenu.deleted"), true);
  } catch (err) {
    onNotice(err instanceof Error ? err.message : String(err), "error");
    await refreshListing();
  }
}

function registerNavFileShortcuts() {
  registerShortcutHandler("navigator.copy", () => {
    void shortcutCopy();
  });
  registerShortcutHandler("navigator.cut", () => {
    void shortcutCut();
  });
  registerShortcutHandler("navigator.paste", () => {
    void shortcutPaste();
  });
  registerShortcutHandler("navigator.rename", () => {
    shortcutRename();
  });
  registerShortcutHandler("navigator.copyPath", () => {
    void shortcutCopyPath();
  });
  registerShortcutHandler("navigator.newFolder", () => {
    void shortcutNewFolder();
  });
  registerShortcutHandler("navigator.newFile", () => {
    void shortcutNewFile();
  });
  registerShortcutHandler("navigator.refresh", () => {
    // AIA-238: F5 must not await list IPC (same non-blocking pattern as AIA-225).
    if (!inSecondary.value) refreshActiveListing();
    else if (!secondaryLoading.value && secondaryPath.value.trim()) {
      void navigateSecondary(secondaryPath.value);
      void refreshDrill("secondary");
    }
  });
  registerShortcutHandler("navigator.delete", () => {
    void shortcutDelete(false);
  });
  registerShortcutHandler("navigator.deleteKey", () => {
    void shortcutDelete(false);
  });
  registerShortcutHandler("navigator.deletePermanent", () => {
    void shortcutDelete(true);
  });
  registerShortcutHandler("navigator.selectAll", () => {
    setSelection(activeOrderedPaths.value);
  });
  registerShortcutHandler("navigator.undo", () => {
    void shortcutUndo();
  });
  registerShortcutHandler("navigator.previewBridge", () => {
    void shortcutPreviewBridge();
  });
  registerShortcutHandler("navigator.properties", () => {
    shortcutProperties();
  });
  registerShortcutHandler("navigator.previewPane", () => {
    shortcutTogglePreviewPane();
  });
  registerShortcutHandler("navigator.detailsPane", () => {
    shortcutToggleDetailsPane();
  });
  registerShortcutHandler("navigator.closeTab", () => {
    if (!liveOpenState.value.tabGroups.length) return;
    void closeNavigatorTab(liveOpenState.value.currentTabGroupIndex);
  });
  for (let tabNumber = 1; tabNumber <= 9; tabNumber += 1) {
    const index = tabNumber - 1;
    registerShortcutHandler(`navigator.jumpTab${tabNumber}`, () => {
      if (index >= liveOpenState.value.tabGroups.length) return;
      void switchNavigatorTab(index);
    });
  }
}

function unregisterNavFileShortcuts() {
  for (const id of [
    "navigator.copy",
    "navigator.cut",
    "navigator.paste",
    "navigator.rename",
    "navigator.copyPath",
    "navigator.newFolder",
    "navigator.newFile",
    "navigator.refresh",
    "navigator.delete",
    "navigator.deleteKey",
    "navigator.deletePermanent",
    "navigator.selectAll",
    "navigator.undo",
    "navigator.previewBridge",
    "navigator.properties",
    "navigator.previewPane",
    "navigator.detailsPane",
    "navigator.closeTab",
    "navigator.jumpTab1",
    "navigator.jumpTab2",
    "navigator.jumpTab3",
    "navigator.jumpTab4",
    "navigator.jumpTab5",
    "navigator.jumpTab6",
    "navigator.jumpTab7",
    "navigator.jumpTab8",
    "navigator.jumpTab9",
  ]) {
    unregisterShortcutHandler(id);
  }
}

/* —— Marquee (box) select —— */
function consumeMarqueeClickGuard(): boolean {
  if (!suppressClickAfterMarquee) return false;
  suppressClickAfterMarquee = false;
  return true;
}

/** 空白处单击清空；框选拖动后的合成 click 保留选中。 */
function onListEmptyClick() {
  if (consumeMarqueeClickGuard()) return;
  clearSelection();
}

function onListMouseDown(event: MouseEvent) {
  if (event.button !== 0) return;
  if (event.target !== event.currentTarget) return;
  const root = listRoot.value;
  if (!root) return;
  const rect = root.getBoundingClientRect();
  marqueeOrigin = { x: event.clientX - rect.left + root.scrollLeft, y: event.clientY - rect.top + root.scrollTop };
  marqueeActive = true;
  marqueeDidDrag = false;
  marquee.value = { x: marqueeOrigin.x, y: marqueeOrigin.y, w: 0, h: 0 };
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
    clearSelection();
  }
}

function onMarqueeMove(event: MouseEvent) {
  if (!marqueeActive || !marqueeOrigin || !listRoot.value) return;
  const root = listRoot.value;
  const rect = root.getBoundingClientRect();
  const x = event.clientX - rect.left + root.scrollLeft;
  const y = event.clientY - rect.top + root.scrollTop;
  const left = Math.min(marqueeOrigin.x, x);
  const top = Math.min(marqueeOrigin.y, y);
  const w = Math.abs(x - marqueeOrigin.x);
  const h = Math.abs(y - marqueeOrigin.y);
  marquee.value = { x: left, y: top, w, h };
  if (w >= 2 || h >= 2) marqueeDidDrag = true;
  // 命中用视口坐标，与 getBoundingClientRect 同源；避免 offsetLeft/Top 在 .list__canvas grid 下错位。
  const clientLeft = left - root.scrollLeft + rect.left;
  const clientTop = top - root.scrollTop + rect.top;
  const hit = hitTestRowsClient(clientLeft, clientTop, w, h);
  setSelection(hit, hit[0] ?? null);
}

function onMarqueeEnd() {
  if (marqueeActive && marqueeDidDrag) {
    suppressClickAfterMarquee = true;
    if (selectionPaths().length > 0) recordMarqueeDone();
  }
  marqueeActive = false;
  marqueeDidDrag = false;
  marqueeOrigin = null;
  marquee.value = null;
}

/** 框选命中：图标/平铺按 `.kind` 图标槽相交，其它视图按整行。 */
function hitTestRowsClient(clientLeft: number, clientTop: number, w: number, h: number): string[] {
  const root = listRoot.value;
  if (!root || w < 2 || h < 2) return [];
  const box = {
    left: clientLeft,
    top: clientTop,
    right: clientLeft + w,
    bottom: clientTop + h,
  };
  const mode = marqueeHitMode({
    isIconView: isIconView.value,
    isTilesView: isTilesView.value,
  });
  const entries: MarqueeHitEntry[] = [];
  const rows = root.querySelectorAll<HTMLElement>("[data-entry-path]");
  for (const row of rows) {
    const path = row.dataset.entryPath;
    if (!path) continue;
    const rowRect = row.getBoundingClientRect();
    const kindEl = mode === "icon" ? row.querySelector<HTMLElement>(".kind") : null;
    const kindRect = kindEl
      ? (() => {
          const r = kindEl.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        })()
      : null;
    const hitRect = resolveMarqueeHitRect(
      mode,
      { left: rowRect.left, top: rowRect.top, right: rowRect.right, bottom: rowRect.bottom },
      kindRect,
    );
    if (!hitRect) continue;
    entries.push({ path, hitRect });
  }
  return hitTestMarqueeEntries(box, entries);
}

/* —— Drag in (AFM + Explorer/external) · drag out (OLE / CF_HDROP + link) —— */
function onDragStart(event: DragEvent, entry: NavigatorEntry) {
  // 兜底（模板 .stop 之外）：改名框内拖选文字冒泡上来的 dragstart 不得
  // 误启 OLE 文件拖出——否则拖拽会话抢走焦点，改名框失焦、被关闭。
  if (event.target instanceof HTMLTextAreaElement) {
    event.preventDefault();
    return;
  }
  if (!isSelected(entry.path)) {
    selectOnly(entry.path);
  }
  const paths = selectionPaths();

  // macOS: the OLE plugin (`tauri-plugin-drag`) aborts the process here, so we
  // skip it and let the WebView perform a native HTML5 file drag-out by attaching
  // file URIs. Do NOT preventDefault — the browser must carry the drag itself.
  if (isMacPlatform()) {
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData(
        "text/uri-list",
        paths.map((p) => `file://${p}`).join("\r\n"),
      );
    }
    return;
  }

  // FIL-45: Windows-only OLE. Cancel HTML5 outbound so cross-app drags go through
  // OLE only (avoids Sublime pasting paths / media players receiving an empty drag).
  event.preventDefault();
  armOutboundPathsForPress(paths);
  // 宿主可能已在阈值处直启 OLE；此处幂等补启。
  void startNativeFileDragOut(paths);
}

function onDragOver(event: DragEvent, entry: NavigatorEntry) {
  if (entry.kind !== "dir") return;
  if (isProviderPath(entry.path) || isProviderPath(currentPath.value)) return;
  const mode = acceptFolderDragOver(event, entry.path, { rejectIfSelected: true });
  if (mode == null) {
    if (dragOverPath.value === entry.path) dragOverPath.value = null;
    return;
  }
  dragOverPath.value = entry.path;
}

function onDragLeave(entry: NavigatorEntry) {
  hideDropHint(entry.path);
  if (dragOverPath.value === entry.path) {
    dragOverPath.value = null;
  }
}

function onListDragOver(event: DragEvent, destPath: string | null | undefined) {
  if (!destPath || isGuidePath(destPath) || isRecyclePath(destPath) || isProviderPath(destPath)) {
    return;
  }
  const { blocked, mode } = resolveFolderDrop(event, destPath, previewSourcePaths(event));
  const label = destPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || destPath;
  if (blocked) {
    // 源已在此目录：不 preventDefault、不提示、不高亮，浏览器也不会派发 drop。
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    hideDropHint(destPath);
    if (dragOverPath.value === destPath) dragOverPath.value = null;
    return;
  }
  // Row handlers stopPropagation when targeting a folder; background accepts drops.
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = mode;
  showDropHint(event, mode, label, destPath);
  if (!dragOverPath.value) dragOverPath.value = destPath;
}

function onListDragLeave(event: DragEvent, destPath: string | null | undefined) {
  if (!destPath) return;
  const related = event.relatedTarget as Node | null;
  const root = event.currentTarget as HTMLElement | null;
  if (root && related && root.contains(related)) return;
  hideDropHint(destPath);
  if (dragOverPath.value === destPath) dragOverPath.value = null;
}

async function transferDroppedPaths(
  event: DragEvent,
  destPath: string,
  destLabel: string,
) {
  dragOverPath.value = null;
  const result = await commitFolderDrop(event, destPath);
  if (!result.ok) {
    if (result.error && result.error !== "empty") {
      onNotice(result.error === "failed" ? t("contextMenu.opFailed") : result.error, "error");
    }
    return;
  }
  if (result.mode && result.count != null) {
    onNotice(t(noticeKeyForDropMode(result.mode), { count: result.count, name: destLabel }));
  }
  // D1: successfully dropping files (in-app folders, tabs, sidebar or path bar)
  // means the drag gesture is learned; never teach it again.
  recordNativeDropDone();
  // Dual-pane secondary listing is outside refreshActiveListing — keep prior behavior.
  await refreshListing();
}

async function onDrop(event: DragEvent, entry: NavigatorEntry) {
  if (entry.kind !== "dir") return;
  if (isProviderPath(entry.path) || isProviderPath(currentPath.value)) return;
  await transferDroppedPaths(event, entry.path, entry.name);
}

async function onListDrop(event: DragEvent, destPath: string | null | undefined) {
  if (!destPath || isGuidePath(destPath) || isRecyclePath(destPath) || isProviderPath(destPath)) {
    return;
  }
  const base = destPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || destPath;
  await transferDroppedPaths(event, destPath, base);
}
</script>

<template>
  <!-- AIA-78: no in-page title / Kernel status meta — path via shell address bar + pane-path; counts in shell statusbar. -->
  <section class="fluent-page fluent-page--navigator">
    <div
      class="navigator-body"
      :class="{
        'navigator-body--preview': previewPaneEnabled,
        'navigator-body--details': detailsPaneOpen,
      }"
    >
    <div class="panes" :class="{ 'panes--dual': dualPaneEnabled }">
    <div
      class="pane"
      :class="{ 'pane--active': activePane === 'primary' || !dualPaneEnabled }"
      @mousedown.capture="setActivePane('primary')"
      @focusin="setActivePane('primary')"
    >
    <NavigatorGuide
      v-if="guideSurfaceMounted"
      v-show="showingGuide"
      :open-path="(path) => navigateTo(path)"
    />
    <div v-if="listSurfaceMounted" v-show="!showingGuide" class="pane-list-surface">
    <div class="pane-path-row">
      <p class="pane-path" data-tour-id="tour-navigator-path" :title="currentPath">{{ currentPath || t("navigator.noPath") }}</p>
      <span
        v-if="drillActive"
        class="pane-path-drill"
        :title="t('chrome.drillSources', { count: drillSourceDirCount })"
      >
        {{ t("navigator.drillBadge", { depth: primaryDrill.depth.value }) }}
      </span>
      <HelpLink entry-id="navigator" tour data-tour-id="tour-navigator-help" />
    </div>
    <ProviderErrorBanner v-if="listError && !listLoading" :error="listError" />
    <p v-else-if="folderSearchActive && primarySearchLoading" class="fluent-banner">
      {{ t("navigator.filterSearching") }}
    </p>
    <p
      v-else-if="folderSearchActive && primarySearchState.status === 'failed'"
      class="fluent-banner fluent-banner--error"
      role="alert"
    >
      {{ t("navigator.filterFailed", { reason: primarySearchState.reason }) }}
    </p>
    <p
      v-else-if="folderSearchActive && primarySearchState.status === 'unsupported'"
      class="fluent-banner fluent-banner--info"
      role="status"
    >
      {{ t("navigator.filterUnsupported") }}
    </p>
    <p v-else-if="drillLoading" class="fluent-banner">
      {{ t("navigator.drillLoading") }}
    </p>
    <p
      v-else-if="drillError"
      class="fluent-banner fluent-banner--info banner-actionable"
    >
      <span>{{ t("navigator.drillError", { error: drillError }) }}</span>
      <button
        type="button"
        class="fluent-control"
        @click="drillRetry('primary')"
      >
        {{ t("navigator.drillRetry") }}
      </button>
    </p>
    <div
      v-else-if="folderSearchActive && primarySearchState.status === 'ready' && !visibleEntries.length"
      class="fluent-banner fluent-banner--info banner-actionable"
    >
      <span>{{ t("navigator.filterEmpty") }}</span>
      <button
        type="button"
        class="fluent-control"
        @click="clearNavigatorFilter()"
      >
        {{ t("navigator.filterClear") }}
      </button>
    </div>
    <div
      v-else-if="
        typeFilterActive &&
        !listLoading &&
        primaryRowSource.length > 0 &&
        !visibleEntries.length
      "
      class="fluent-banner fluent-banner--info banner-actionable"
    >
      <span>{{ t("navigator.typeFilterEmpty") }}</span>
      <button
        type="button"
        class="fluent-control"
        @click="clearTypeFilter()"
      >
        {{ t("navigator.typeFilterClear") }}
      </button>
    </div>
    <div
      v-else-if="listing && listing.entries.length === 0 && !listLoading"
      class="fluent-banner banner-actionable"
    >
      <span>{{ t("navigator.empty") }}</span>
      <button
        type="button"
        class="fluent-control"
        @click="shortcutNewFolder()"
      >
        {{ t("contextMenu.newFolder") }}
      </button>
    </div>
    <p
      v-if="folderSearchActive && primarySearch?.truncated"
      class="fluent-banner fluent-banner--info"
    >
      {{ t("navigator.filterTruncated", { count: visibleEntries.length }) }}
    </p>
    <div
      v-if="drillRowsActive && drillTruncated"
      class="fluent-banner fluent-banner--info banner-actionable"
    >
      <span>
        {{
          drillLimitReached
            ? t("navigator.drillTruncated", { count: visibleEntries.length })
            : t("navigator.drillTruncatedBudget", {
                count: visibleEntries.length,
                visited: primaryDrill.visited.value,
              })
        }}
      </span>
      <button
        v-if="drillLimitReached"
        type="button"
        class="fluent-control"
        @click="drillLoadMore('primary')"
      >
        {{ t("navigator.drillLoadMore") }}
      </button>
    </div>

    <div
      v-if="listing || listLoading"
      ref="listRoot"
      data-tour-id="tour-navigator-list"
      data-tip-anchor="navigator-list"
      class="fluent-surface list"
      :class="{
        'list--details': isDetailsView,
        'list--list': isListView,
        'list--icons': isIconView,
        'list--icons-extra-large': navigatorViewMode === 'iconsExtraLarge',
        'list--icons-large': navigatorViewMode === 'iconsLarge',
        'list--icons-medium': navigatorViewMode === 'iconsMedium',
        'list--icons-small': navigatorViewMode === 'iconsSmall',
        'list--tiles': isTilesView,
        'list--content': isContentView,
        'list--grouped': isGrouped,
        'list--virt-flat': isGrouped && !groupedGridView && primaryVirtual.active,
        'list--canvas': isIconView || isTilesView,
        'list--grouped-grid': groupedGridView,
        'list--drop': dragOverPath === currentPath,
      }"
      :style="primaryListStyle"
      :role="isDetailsView ? 'grid' : 'listbox'"
      :aria-multiselectable="true"
      tabindex="-1"
      data-focus-default
      :aria-busy="listLoading ? 'true' : undefined"
      :aria-label="currentPath || t('navigator.loading')"
      @keydown="onListKeyDown"
      @wheel="onListWheel"
      @scroll="onPrimaryListScroll"
      @contextmenu="onListContextMenu"
      @mousedown="onListMouseDown"
      @click.self="onListEmptyClick"
      @dragover="onListDragOver($event, currentPath)"
      @dragleave="onListDragLeave($event, currentPath)"
      @drop="onListDrop($event, currentPath)"
    >
      <!-- FIL-71: 窗口化偏移挂在内层 canvas，.list 只做受限高的滚动容器。 -->
      <div
        class="list__canvas"
        :style="primaryCanvasStyle"
        @mousedown.self="onListMouseDown($event)"
        @click.self="onListEmptyClick"
      >
      <div
        v-if="isDetailsView"
        class="list-header"
        role="row"
        :style="detailsGridStyle"
      >
        <button type="button" class="col-sort col-name" role="columnheader" :aria-sort="ariaSortFor('name')" @click="toggleSort('name')">
          {{ t("navigator.colName") }}{{ sortIndicator("name") }}
          <span
            class="col-resizer"
            role="separator"
            aria-orientation="vertical"
            @pointerenter="onColResizerEnter"
            @pointerleave="onColResizerLeave"
            @pointerdown.stop="onColumnResizeStart($event, 'name')"
          />
        </button>
        <button
          v-if="detailsColumnVisible('type')"
          type="button"
          class="col-sort col-type"
          role="columnheader"
          :style="{ gridColumn: detailsGridIndex('type') }"
          :aria-sort="ariaSortFor('type')"
          @click="toggleSort('type')"
        >
          {{ t("navigator.colType") }}{{ sortIndicator("type") }}
          <span
            class="col-resizer"
            role="separator"
            aria-orientation="vertical"
            @pointerenter="onColResizerEnter"
            @pointerleave="onColResizerLeave"
            @pointerdown.stop="onColumnResizeStart($event, 'type')"
          />
        </button>
        <button
          v-if="detailsColumnVisible('size')"
          type="button"
          class="col-sort col-size"
          role="columnheader"
          :style="{ gridColumn: detailsGridIndex('size') }"
          :aria-sort="ariaSortFor('size')"
          @click="toggleSort('size')"
        >
          {{ t("navigator.colSize") }}{{ sortIndicator("size") }}
          <span
            class="col-resizer"
            role="separator"
            aria-orientation="vertical"
            @pointerenter="onColResizerEnter"
            @pointerleave="onColResizerLeave"
            @pointerdown.stop="onColumnResizeStart($event, 'size')"
          />
        </button>
        <button
          v-if="detailsColumnVisible('modified')"
          type="button"
          class="col-sort col-modified"
          role="columnheader"
          :style="{ gridColumn: detailsGridIndex('modified') }"
          :aria-sort="ariaSortFor('modified')"
          @click="toggleSort('modified')"
        >
          {{ t("navigator.colModified") }}{{ sortIndicator("modified") }}
          <span
            class="col-resizer"
            role="separator"
            aria-orientation="vertical"
            @pointerenter="onColResizerEnter"
            @pointerleave="onColResizerLeave"
            @pointerdown.stop="onColumnResizeStart($event, 'modified')"
          />
        </button>
      </div>

      <template v-if="showListPlaceholders">
        <div
          v-for="index in placeholderIndices"
          :key="`ph-${index}`"
          class="fluent-list-row fluent-list-row--density row row--placeholder"
          :class="{
            'row--icon': isIconView,
            'row--tile': isTilesView,
            'row--content': isContentView,
          }"
          :style="isDetailsView ? detailsGridStyle : undefined"
          aria-hidden="true"
        >
          <span class="kind kind--placeholder" />
          <span class="name-block">
            <span class="name name--placeholder" />
            <span v-if="isTilesView || isContentView" class="row-meta row-meta--placeholder" />
          </span>
          <span v-if="isDetailsView && detailsColumnVisible('type')" class="type type--placeholder" />
          <span v-if="isDetailsView && detailsColumnVisible('size')" class="size size--placeholder" />
          <span v-if="isDetailsView && detailsColumnVisible('modified')" class="modified modified--placeholder" />
        </div>
      </template>
      <template v-else>
      <div
        v-if="showPrimaryVirtSpacers && primaryVirtual.offsetBeforePx > 0"
        class="virt-spacer"
        aria-hidden="true"
        :style="{ height: `${primaryVirtual.offsetBeforePx}px` }"
      />
      <template v-for="item in primaryWindowedItems" :key="item.key">
        <button
          v-if="item.kind === 'header'"
          class="list-group-header"
          type="button"
          :aria-expanded="item.collapsed ? 'false' : 'true'"
          @click="toggleGroupCollapsed(item.groupKey)"
        >
          <FluentIcon
            class="list-group-chevron"
            :name="item.collapsed ? 'chevronRight' : 'chevronDown'"
            size="sm"
          />
          {{ item.label }}
          <span class="list-group-count">{{ item.count }}</span>
        </button>
        <div
          v-else
          class="fluent-list-row fluent-list-row--density row"
          :class="{
            'row--icon': isIconView,
            'row--tile': isTilesView,
            'row--content': isContentView,
            'row--selected': isSelected(item.entry.path),
            'row--cut': isClipboardCutPath(item.entry.path),
            'row--drop': dragOverPath === item.entry.path,
          }"
          :style="isDetailsView ? detailsGridStyle : undefined"
          :role="isDetailsView ? 'row' : 'option'"
          tabindex="-1"
          draggable="true"
          :data-entry-path="item.entry.path"
          :aria-selected="isDetailsView ? undefined : isSelected(item.entry.path)"
          :title="entryHoverTitle(item.entry)"
          @mousedown="onRowMouseDown($event, item.entry)"
          @click="onRowClick($event, item.entry)"
          @dblclick="onActivate(item.entry)"
          @keydown.enter.prevent="onActivate(item.entry)"
          @contextmenu="onContextMenu($event, item.entry)"
          @dragstart="onDragStart($event, item.entry)"
          @dragover="onDragOver($event, item.entry)"
          @dragleave="onDragLeave(item.entry)"
          @drop="onDrop($event, item.entry)"
        >
          <span class="kind" :data-kind="item.entry.kind" :role="isDetailsView ? 'presentation' : undefined">
            <CloudFileIcon
              v-if="specialEntryIcon(item.entry, currentPath)"
              :name="specialEntryIcon(item.entry, currentPath)!"
              :size="iconPixelSize"
              :cloud-badge="isCloudFileEntry(item.entry, currentPath)"
              class="entry-special-icon"
            />
            <ShellIconImg
              v-else
              :path="item.entry.path"
              :size="iconPixelSize"
              :is-dir="item.entry.kind === 'dir'"
              :is-link="isLinkEntry(item.entry)"
            />
          </span>
          <textarea
            v-if="renamingPane === 'primary' && renamingPath === item.entry.path"
            :ref="setRenameInputEl"
            v-model="renameDraft"
            class="fluent-control inline-rename"
            rows="1"
            wrap="soft"
            spellcheck="false"
            :aria-label="t('contextMenu.rename')"
            @mousedown.stop
            @click.stop
            @dblclick.stop
            @dragstart.prevent.stop
            @input="onRenameDraftInput"
            @keydown.enter.prevent.stop="commitInlineRename"
            @keydown.escape.prevent.stop="cancelInlineRename"
            @blur="onRenameBlur"
          />
          <span v-else class="name-block" :role="isDetailsView ? 'gridcell' : undefined" :aria-selected="isDetailsView ? isSelected(item.entry.path) : undefined">
            <span class="name" @click="onNameClick($event, item.entry)">{{ item.entry.name }}</span>
            <span v-if="drillRowsActive" class="row-location">{{ entryRelativePath(item.entry) }}</span>
            <span v-else-if="folderSearchActive" class="row-location">{{ entryLocation(item.entry.path) }}</span>
            <span v-if="isTilesView || isContentView" class="row-meta">
              {{ formatEntryType(item.entry) }}
              <template v-if="item.entry.kind !== 'dir'"> · {{ formatSize(item.entry) }}</template>
            </span>
          </span>
          <span v-if="isDetailsView && detailsColumnVisible('type')" class="type" role="gridcell" :aria-selected="isSelected(item.entry.path)">{{ formatEntryType(item.entry) }}</span>
          <span v-if="isDetailsView && detailsColumnVisible('size')" class="size" role="gridcell" :aria-selected="isSelected(item.entry.path)">{{ formatSize(item.entry) }}</span>
          <span v-if="isDetailsView && detailsColumnVisible('modified')" class="modified" role="gridcell" :aria-selected="isSelected(item.entry.path)">{{ formatModified(item.entry) }}</span>
        </div>
      </template>
      <div
        v-if="showPrimaryVirtSpacers && primaryVirtual.offsetAfterPx > 0"
        class="virt-spacer"
        aria-hidden="true"
        :style="{ height: `${primaryVirtual.offsetAfterPx}px` }"
      />
      </template>

      </div>
      <!-- 选框挂在 .list（position:relative）下，避免作为 grid 子项参与 .list__canvas 轨道。 -->
      <div
        v-if="marquee"
        class="marquee"
        :style="{
          left: `${marquee.x}px`,
          top: `${marquee.y}px`,
          width: `${marquee.w}px`,
          height: `${marquee.h}px`,
        }"
      />
    </div>
    </div>
    </div>

    <div
      v-if="dualPaneEnabled"
      class="pane pane--secondary"
      :class="{ 'pane--active': activePane === 'secondary' }"
      @mousedown.capture="setActivePane('secondary')"
      @focusin="setActivePane('secondary')"
    >
      <p class="pane-path" :title="secondaryPath">
        {{ secondaryPath || t("navigator.noPath") }}
      </p>
      <span v-if="secondaryDrillActive" class="pane-path-drill">
        {{ t("navigator.drillBadge", { depth: secondaryDrill.depth.value }) }}
      </span>
      <ProviderErrorBanner
        v-if="secondaryError && !secondaryLoading"
        :error="secondaryError"
      />
      <p v-if="secondaryDrillLoading" class="fluent-banner">
        {{ t("navigator.drillLoading") }}
      </p>
      <p
        v-else-if="secondaryDrillError"
        class="fluent-banner fluent-banner--info banner-actionable"
      >
        <span>{{ t("navigator.drillError", { error: secondaryDrillError }) }}</span>
        <button
          type="button"
          class="fluent-control"
          @click="drillRetry('secondary')"
        >
          {{ t("navigator.drillRetry") }}
        </button>
      </p>
      <div
        v-if="secondaryDrillRowsActive && secondaryDrillTruncated"
        class="fluent-banner fluent-banner--info banner-actionable"
      >
        <span>
          {{
            secondaryDrillLimitReached
              ? t("navigator.drillTruncated", {
                  count: secondaryEntries.length,
                })
              : t("navigator.drillTruncatedBudget", {
                  count: secondaryEntries.length,
                  visited: secondaryDrill.visited.value,
                })
          }}
        </span>
        <button
          v-if="secondaryDrillLimitReached"
          type="button"
          class="fluent-control"
          @click="secondaryDrillLoadMore"
        >
          {{ t("navigator.drillLoadMore") }}
        </button>
      </div>
      <div
        v-if="secondaryListing || secondaryLoading"
        ref="secondaryListRoot"
        class="fluent-surface list"
        :class="{
          'list--details': isDetailsView,
          'list--list': isListView,
          'list--icons': isIconView,
          'list--icons-extra-large': navigatorViewMode === 'iconsExtraLarge',
          'list--icons-large': navigatorViewMode === 'iconsLarge',
          'list--icons-medium': navigatorViewMode === 'iconsMedium',
          'list--icons-small': navigatorViewMode === 'iconsSmall',
          'list--tiles': isTilesView,
          'list--content': isContentView,
          'list--canvas': isIconView || isTilesView,
          'list--drop': dragOverPath === secondaryPath,
        }"
        :style="secondaryListStyle"
        :role="isDetailsView ? 'grid' : 'listbox'"
        :aria-multiselectable="true"
        :aria-busy="secondaryLoading ? 'true' : undefined"
        :aria-label="secondaryPath || t('navigator.loading')"
        tabindex="-1"
        @click.self="onListEmptyClick"
        @keydown="onSecondaryListKeyDown"
        @wheel="onListWheel"
        @scroll="onSecondaryListScroll"
        @contextmenu="onSecondaryListContextMenu"
        @dragover="onListDragOver($event, secondaryPath)"
        @dragleave="onListDragLeave($event, secondaryPath)"
        @drop="onListDrop($event, secondaryPath)"
      >
        <!-- FIL-71: 同主栏，窗口化偏移挂在内层 canvas。 -->
        <div class="list__canvas" :style="secondaryCanvasStyle" @click.self="onListEmptyClick">
        <template v-if="showSecondaryPlaceholders">
          <div
            v-for="index in secondaryPlaceholderIndices"
            :key="`sph-${index}`"
            class="fluent-list-row fluent-list-row--density row row--placeholder"
            :class="{
              'row--icon': isIconView,
              'row--tile': isTilesView,
              'row--content': isContentView,
            }"
            :style="isDetailsView ? detailsGridStyle : undefined"
            aria-hidden="true"
          >
            <span class="kind kind--placeholder" />
            <span class="name-block">
              <span class="name name--placeholder" />
              <span v-if="isTilesView || isContentView" class="row-meta row-meta--placeholder" />
            </span>
            <span v-if="isDetailsView" class="type type--placeholder" />
            <span v-if="isDetailsView" class="size size--placeholder" />
            <span v-if="isDetailsView" class="modified modified--placeholder" />
          </div>
        </template>
        <template v-else>
        <div
          v-if="showSecondaryVirtSpacers && secondaryVirtual.offsetBeforePx > 0"
          class="virt-spacer"
          aria-hidden="true"
          :style="{ height: `${secondaryVirtual.offsetBeforePx}px` }"
        />
        <div
          v-for="entry in secondaryWindowedEntries"
          :key="entry.path"
          class="fluent-list-row fluent-list-row--density row"
          :class="{
            'row--icon': isIconView,
            'row--tile': isTilesView,
            'row--content': isContentView,
            'row--selected': isSelected(entry.path),
            'row--cut': isClipboardCutPath(entry.path),
            'row--drop': dragOverPath === entry.path,
          }"
          :style="isDetailsView ? detailsGridStyle : undefined"
          :role="isDetailsView ? 'row' : 'option'"
          tabindex="-1"
          draggable="true"
          :data-entry-path="entry.path"
          :aria-selected="isDetailsView ? undefined : isSelected(entry.path)"
          :title="entryHoverTitle(entry)"
          @mousedown="onRowMouseDown($event, entry)"
          @click="onRowClick($event, entry)"
          @dblclick="onActivateSecondary(entry)"
          @keydown.enter.prevent="onActivateSecondary(entry)"
          @contextmenu="onContextMenu($event, entry)"
          @dragstart="onDragStart($event, entry)"
          @dragover="onDragOver($event, entry)"
          @dragleave="onDragLeave(entry)"
          @drop="onDrop($event, entry)"
        >
          <span class="kind" :data-kind="entry.kind" :role="isDetailsView ? 'presentation' : undefined">
            <CloudFileIcon
              v-if="specialEntryIcon(entry, secondaryPath)"
              :name="specialEntryIcon(entry, secondaryPath)!"
              :size="iconPixelSize"
              :cloud-badge="isCloudFileEntry(entry, secondaryPath)"
              class="entry-special-icon"
            />
            <ShellIconImg
              v-else
              :path="entry.path"
              :size="iconPixelSize"
              :is-dir="entry.kind === 'dir'"
              :is-link="isLinkEntry(entry)"
            />
          </span>
          <textarea
            v-if="renamingPane === 'secondary' && renamingPath === entry.path"
            :ref="setRenameInputEl"
            v-model="renameDraft"
            class="fluent-control inline-rename"
            rows="1"
            wrap="soft"
            spellcheck="false"
            :aria-label="t('contextMenu.rename')"
            @mousedown.stop
            @click.stop
            @dblclick.stop
            @dragstart.prevent.stop
            @input="onRenameDraftInput"
            @keydown.enter.prevent.stop="commitInlineRename"
            @keydown.escape.prevent.stop="cancelInlineRename"
            @blur="onRenameBlur"
          />
          <span v-else class="name-block" :role="isDetailsView ? 'gridcell' : undefined" :aria-selected="isDetailsView ? isSelected(entry.path) : undefined">
            <span class="name" @click="onNameClick($event, entry)">{{ entry.name }}</span>
            <span v-if="secondaryDrillRowsActive" class="row-location">{{ entryRelativePath(entry) }}</span>
            <span v-else-if="folderSearchActive" class="row-location">{{ entryLocation(entry.path) }}</span>
            <span v-if="isTilesView || isContentView" class="row-meta">
              {{ formatEntryType(entry) }}
              <template v-if="entry.kind !== 'dir'"> · {{ formatSize(entry) }}</template>
            </span>
          </span>
          <span v-if="isDetailsView && detailsColumnVisible('type')" class="type" role="gridcell" :aria-selected="isSelected(entry.path)">{{ formatEntryType(entry) }}</span>
          <span v-if="isDetailsView && detailsColumnVisible('size')" class="size" role="gridcell" :aria-selected="isSelected(entry.path)">{{ formatSize(entry) }}</span>
          <span v-if="isDetailsView && detailsColumnVisible('modified')" class="modified" role="gridcell" :aria-selected="isSelected(entry.path)">{{ formatModified(entry) }}</span>
        </div>
        <div
          v-if="showSecondaryVirtSpacers && secondaryVirtual.offsetAfterPx > 0"
          class="virt-spacer"
          aria-hidden="true"
          :style="{ height: `${secondaryVirtual.offsetAfterPx}px` }"
        />
        </template>
        </div>
      </div>
    </div>
    </div>
    <PreviewPane
      :enabled="previewPaneEnabled"
      :path="previewPath"
      :entry="previewEntry"
      @close="closePreviewPane"
    />
    <DetailsPane
      :enabled="detailsPaneOpen"
      :paths="selectedPaths"
      :entries="activeEntries"
      @close="closeDetailsPane"
    />
    </div>

    <NavigatorContextMenu
      :open="menuOpen"
      :entry="menuEntry"
      :empty-area="menuEmpty"
      :base-dir="menuBaseDir"
      :x="menuX"
      :y="menuY"
      :ordered-paths="activeOrderedPaths"
      @close="closeMenu"
      @notice="onNotice"
      @favorites-changed="loadFavorites"
      @listing-changed="refreshListing"
      @open-properties="openProperties"
      @request-rename="onRequestRename"
    />
    <PropertiesPanel
      :open="propertiesOpen"
      :path="propertiesPath"
      :entry="propertiesEntry"
      :section="propertiesSection"
      :reveal-seq="propertiesRevealSeq"
      @close="closeProperties"
      @attributes-changed="refreshListing"
    />
    <HintBubble entry-id="navigator" tour-id="quickstart" />
    <Teleport to="body">
      <div
        v-if="colResizeTip"
        class="col-resize-tip fluent-surface"
        role="tooltip"
        :style="{ left: `${colResizeTip.left}px`, top: `${colResizeTip.top}px` }"
      >
        {{ t("help.tips.colResize") }}
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.fluent-page--navigator {
  gap: var(--fluent-space-sm);
  height: 100%;
  min-height: 0;
}

.navigator-body {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
}

.navigator-body--preview {
  gap: 0;
}

.panes {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
}

.panes--dual {
  gap: var(--fluent-space-sm);
  /* AIA-252: if host is still narrower than 2×floor, scroll instead of crush. */
  overflow-x: auto;
}

.panes--dual .pane {
  /*
   * AIA-252 hard floor (= DUAL_PANE_MIN_PANE_PX / 15rem).
   * Do not min() with a % — that let panes shrink below usable width.
   */
  min-width: 15rem;
  flex: 1 1 15rem;
}

.pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  border: var(--fluent-stroke-width) solid transparent;
  border-radius: var(--fluent-radius-md);
}

.pane-list-surface {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.pane--active {
  border-color: var(--fluent-color-stroke-focus);
}

.pane-path-row {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  margin-bottom: var(--fluent-space-xs);
}

/* 长路径仍需省略号；按钮不收缩，始终留在可视区内。 */
.pane-path-row .pane-path {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.pane-path {
  margin: 0 0 var(--fluent-space-xs);
  padding: 0 var(--fluent-space-xs);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  -webkit-user-select: text;
  user-select: text;
}

/* ADR 0031: drill badge — the list is a flattened tree, not this one folder. */
.pane-path-drill {
  flex-shrink: 0;
  margin: 0 var(--fluent-space-xs) var(--fluent-space-xs) 0;
  padding: 0 var(--fluent-space-xs);
  border: 1px solid var(--fluent-color-stroke-accent-soft);
  border-radius: var(--fluent-radius-sm);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  white-space: nowrap;
}

.list {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
  user-select: none;
}

.virt-spacer {
  flex: 0 0 auto;
  width: 100%;
  pointer-events: none;
  grid-column: 1 / -1;
}

.list--list .row {
  grid-template-columns: 2rem 1fr;
}

.list--details .list-header,
.list--details .row {
  grid-template-columns: 2rem minmax(0, 1fr) 7.5rem 5.5rem 9.5rem;
}

/**
 * FIL-71：网格轨道与窗口化 padding 都挂在内层 canvas。
 * 非网格视图用 display:contents，让 children 仍直接参与 .list 的 flex 布局，
 * 保持列表/详细信息/内容视图与分组图标视图的原有行为不变。
 */
.list__canvas {
  display: contents;
}

.list--canvas .list__canvas {
  display: grid;
  align-content: start;
  box-sizing: border-box;
  flex: 0 0 auto;
  width: 100%;
  min-height: 100%;
  padding: var(--fluent-space-sm);
}

.list--canvas.list--icons .list__canvas {
  /* 列间保留间距；行间无纯空白条，行高由格子自身占满。 */
  column-gap: var(--fluent-space-sm);
  row-gap: 0;
}

.list--canvas.list--tiles .list__canvas {
  gap: var(--fluent-space-sm);
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
}

.list--canvas.list--icons-extra-large .list__canvas {
  grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
}

.list--canvas.list--icons-large .list__canvas {
  grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
}

.list--canvas.list--icons-medium .list__canvas {
  grid-template-columns: repeat(auto-fill, minmax(6rem, 1fr));
}

.list--canvas.list--icons-small .list__canvas {
  grid-template-columns: repeat(auto-fill, minmax(5rem, 1fr));
}

/*
 * 分组 + 网格视图：组头横跨整行，组内条目按列流动。
 * 列数由 JS 显式给出（--group-cols），不用 auto-fill —— 虚拟化按「组内条目
 * 占几行」算块高，列数必须与浏览器实际排出的完全一致。
 */
.list--canvas.list--grouped-grid .list__canvas {
  grid-template-columns: repeat(var(--group-cols, 1), minmax(var(--group-col-min, 6rem), 1fr));
}

.list--canvas.list--grouped-grid.list--tiles .list__canvas {
  gap: var(--fluent-space-sm);
  --group-col-min: 14rem;
}

.list--canvas.list--grouped-grid.list--icons-extra-large .list__canvas {
  --group-col-min: 18rem;
}

.list--canvas.list--grouped-grid.list--icons-large .list__canvas {
  --group-col-min: 7.5rem;
}

.list--canvas.list--grouped-grid.list--icons-medium .list__canvas {
  --group-col-min: 6rem;
}

.list--canvas.list--grouped-grid.list--icons-small .list__canvas {
  --group-col-min: 5rem;
}

/* 网格里 spacer 必须横跨整行，否则它会占掉一个格子、把后续行挤歪。 */
.list--canvas .virt-spacer {
  grid-column: 1 / -1;
}

.list--content {
  display: flex;
  flex-direction: column;
}

/* 分组窗口化启用时强制纵向流，使变高 spacer 与滚动位置一致。 */
.list--virt-flat.list--icons,
.list--virt-flat.list--tiles {
  display: flex;
  flex-direction: column;
  align-content: stretch;
  grid-template-columns: none;
}

.list-group-header {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  /* 固定高度 = LIST_GROUP_HEADER_HEIGHT_PX：分组网格按行高前缀和算偏移，
     组头高度必须与 JS 口径一致，否则滚动位置会漂。 */
  height: 28px;
  box-sizing: border-box;
  padding: 0 var(--fluent-space-sm);
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-secondary);
  border: 0;
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: default;
  grid-column: 1 / -1;
  flex: 0 0 auto;
  width: 100%;
}

.list-group-header:hover {
  background: var(--fluent-color-subtle);
}

.list-group-chevron {
  flex: 0 0 auto;
  color: var(--fluent-color-text-secondary);
}

.list-group-count {
  color: var(--fluent-color-text-secondary);
}

.list--icons .row--icon {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: var(--fluent-space-xs);
  min-width: 0;
  height: calc(var(--nav-icon-size, 16px) + var(--nav-icon-caption-extra, 64px));
  min-height: calc(var(--nav-icon-size, 16px) + var(--nav-icon-caption-extra, 64px));
  /* 窗口化 padding 偏移时禁止格子被压缩成细条。 */
  flex-shrink: 0;
  align-self: start;
  padding: var(--fluent-space-sm);
  border-bottom: 0;
  border-radius: var(--fluent-radius-md);
  text-align: center;
  overflow: hidden;
  content-visibility: auto;
  contain-intrinsic-size: auto calc(var(--nav-icon-size, 16px) + var(--nav-icon-caption-extra, 64px));
}

.list--icons .row--icon .name-block {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  justify-content: flex-start;
  align-items: center;
}

.list--icons .row--icon .name {
  width: 100%;
  max-width: 100%;
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.25;
  font-size: var(--fluent-font-size-caption);
}

.list--icons .row--icon .inline-rename {
  width: auto;
  max-width: 100%;
  /* 改名时最小与图标同宽，短文件名不缩成窄条。 */
  min-width: var(--nav-icon-size, 16px);
  margin-inline: auto;
  text-align: center;
  font-size: var(--fluent-font-size-caption);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.25;
  /* Height-capped wrap: scroll so drag-select can reach every line. */
  overflow-x: hidden;
  overflow-y: auto;
}

.list--icons .shell-icon {
  width: var(--nav-icon-size, 16px);
  height: var(--nav-icon-size, 16px);
  max-width: 100%;
}

.list-header {
  display: grid;
  gap: var(--fluent-space-sm);
  position: sticky;
  top: 0;
  z-index: 1;
  padding-inline: 0;
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
}

.col-sort {
  position: relative;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font: inherit;
  font-size: var(--fluent-font-size-caption);
  text-align: left;
  padding: var(--fluent-space-xs) var(--fluent-space-sm);
  cursor: pointer;
}

.col-sort:hover,
.col-sort:focus-visible {
  color: var(--fluent-color-text-primary);
  background: var(--fluent-color-fill-selected);
}

.col-sort:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: -2px;
}

.col-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  width: 6px;
  height: 100%;
  cursor: col-resize;
  z-index: 2;
}

.col-name {
  grid-column: 2;
}

.col-type {
  grid-column: 3;
  text-align: left;
}

.col-size {
  grid-column: 4;
  text-align: right;
}

.col-modified {
  grid-column: 5;
  text-align: left;
}

.row .type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.row--tile,
.row--content {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.list--tiles .row--tile {
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  min-height: 4.5rem;
}

.row-meta {
  display: block;
  margin-top: 0.15rem;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.row {
  width: 100%;
  border: 0;
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: default;
  display: grid;
  gap: var(--fluent-space-sm);
}

.row:last-child {
  border-bottom: 0;
}

.row:hover {
  background: var(--fluent-color-fill-selected);
}

.row:focus-visible {
  background: var(--fluent-color-fill-selected);
  /* Distinct from a merely-selected row (.row--selected has no ring) so keyboard
     focus is perceivable; same ring language as .row--drop above. Editing the
     scoped rule directly — a global token rule here would be out-weighted by the
     scoped [data-v-*] selector. */
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: -2px;
}

.row--selected {
  background: var(--fluent-color-fill-selected);
}

/* 剪切态：图标与名称半透明，近似资源管理器待剪切外观。 */
.row--cut .kind,
.row--cut .name-block {
  opacity: 0.5;
}

.row--drop {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: -2px;
}

.list--drop {
  outline: 2px dashed var(--fluent-color-stroke-focus);
  outline-offset: -4px;
}

.kind {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--nav-icon-size, 16px);
  height: var(--nav-icon-size, 16px);
  flex-shrink: 0;
  color: var(--fluent-color-text-secondary);
}

.kind[data-kind="dir"] {
  color: var(--fluent-color-fill-accent);
}

/* Keep FluentIcon fallback at view size until shell icons arrive (AIA-267). */
.kind :deep(.fluent-icon) {
  width: var(--nav-icon-size, 16px);
  height: var(--nav-icon-size, 16px);
  font-size: var(--nav-icon-size, 16px);
}

/*
 * Special-entry glyphs (provider / bookmark / shortcut / recycle) are final
 * icons, not the grey `shell-icon-slot`. Accent tint makes the distinction
 * obvious; ordinary local rows keep the loading slot until their shell icon.
 */
.kind :deep(.entry-special-icon) {
  color: var(--fluent-color-fill-accent);
}

.shell-icon {
  width: var(--nav-icon-size, 16px);
  height: var(--nav-icon-size, 16px);
  object-fit: contain;
  flex-shrink: 0;
}

.banner-actionable {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-md);
}

.row--placeholder {
  pointer-events: none;
}

.kind--placeholder,
.name--placeholder,
.row-meta--placeholder,
.type--placeholder,
.size--placeholder,
.modified--placeholder {
  display: block;
  border-radius: var(--fluent-radius-sm);
  background: color-mix(in srgb, var(--fluent-color-text-secondary) 16%, transparent);
}

.kind--placeholder {
  width: var(--nav-icon-size, 16px);
  height: var(--nav-icon-size, 16px);
}

.name--placeholder {
  width: min(12rem, 70%);
  height: 0.85rem;
  margin-block: 0.2rem;
}

.list--icons .name--placeholder {
  width: 80%;
  margin-inline: auto;
}

.row-meta--placeholder {
  width: min(9rem, 55%);
  height: 0.7rem;
  margin-top: 0.25rem;
}

.type--placeholder,
.size--placeholder,
.modified--placeholder {
  width: 70%;
  height: 0.75rem;
  margin-block: 0.35rem;
}

.name-block {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.row-location {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  opacity: 0.72;
}

.inline-rename {
  /* 覆盖 fluent-control 的标准控件高度/内边距，使边框紧贴文字。 */
  min-width: 0;
  width: max-content;
  max-width: 100%;
  min-height: 0;
  height: auto;
  box-sizing: border-box;
  padding: 0 2px;
  border-radius: 2px;
  font: inherit;
  line-height: inherit;
  resize: none;
  /*
   * Overflow must scroll (not clip): mouse-drag selection auto-scrolls through
   * the field so every character is reachable. Hide scrollbars like Explorer.
   */
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  field-sizing: content;
  user-select: text;
  caret-color: var(--fluent-color-text-primary);
  cursor: text;
  scrollbar-width: none;
}

.inline-rename::-webkit-scrollbar {
  display: none;
}

.size {
  text-align: right;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.modified {
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.col-resize-tip {
  position: fixed;
  z-index: 1360;
  padding: 4px 10px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-control);
  box-shadow: var(--fluent-shadow-flyout);
  color: var(--fluent-color-text-primary);
  font-size: var(--fluent-font-size-caption);
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
}

.marquee {
  position: absolute;
  pointer-events: none;
  border: 1px solid var(--fluent-color-stroke-focus);
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 18%, transparent);
  z-index: 2;
}
</style>
