<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
import { computed, nextTick, onBeforeMount, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  checkForUpdates,
  startUpdateAutoCheck,
  UPDATE_TRAY_CHECK_EVENT,
} from "../../state/appUpdate.ts";
import { useI18n } from "vue-i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import CommandPanel from "../command/CommandPanel.vue";
import ActionTipHost from "../common/ActionTipHost.vue";
import ToastHost from "./ToastHost.vue";
import UpdateRecommendCard from "./UpdateRecommendCard.vue";
import TaskCenterHost from "./TaskCenterHost.vue";
import ConfirmDialogHost from "./ConfirmDialogHost.vue";
import NameConflictDialogHost from "./NameConflictDialogHost.vue";
import FlattenDialogHost from "./FlattenDialogHost.vue";
import MergeDialogHost from "./MergeDialogHost.vue";
import TransferErrorDialogHost from "./TransferErrorDialogHost.vue";
import {
  canRunFlatten,
  canRunMerge,
  runFlattenDialog,
  runMergeDialog,
} from "../../state/quickTools/operations.ts";
import DeleteFailureDialogHost from "./DeleteFailureDialogHost.vue";
import UnlockDialogHost from "./UnlockDialogHost.vue";
import PromptDialogHost from "./PromptDialogHost.vue";
import KnowledgeDocDialog from "../knowledge/KnowledgeDocDialog.vue";
import MarkdownDocumentDialog from "../markdown/MarkdownDocumentDialog.vue";
import FluentIcon from "../icons/FluentIcon.vue";
import HelpTourHost from "../../help/components/HelpTourHost.vue";
import TeachingTipHost from "../../help/components/TeachingTipHost.vue";
import {
  recordNativeDropDone,
  recordTabCloseMiddle,
  recordTabCloseX,
  recordTabDuplicateAltClick,
  recordTabMenuOpen,
  recordTabOpened,
  recordTabPinDblclick,
  recordTabReorderDone,
  recordTabSwitch,
  recordTabWheelEdgeDwell,
  recordTabWheelScrolled,
} from "../../help/tips/index.ts";
import FolderTree from "./FolderTree.vue";
import { toastError, toastInfo, toastSuccess } from "../../state/toast";
import { initTaskCenter } from "../../state/taskCenter";
import {
  acceptFolderDragOver,
  commitFolderDrop,
  createDropHoverScheduler,
  endDragSession,
  hideDropHint,
  noticeKeyForDropMode,
  TAB_DROP_HOVER_MS,
} from "../../state/dnd";
import DropHintOverlay from "./DropHintOverlay.vue";
import { SIDE_NAV_ITEMS, isSideNavActive, sideNavIcon, type SideNavItem } from "../../shell/sideNav";
import { buildAppCommands } from "../../commands/registry";
import { toggleCommandPanel, commandPanelOpen } from "../../state/commandPanel";
import { AI_ADDON_ENABLED } from "../../config/flavor.ts";
import {
  paletteVoiceActive,
  stopPaletteVoice,
  togglePaletteVoice,
  voicePhase,
} from "../../state/voiceInput.ts";
import { reloadWindow } from "../../state/uiReload";
import { UI_THEME_CHOICES, loadUiTheme, setUiTheme, uiThemeLabelKey } from "../../state/uiTheme";
import { getUiTheme, type UiTheme } from "../../state/uiChrome";
import { requestGlobalSearchFocus } from "../../state/globalSearch";
import {
  disposeGlobalShortcutRuntime,
  initGlobalShortcutRuntime,
} from "../../shortcuts/globalRuntime.ts";
import {
  ariaKeyshortcutsForId,
  dispatchShortcutEvent,
  effectiveChordLabelsForId,
  effectiveChordsForId,
  registerShortcutHandler,
  unregisterShortcutHandler,
} from "../../shortcuts/index.ts";
import {
  createGuideHoldController,
  guideBadgeForActionId,
  guideHighlightForActionIds,
} from "../../shortcuts/guideCore.ts";
import { shortcutGuideEnabled } from "../../state/shortcutGuide/index.ts";
import {
  isMacPlatform,
  platformAriaKeys,
  platformShortcutLabel,
} from "../../config/platform.ts";
import {
  FOCUS_CYCLE_ATTR,
  focusRegionElement,
  nextFocusRegion,
  regionFromElement,
} from "../../state/focusCycle";
import {
  activeWorkGroupId,
  bootstrapNavigatorOpenState,
  closeNavigatorTab,
  closeNavigatorTabsToRight,
  closeOtherNavigatorTabs,
  currentPath,
  flushOpenStatePersist,
  goUp,
  hydrateNavigatorListing,
  hydrateWorkGroups,
  listError,
  listLoading,
  listing,
  liveOpenState,
  navigateTo,
  openOrFocusNavigatorTab,
  newNavigatorTab,
  refreshActiveListing,
  rememberHydratedWorkGroups,
  reorderNavigatorTabs,
  stripTabs,
  switchNavigatorTab,
  switchNavigatorTabAdjacent,
  toggleNavigatorTabPin,
  type NavigatorEntry,
} from "../../state/navigatorBrowse";
import { stripSurroundingQuotes } from "../../state/fsPath.ts";
import {
  normalizeRestoredOpenState,
  openStateOpenOrFocusPath,
  type UserWorkGroupsDoc,
} from "../../state/openState";
import {
  beginHistoryNavigation,
  buildNavigatorBreadcrumbs,
  canGoBack,
  canGoForward,
  endHistoryNavigation,
  popBack,
  popForward,
} from "../../state/navHistory";
import { installBrowserNavGestureGuards } from "../../state/browserNavGestures";
import { revealChildOnAncestorJump } from "../../state/revealInNavigator";
import { requestFolderContextMenu } from "../../state/folderContextMenu";
import { requestProperties } from "../../state/propertiesRequest";
import { isVirtualEntryPath } from "../../state/virtualEntryInfo";
import { saveCurrentFolderViewNow } from "../../state/folderViewMemory";
import { favoritesDoc, loadFavorites } from "../../state/favorites";
import { quickAccessList, loadVisitStats, deleteVisit, clearVisits } from "../../state/visitStats";
import {
  GUIDE_PATH,
  drivesList,
  isGuidePath,
  loadNavigatorPlaces,
  resolveHomePath,
} from "../../state/guide";
import {
  ensureVolumesWatchStarted,
  syncPlatformCaps,
} from "../../state/volumeLifecycle";
import { isRecyclePath, RECYCLE_PATH } from "../../state/recycle";
import {
  getProviderQuery,
  isProviderPath,
  providerLeafName,
  PROVIDER_ROOT,
  withProviderQuery,
} from "../../state/provider";
import { selectedPaths } from "../../state/navigatorSelection";
import { formatBytes, selectionByteSize } from "../../state/formatBytes";
import {
  DEFAULT_WINDOW_MIN_HEIGHT_PX,
  dualPaneEnabled,
  navigateSecondary,
  openInSecondPane,
  secondaryPath,
  toggleDualPane,
  windowMinWidthForDualPane,
} from "../../state/dualPane";
import { activePane } from "../../state/dualPane";
import {
  loadNavigatorViewMode,
  NAVIGATOR_GROUP_FIELDS,
  NAVIGATOR_VIEW_MODES,
  navigatorGroupBy,
  navigatorGroupDirection,
  navigatorViewMode,
  setNavigatorGroupBy,
  setNavigatorGroupDirection,
  setNavigatorViewMode,
  viewModeLabelKey,
  groupFieldLabelKey,
  type NavigatorGroupField,
  type NavigatorViewMode,
} from "../../state/navigatorViewMode";
import {
  NAVIGATOR_SORT_COLUMNS,
  setSortColumn,
  setSortDirection,
  sortColumn,
  sortColumnLabelKey,
  sortDirection,
  type SortColumn,
  type SortDirection,
} from "../../state/navigatorSort";
import {
  activeWorkGroup,
  createWorkGroupFromLiveTabs,
  dismissWorkGroupSoftNotice,
  loadWorkGroupsChrome,
  pendingRenameWorkGroupId,
  saveActiveMembersFromTabsHard,
  silentSwitchWorkGroup,
  workGroupChromeBusy,
  workGroupChromeError,
  workGroupsDoc,
  workGroupSoftNotice,
} from "../../state/workGroup";
import {
  hideMainWindowToTray,
  loadCloseBehavior,
  permitWindowClose,
  persistCloseBehavior,
  quitApplication,
  type CloseBehavior,
} from "../../state/closeBehavior";
import {
  clearNavigatorFilter,
  focusNavigatorFilter,
  navigatorFilterQuery,
  primarySearchState,
  secondarySearchState,
} from "../../state/navigatorFilter";
import type { FolderSearchState } from "../../search/folderSearch";
import { loadShowHidden, showHiddenItems } from "../../state/showHidden";
import {
  MAX_DRILL_DEPTH,
  clearDrill,
  drillPaneState,
  enableDrill,
  isInsideDrillTree,
  primaryDrill,
  resolveDrillPane,
  setDrillDepth,
} from "../../state/navigatorDrill";
import {
  clearTypeFilter,
  closeTypeFilterDialog,
  collectTypeFacets,
  filterEntriesByType,
  toggleTypeFilterCategory,
  toggleTypeFilterDialog,
  toggleTypeFilterExtension,
  typeCategoryOverridesVersion,
  typeFilterActive,
  typeFilterCategories,
  typeFilterDialogOpen,
  typeFilterExtensions,
  typeFilterFacetEntries,
  typeCategoryLabelKey,
  type TypeFilterCategoryKey,
} from "../../state/navigatorTypeFilter";
import type { FluentGlyphId } from "../icons/glyphs";
import {
  DEFAULT_SIDENAV_WIDTH,
  MAX_SIDENAV_WIDTH,
  MIN_SIDENAV_WIDTH,
  applySidenavWidth,
  loadSidenavWidth,
  setSidenavWidth,
  sidenavWidth,
} from "../../state/sidenavWidth";
import {
  SIDENAV_COLLAPSED_WIDTH,
  loadSidenavCollapsed,
  sidenavCollapsed,
  toggleSidenavCollapsed,
} from "../../state/sidenavCollapse";
import {
  isTabPinned,
} from "../../state/tabPins";
import { workGroupDisplayName } from "../../state/workGroup";
import { scheduleAfterPaint, scheduleIdle } from "../../state/scheduleIdle";
import { startupMark } from "../../state/startupTiming";

const { t, locale } = useI18n();

type HealthPayload = {
  ok: boolean;
  name: string;
  version: string;
  identifier: string;
  aiAddon?: boolean;
};

const route = useRoute();
const router = useRouter();

const addressDraft = ref("");
const addressEditing = ref(false);
const activeTab = ref("navigator");
const health = ref<HealthPayload | null>(null);
const healthError = ref<string | null>(null);
const isMaximized = ref(false);
const maxHover = ref(false);
const placesMenuOpen = ref(false);
/** AIA-250: HTML5 file-drag highlight on a places/favorites folder row. */
const placesFileDropOver = ref<string | null>(null);
/** AIA-250: dwell then open the places popover while file-dragging. */
const placesHoverOpen = createDropHoverScheduler();
const workGroupMenuOpen = ref(false);
/** ADR 0034: hold-reveal 快捷键引导（仅 Navigator 路由生效）。 */
const guideModifier = ref<"ctrl" | "alt" | null>(null);
/** Alt 引导自动展开的工作组菜单（松开 Alt 时只收起这份）。 */
const workGroupGuideOpen = ref(false);
  const viewModeMenuOpen = ref(false);
  const sortMenuOpen = ref(false);
  const groupMenuOpen = ref(false);
/** Titlebar theme menu (left of the command palette, right of the drag region). */
const themeMenuOpen = ref(false);
/** Last applied `core.theme` — drives the menu checkmark. */
const activeTheme = ref<UiTheme>(getUiTheme());
const crumbMenuIndex = ref<number | null>(null);
const crumbSiblings = ref<Array<{ name: string; path: string }>>([]);
const crumbMenuLoading = ref(false);
const crumbMenuError = ref<string | null>(null);
const crumbMenuActivePath = ref<string | null>(null);
const crumbMenuStyle = ref<Record<string, string>>({});
/** File-drag highlight on a breadcrumb segment (indexed by crumb position). */
const crumbFileDropOver = ref<number | null>(null);
const closeConfirmOpen = ref(false);
const closeConfirmRemember = ref(true);
const closeConfirmBusy = ref(false);
const unlisteners: UnlistenFn[] = [];

const breadcrumbs = computed(() => {
  void locale.value;
  return buildNavigatorBreadcrumbs(
    currentPath.value,
    t("guide.rootLabel"),
    t("guide.providersRoot"),
  );
});
const isNavigatorRoute = computed(
  () => route.path === "/navigator" || route.path === "/",
);
const showingGuide = computed(() => isGuidePath(currentPath.value));
const providerQueryDrafts = reactive<Record<string, string>>({});
const providerQueryParams = computed(() => {
  if (!isProviderPath(currentPath.value)) return [];
  return listing.value?.requiredQuery ?? [];
});

/** 用当前路径上的 query 重置 Provider 查询条草稿。 */
function syncProviderQueryDrafts(path: string) {
  const next = getProviderQuery(path);
  for (const key of Object.keys(providerQueryDrafts)) {
    delete providerQueryDrafts[key];
  }
  Object.assign(providerQueryDrafts, next);
}

async function submitProviderQuery() {
  const params = providerQueryParams.value;
  if (!params.length) return;
  const patch: Record<string, string | null> = {};
  for (const param of params) {
    const value = (providerQueryDrafts[param.key] ?? "").trim();
    patch[param.key] = value ? value : null;
  }
  await ensureNavigatorRoute();
  await navigateTo(withProviderQuery(currentPath.value, patch));
}

function togglePlacesMenu() {
  workGroupMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  sortMenuOpen.value = false;
  groupMenuOpen.value = false;
  drillMenuOpen.value = false;
  closeTypeFilterDialog();
  if (placesMenuOpen.value) {
    closePlacesMenu();
  } else {
    placesMenuOpen.value = true;
  }
}

function clearPlacesFileDropHover() {
  placesFileDropOver.value = null;
  placesHoverOpen.clear();
}

function closePlacesMenu() {
  placesMenuOpen.value = false;
  clearPlacesFileDropHover();
}

/** Folder destinations only — files / guide / recycle / provider match tab reject rules. */
function placesAcceptsFileDrop(path: string | null | undefined, isDir: boolean): boolean {
  if (!isDir) return false;
  if (!path || !path.trim()) return false;
  if (isGuidePath(path) || isRecyclePath(path) || isProviderPath(path)) return false;
  return true;
}

function onPlacesMenuDragOver(event: DragEvent) {
  // Keep the gesture alive and open the popover after Explorer-like dwell.
  event.preventDefault();
  if (event.dataTransfer && !placesMenuOpen.value) {
    event.dataTransfer.dropEffect = "copy";
  }
  if (!placesMenuOpen.value) {
    placesHoverOpen.schedule("places-menu", () => {
      workGroupMenuOpen.value = false;
      viewModeMenuOpen.value = false;
      sortMenuOpen.value = false;
      groupMenuOpen.value = false;
      drillMenuOpen.value = false;
      closeTypeFilterDialog();
      placesMenuOpen.value = true;
    });
  }
}

function onPlacesMenuDragLeave(event: DragEvent) {
  const related = event.relatedTarget as Node | null;
  const root = event.currentTarget as HTMLElement | null;
  if (root && related && root.contains(related)) return;
  if (!placesMenuOpen.value) {
    placesHoverOpen.clear();
  }
}

function onPlacesItemDragOver(event: DragEvent, path: string, isDir: boolean) {
  if (!placesAcceptsFileDrop(path, isDir)) return;
  const mode = acceptFolderDragOver(event, path);
  if (mode == null) {
    placesFileDropOver.value = null;
    return;
  }
  placesFileDropOver.value = path;
}

function onPlacesItemDragLeave(event: DragEvent, path: string) {
  const related = event.relatedTarget as Node | null;
  const root = event.currentTarget as HTMLElement | null;
  if (root && related && root.contains(related)) return;
  hideDropHint(path);
  if (placesFileDropOver.value === path) {
    placesFileDropOver.value = null;
  }
}

async function onPlacesItemDrop(event: DragEvent, path: string, isDir: boolean, label: string) {
  placesFileDropOver.value = null;
  placesHoverOpen.clear();
  if (!placesAcceptsFileDrop(path, isDir)) return;
  const result = await commitFolderDrop(event, path);
  if (!result.ok) {
    if (result.error && result.error !== "empty") {
      toastError(result.error === "failed" ? t("contextMenu.opFailed") : result.error);
    }
    return;
  }
  if (result.mode && result.count != null) {
    toastSuccess(t(noticeKeyForDropMode(result.mode), { count: result.count, name: label }));
  }
  closePlacesMenu();
}

function toggleWorkGroupMenu() {
  placesMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  sortMenuOpen.value = false;
  groupMenuOpen.value = false;
  drillMenuOpen.value = false;
  closeTypeFilterDialog();
  workGroupMenuOpen.value = !workGroupMenuOpen.value;
  if (workGroupMenuOpen.value) {
    // Fresh disk read when opening the menu (startup hydrate is single-flight).
    void loadWorkGroupsChrome({ force: true });
  }
}

function closeWorkGroupMenu() {
  workGroupMenuOpen.value = false;
}

/* —— ADR 0034: hold-reveal 快捷键引导 —— */

function isEditableGuideTarget(target: unknown): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "input, textarea, select, [contenteditable='true'], [contenteditable='']",
    ),
  );
}

const guideHold = createGuideHoldController({
  revealDelayMs: 200,
  isEditableTarget: isEditableGuideTarget,
  onReveal: (modifier) => {
    guideModifier.value = modifier;
    if (
      modifier === "alt" &&
      isNavigatorRoute.value &&
      !workGroupMenuOpen.value &&
      !workGroupChromeBusy.value
    ) {
      workGroupGuideOpen.value = true;
      workGroupMenuOpen.value = true;
      void loadWorkGroupsChrome({ force: true }).catch(() => undefined);
    }
  },
  onHide: (modifier) => {
    guideModifier.value = null;
    if (modifier === "alt" && workGroupGuideOpen.value) {
      workGroupGuideOpen.value = false;
      closeWorkGroupMenu();
    }
  },
});

function onGuideKeydown(event: KeyboardEvent) {
  if (!shortcutGuideEnabled.value || !isNavigatorRoute.value) return;
  guideHold.handleKeydown(event);
}

function onGuideKeyup(event: KeyboardEvent) {
  guideHold.handleKeyup(event);
}

/** 标签条 Ctrl 徽标：仅引导中、组序号 ≤9 且生效绑定末位为数字时显示。 */
function tabGuideBadge(groupIndex: number): string | null {
  if (guideModifier.value !== "ctrl") return null;
  if (groupIndex < 0 || groupIndex > 8) return null;
  return guideBadgeForActionId(
    `navigator.jumpTab${groupIndex + 1}`,
    effectiveChordsForId,
  );
}

/** 工作组菜单 Alt 徽标：槽位生效绑定末位为数字/反引号时显示。 */
function workGroupGuideBadge(group: { id: string }): string | null {
  if (guideModifier.value !== "alt") return null;
  const slot = workGroupShortcutSlot(group.id);
  if (slot === null) return null;
  return guideBadgeForActionId(`workGroup.switch${slot}`, effectiveChordsForId);
}

/**
 * ADR 0034 二期高亮态：无数字序号的稳定锚点只标键名。候选动作按当前
 * 按住的修饰键择一（如地址栏 Ctrl 下显 Ctrl+L、Alt 下显 Alt+D）。
 */
function guideHighlight(...actionIds: string[]): string | null {
  if (guideModifier.value === null) return null;
  return guideHighlightForActionIds(
    actionIds,
    effectiveChordsForId,
    effectiveChordLabelsForId,
    guideModifier.value,
  );
}

function toggleViewModeMenu() {
  placesMenuOpen.value = false;
  workGroupMenuOpen.value = false;
  sortMenuOpen.value = false;
  groupMenuOpen.value = false;
  drillMenuOpen.value = false;
  closeTypeFilterDialog();
  viewModeMenuOpen.value = !viewModeMenuOpen.value;
}

function closeViewModeMenu() {
  viewModeMenuOpen.value = false;
}

/** 排序菜单（Win11 对齐）：字段单选 + 递增/递减单选。 */
function toggleSortMenu() {
  placesMenuOpen.value = false;
  workGroupMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  groupMenuOpen.value = false;
  drillMenuOpen.value = false;
  closeTypeFilterDialog();
  sortMenuOpen.value = !sortMenuOpen.value;
}

function closeSortMenu() {
  sortMenuOpen.value = false;
}

/**
 * Titlebar theme menu: one popover, three radio rows (light / dark / system).
 * The value lives in Settings (`core.theme`) — this is a shortcut to it, not a
 * second source of truth.
 */
function toggleThemeMenu() {
  const next = !themeMenuOpen.value;
  closeChromeMenus();
  themeMenuOpen.value = next;
  if (!next) return;
  // Re-read before painting the checkmark: Settings may have changed it.
  void loadUiTheme()
    .then((theme) => {
      activeTheme.value = theme;
    })
    .catch(() => undefined);
}

function closeThemeMenu() {
  themeMenuOpen.value = false;
}

function chooseTheme(theme: UiTheme) {
  activeTheme.value = theme;
  closeThemeMenu();
  void setUiTheme(theme)
    .then((applied) => {
      activeTheme.value = applied;
    })
    .catch((err) => {
      // Roll the checkmark back to the theme that is still in effect.
      activeTheme.value = getUiTheme();
      console.warn("theme switch failed", err);
    });
}

function chooseSortColumn(column: SortColumn) {
  setSortColumn(column);
  closeSortMenu();
}

function chooseSortDirection(direction: SortDirection) {
  setSortDirection(direction);
  closeSortMenu();
}

/** 分组菜单（Win11 对齐）：None/名称/修改日期/类型/大小 + 组方向单选。 */
function toggleGroupMenu() {
  placesMenuOpen.value = false;
  workGroupMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  sortMenuOpen.value = false;
  drillMenuOpen.value = false;
  closeTypeFilterDialog();
  groupMenuOpen.value = !groupMenuOpen.value;
}

function closeGroupMenu() {
  groupMenuOpen.value = false;
}

function chooseGroupField(field: NavigatorGroupField) {
  void setNavigatorGroupBy(field);
  closeGroupMenu();
}

function chooseGroupDirection(direction: SortDirection) {
  void setNavigatorGroupDirection(direction);
  closeGroupMenu();
}

/** 分组条件已勾选（≠ 无）：分组下拉按钮保持选中态。 */
const groupActive = computed(() => navigatorGroupBy.value !== "none");

/* ---------------------------------------------------------------------------
 * ADR 0031: drill-through — flatten the subfolders of the current directory
 * into one list.
 * ------------------------------------------------------------------------- */
const drillMenuOpen = ref(false);

/** The pane the toolbar acts on (the focused pane in dual-pane mode). */
const drillPane = computed(() =>
  resolveDrillPane(activePane.value, dualPaneEnabled.value),
);

/** Drill state of that pane. */
const drillState = computed(() => drillPaneState(drillPane.value));

/**
 * The depth the toolbar's pane is actually flattened at.
 *
 * Not the global `drillDepth` — that is only the *preferred* level for the
 * next activation. Each pane runs at the depth it was drilled with, so two
 * panes can drill at different levels at the same time.
 */
const drillPaneDepth = computed(() => drillState.value.depth.value);

/** Drill-through is live in the toolbar's pane (enabled and depth > 0). */
const drillActive = computed(
  () => drillState.value.enabled.value && drillPaneDepth.value > 0,
);

/**
 * Drill-through is live in the primary pane. The breadcrumb chip and the
 * status bar belong to the primary pane's context (the secondary pane has
 * its own path row and badge inside the Navigator view).
 */
const primaryDrillActive = computed(
  () => primaryDrill.enabled.value && primaryDrill.depth.value > 0,
);

/** Selectable depth levels (1..5). */
const DRILL_DEPTHS: number[] = Array.from(
  { length: MAX_DRILL_DEPTH },
  (_, index) => index + 1,
);

/** Slider ticks: 0 = off, then 1..MAX_DRILL_DEPTH. */
const DRILL_SLIDER_TICKS: number[] = Array.from(
  { length: MAX_DRILL_DEPTH + 1 },
  (_, index) => index,
);

/** Live slider position while the drill popover is open (0 = off). */
const drillSliderValue = ref(0);

/** Debounce tree walks while the slider is dragged across levels. */
let drillSliderTimer: ReturnType<typeof setTimeout> | null = null;

function currentDrillSliderValue(): number {
  return drillActive.value ? drillPaneDepth.value : 0;
}

function syncDrillSliderValue() {
  drillSliderValue.value = currentDrillSliderValue();
}

function clearDrillSliderTimer() {
  if (drillSliderTimer != null) {
    clearTimeout(drillSliderTimer);
    drillSliderTimer = null;
  }
}

function toggleDrillMenu() {
  placesMenuOpen.value = false;
  workGroupMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  sortMenuOpen.value = false;
  groupMenuOpen.value = false;
  closeTypeFilterDialog();
  drillMenuOpen.value = !drillMenuOpen.value;
  if (drillMenuOpen.value) syncDrillSliderValue();
  else clearDrillSliderTimer();
}

function closeDrillMenu() {
  clearDrillSliderTimer();
  drillMenuOpen.value = false;
}

/**
 * Flatten the focused pane at `depth`, keeping the current drill root so the
 * tree overview does not jump to the current path halfway through it.
 */
async function applyDrillDepth(depth: number) {
  const pane = drillPane.value;
  setDrillDepth(depth);
  const state = drillPaneState(pane);
  if (state.enabled.value && state.depth.value === depth) return;
  const root =
    state.enabled.value && state.root.value.trim()
      ? state.root.value
      : pane === "secondary"
        ? secondaryPath.value
        : currentPath.value;
  if (!root.trim() || isGuidePath(root)) return;
  await enableDrill(pane, root, depth);
}

/**
 * Pick a depth level: remember it and drill the tree. Changing the level
 * keeps the drill root — the tree overview must not jump to the current
 * position halfway through it.
 */
async function chooseDrillDepth(depth: number) {
  closeDrillMenu();
  await applyDrillDepth(depth);
}

/**
 * Apply the slider: 0 turns drill-through off; 1..5 flattens that many
 * subfolder levels. The popover stays open so the user can keep adjusting.
 */
async function commitDrillSlider(raw: number) {
  const depth = Math.min(MAX_DRILL_DEPTH, Math.max(0, Math.round(raw)));
  drillSliderValue.value = depth;
  if (depth <= 0) {
    if (drillState.value.enabled.value) clearDrill(drillPane.value);
    return;
  }
  await applyDrillDepth(depth);
}

function onDrillSliderInput(event: Event) {
  const next = Number((event.target as HTMLInputElement).value);
  drillSliderValue.value = Number.isFinite(next) ? next : 0;
  clearDrillSliderTimer();
  drillSliderTimer = setTimeout(() => {
    drillSliderTimer = null;
    void commitDrillSlider(drillSliderValue.value);
  }, 160);
}

function onDrillSliderChange(event: Event) {
  clearDrillSliderTimer();
  const next = Number((event.target as HTMLInputElement).value);
  void commitDrillSlider(Number.isFinite(next) ? next : 0);
}

function chooseDrillSliderTick(depth: number) {
  clearDrillSliderTimer();
  void commitDrillSlider(depth);
}

/** Turn drill-through off (shared by the breadcrumb chip and the menu). */
function chooseDrillOff() {
  clearDrill(drillPane.value);
  closeDrillMenu();
}

/* Quick Tools (ADR 0046): the 快捷工具 popover hosts 穿透 + 拆解 + 合并. */
const quickToolsFlattenEnabled = computed(() => canRunFlatten());
const quickToolsMergeEnabled = computed(() => canRunMerge());

function chooseFlattenTool() {
  closeDrillMenu();
  void runFlattenDialog();
}

function chooseMergeTool() {
  closeDrillMenu();
  void runMergeDialog();
}

/** Turn drill-through off for the primary pane (breadcrumb chip). */
function choosePrimaryDrillOff() {
  clearDrill("primary");
  closeDrillMenu();
}

/** Tabs inside the drilled tree get a "· Drill" suffix (the tab strip is primary-pane context). */
function tabDrillSuffix(path: string): string {
  if (!primaryDrill.enabled.value) return "";
  const root = primaryDrill.root.value;
  if (!root || !isInsideDrillTree(path, root)) return "";
  return t("chrome.drillTabSuffix");
}

/* ---------------------------------------------------------------------------
 * Type filter — major categories + specific types collected dynamically from
 * the pane's current rows. The dialog is a toolbar popover; the selection
 * lives in the shared navigatorTypeFilter state.
 * ------------------------------------------------------------------------- */

const TYPE_CATEGORY_GLYPHS: Record<TypeFilterCategoryKey, FluentGlyphId> = {
  folder: "folder",
  image: "picture",
  video: "video",
  audio: "musicNote",
  document: "document",
  archive: "library",
  code: "code",
  other: "board",
};

/** Dynamic facets of the current rows (only present categories/types). */
const typeFacets = computed(() => {
  // Registry overrides (Settings → File types) are module-level state; the
  // version ref makes facets re-collect after the mapping changes.
  void typeCategoryOverridesVersion.value;
  return collectTypeFacets(typeFilterFacetEntries.value);
});

/** Categories whose specific-type chip grid is expanded in the dialog. */
const expandedTypeCategories = ref<string[]>([]);

function toggleTypeFilterMenu() {
  placesMenuOpen.value = false;
  workGroupMenuOpen.value = false;
  viewModeMenuOpen.value = false;
  sortMenuOpen.value = false;
  groupMenuOpen.value = false;
  drillMenuOpen.value = false;
  toggleTypeFilterDialog();
}

function closeTypeFilterMenu() {
  closeTypeFilterDialog();
}

function chooseTypeFilterClear() {
  clearTypeFilter();
}

function typeCategoryLabel(key: string): string {
  return t(typeCategoryLabelKey(key));
}

function typeCategoryGlyph(key: string): FluentGlyphId {
  return (
    TYPE_CATEGORY_GLYPHS[key as TypeFilterCategoryKey] ?? "board"
  );
}

function typeCategoryChecked(key: string): boolean {
  return typeFilterCategories.value.includes(key);
}

function typeCategoryExpanded(key: string): boolean {
  return expandedTypeCategories.value.includes(key);
}

function toggleTypeCategoryExpanded(key: string) {
  const next = expandedTypeCategories.value;
  expandedTypeCategories.value = next.includes(key)
    ? next.filter((entry) => entry !== key)
    : [...next, key];
}

function typeExtensionChecked(ext: string): boolean {
  return typeFilterExtensions.value.includes(ext);
}

function chooseViewMode(mode: NavigatorViewMode) {
  void setNavigatorViewMode(mode);
  closeViewModeMenu();
}

/**
 * Toolbar "view settings" button: open the properties panel on the current
 * folder and reveal its per-folder view config section.
 */
const canOpenViewSettings = computed(
  () => Boolean(currentPath.value) && !isVirtualEntryPath(currentPath.value),
);

function openViewSettings() {
  if (!canOpenViewSettings.value) return;
  requestProperties(currentPath.value, "view");
}

/**
 * "Save current folder view" — the toolbar dropdown counterpart of the
 * properties panel's Save button. Both go through the same shared action, so
 * they capture the same live refs (view mode / sort / grouping).
 */
const canSaveFolderView = computed(
  () => Boolean(currentPath.value) && !isVirtualEntryPath(currentPath.value),
);

async function onSaveCurrentFolderView() {
  if (!canSaveFolderView.value) return;
  try {
    await saveCurrentFolderViewNow(
      currentPath.value,
      t("chrome.saveCurrentFolderViewDone"),
    );
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
    return;
  }
  closeSortMenu();
  closeGroupMenu();
  closeViewModeMenu();
  closeTypeFilterMenu();
}

function closeCrumbMenu() {
  crumbMenuIndex.value = null;
  crumbSiblings.value = [];
  crumbMenuLoading.value = false;
  crumbMenuError.value = null;
  crumbMenuActivePath.value = null;
  crumbMenuStyle.value = {};
}

function positionCrumbMenu(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const menuWidth = Math.min(288, window.innerWidth * 0.7);
  let left = rect.left;
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuWidth - 8);
  }
  crumbMenuStyle.value = {
    position: "fixed",
    top: `${Math.round(rect.bottom + 4)}px`,
    left: `${Math.round(left)}px`,
    zIndex: "120",
  };
}

function closeChromeMenus() {
  closePlacesMenu();
  closeWorkGroupMenu();
  closeViewModeMenu();
  closeSortMenu();
  closeGroupMenu();
  closeDrillMenu();
  closeTypeFilterMenu();
  closeThemeMenu();
  closeCrumbMenu();
  closeTabContextMenu();
}

function pathKey(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

async function toggleCrumbMenu(
  index: number,
  parentPath: string,
  event?: MouseEvent,
) {
  closePlacesMenu();
  closeWorkGroupMenu();
  closeDrillMenu();
  closeTypeFilterMenu();
  if (crumbMenuIndex.value === index) {
    closeCrumbMenu();
    return;
  }
  const anchor =
    event?.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : document.querySelector<HTMLElement>(`[data-crumb-chevron="${index}"]`);
  if (anchor) positionCrumbMenu(anchor);
  crumbMenuIndex.value = index;
  crumbSiblings.value = [];
  crumbMenuError.value = null;
  crumbMenuLoading.value = true;
  const crumb = breadcrumbs.value[index];
  const next = breadcrumbs.value[index + 1];
  crumbMenuActivePath.value = next?.path ?? null;

  // Root segment → Windows-style places: Home, drives, Recent, Favorites.
  if (crumb?.kind === "root") {
    try {
      await loadNavigatorPlaces();
      const home = await resolveHomePath();
      const items: Array<{ name: string; path: string }> = [
        { name: t("chrome.home"), path: home },
      ];
      for (const drive of drivesList.value) {
        items.push({
          name: t("guide.drive", { letter: drive.letter }),
          path: drive.path,
        });
      }
      for (const recent of quickAccessList.value) {
        items.push({
          name: `${t("guide.sections.recent")}: ${quickAccessLabel(recent.path)}`,
          path: recent.path,
        });
      }
      for (const fav of favoritesDoc.value.favorites) {
        items.push({
          name: `${t("favorites.label")}: ${favoriteLabel(fav.path)}`,
          path: fav.path,
        });
      }
      crumbSiblings.value = items;
    } catch (err) {
      crumbMenuError.value = err instanceof Error ? err.message : String(err);
    } finally {
      crumbMenuLoading.value = false;
    }
    return;
  }

  try {
    const listing = hydrateNavigatorListing(
      await invoke("navigator_list", { path: parentPath }),
    );
    crumbSiblings.value = listing.entries
      .filter((entry) => entry.kind === "dir")
      .map((entry) => ({ name: entry.name, path: entry.path }));
  } catch (err) {
    crumbMenuError.value = err instanceof Error ? err.message : String(err);
  } finally {
    crumbMenuLoading.value = false;
  }
}

async function onCrumbSibling(path: string) {
  closeCrumbMenu();
  addressEditing.value = false;
  await ensureNavigatorRoute();
  await navigateTo(path);
}

async function openPlacesPath(path: string) {
  closePlacesMenu();
  await ensureNavigatorRoute();
  await openOrFocusNavigatorTab(path);
}

/** Hover close button on a Quick Access row: forget just this path (menu stays open). */
function onRemoveQuickAccess(path: string) {
  void deleteVisit(path);
}

/** "Clear recent visits": drop the whole history (menu stays open). */
function onClearQuickAccess() {
  void clearVisits();
}

async function onSilentSwitchWorkGroup(targetId: string) {
  closeWorkGroupMenu();
  await ensureNavigatorRoute();
  const result = await silentSwitchWorkGroup(targetId);
  if (result?.requireSavePrompt || workGroupChromeError.value === "REQUIRE_SAVE_PROMPT") {
    workGroupChromeError.value = t("workGroups.errorSavePrompt");
  }
}

/**
 * 工作组快捷键顺序：默认组固定占 Alt+`，其余按列表排序依次后排 Alt+1…9。
 * 数组下标即快捷键槽位（0=默认）。
 */
const workGroupsInShortcutOrder = computed(() => {
  const groups = workGroupsDoc.value?.workGroups ?? [];
  return [
    ...groups.filter((group) => group.isDefault),
    ...groups.filter((group) => !group.isDefault),
  ];
});

/** 工作组对应的快捷键槽位（0…9；超出可绑定范围返回 null）。 */
function workGroupShortcutSlot(groupId: string): number | null {
  const slot = workGroupsInShortcutOrder.value.findIndex(
    (group) => group.id === groupId,
  );
  return slot >= 0 && slot <= 9 ? slot : null;
}

/** 按工作组快捷键槽位切换（0=默认，1…9=其余按排序；超出则忽略）。 */
async function onSilentSwitchWorkGroupBySlot(slot: number) {
  const target = workGroupsInShortcutOrder.value[slot];
  if (!target) return;
  if (target.id === activeWorkGroupId.value) return;
  await onSilentSwitchWorkGroup(target.id);
}

/** Fixed x+N group: still resolved through the registry so it can never go stale. */
function workGroupChordLabel(group: { id: string }): string | null {
  const slot = workGroupShortcutSlot(group.id);
  if (slot === null) return null;
  return effectiveChordLabelsForId(`workGroup.switch${slot}`)[0] ?? null;
}

/** Tooltip action id for a group; empty when the group sits beyond the Alt+`/Alt+1…9 slots. */
function workGroupActionTipId(groupId: string): string {
  const slot = workGroupShortcutSlot(groupId);
  return slot === null ? "" : `workGroup.switch${slot}`;
}

async function onSaveMembersFromTabs() {
  closeWorkGroupMenu();
  await saveActiveMembersFromTabsHard();
}

async function onCreateWorkGroupFromTabs() {
  closeWorkGroupMenu();
  const newId = await createWorkGroupFromLiveTabs();
  if (!newId) return;
  // 跳到工作组配置页并让新工作组直接进入改名状态。
  pendingRenameWorkGroupId.value = newId;
  if (route.path !== "/work-groups") {
    await router.push("/work-groups");
  }
}

async function openWorkGroupsPage() {
  closeWorkGroupMenu();
  if (route.path !== "/work-groups") {
    await router.push("/work-groups");
  }
  await nextTick();
  // Focus Work Groups UI when already on route (or after navigation settles).
  requestAnimationFrame(() => {
    const target =
      document.querySelector<HTMLElement>("#work-groups-page-title") ??
      document.querySelector<HTMLElement>(
        ".fluent-page .master-list [tabindex='0']",
      );
    target?.focus?.();
  });
}

async function focusCurrentFolderSearch() {
  if (route.path !== "/navigator" && route.path !== "/") {
    await router.push("/navigator");
    await nextTick();
  }
  focusNavigatorFilter();
}

async function ensureNavigatorThenGoUp() {
  if (route.path !== "/navigator") {
    await router.push("/navigator");
  }
  await goUp();
}

const panelCommands = computed(() => {
  void locale.value;
  return buildAppCommands({
    router,
    ensureNavigatorThenGoUp,
    refreshHealth: loadHealth,
    reloadWindow,
    t: (key) => t(key),
  });
});

/** 地址栏编辑期间监听框外 pointerdown；仅点击/快捷键结束，失焦不退出。 */
let addressOutsideListening = false;

function armAddressOutsideListener() {
  if (addressOutsideListening) return;
  addressOutsideListening = true;
  window.addEventListener("pointerdown", onAddressOutsidePointerDown, true);
}

function disarmAddressOutsideListener() {
  if (!addressOutsideListening) return;
  addressOutsideListening = false;
  window.removeEventListener("pointerdown", onAddressOutsidePointerDown, true);
}

function exitAddressEditing() {
  disarmAddressOutsideListener();
  addressEditing.value = false;
  addressDraft.value = currentPath.value;
}

/**
 * 地址栏：在输入框外按下才结束编辑（还原草稿）；Go 按钮交给表单提交；
 * 鼠标移出或短暂失焦不结束。
 */
function onAddressOutsidePointerDown(event: PointerEvent) {
  if (!addressEditing.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  const input = document.getElementById("address-input");
  const goButton = document.querySelector(".navigator-chrome .address-go");
  if (input?.contains(target) || goButton?.contains(target)) return;
  exitAddressEditing();
}

function focusAddressBar() {
  addressEditing.value = true;
  addressDraft.value = currentPath.value;
  armAddressOutsideListener();
  requestAnimationFrame(() => {
    const input = document.getElementById("address-input");
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  });
}

function cycleChromeFocus(reverse = false) {
  const current = regionFromElement(document.activeElement);
  let next = nextFocusRegion(current, reverse);
  for (let i = 0; i < 4; i += 1) {
    const host = document.querySelector<HTMLElement>(`[${FOCUS_CYCLE_ATTR}="${next}"]`);
    if (host && host.offsetParent !== null) {
      focusRegionElement(host);
      return;
    }
    next = nextFocusRegion(next, reverse);
  }
}

async function onGoBack() {
  const leaving = currentPath.value;
  const target = popBack(leaving);
  if (!target) return;
  await ensureNavigatorRoute();
  beginHistoryNavigation();
  try {
    await navigateTo(target);
  } finally {
    endHistoryNavigation();
  }
  // 后退回到上级目录时，保持刚离开的子目录选中（Explorer 习惯）。
  await revealChildOnAncestorJump(leaving, target);
}

async function onGoForward() {
  const leaving = currentPath.value;
  const target = popForward(leaving);
  if (!target) return;
  await ensureNavigatorRoute();
  beginHistoryNavigation();
  try {
    await navigateTo(target);
  } finally {
    endHistoryNavigation();
  }
  await revealChildOnAncestorJump(leaving, target);
}

async function onBreadcrumb(path: string) {
  addressEditing.value = false;
  await ensureNavigatorRoute();
  const leaving = currentPath.value;
  await navigateTo(path);
  // 点击上级面包屑：选中当前路径上紧邻被点击目录的子目录（Explorer 习惯）。
  await revealChildOnAncestorJump(leaving, path);
}

async function onRootCrumb() {
  // 引导页仅有根面包屑：点击应进入地址栏编辑，而非再次 navigateTo（会克隆 Open State）。
  if (isGuidePath(currentPath.value)) {
    focusAddressBar();
    return;
  }
  addressEditing.value = false;
  await ensureNavigatorRoute();
  await navigateTo(GUIDE_PATH);
}

/** Real folder segments only — drop-to-move target aligned with tabs / Places. */
function crumbAcceptsFileDrop(crumb: { path: string; kind?: string }): boolean {
  if (crumb.kind === "root") return false;
  const path = crumb.path;
  if (!path || !path.trim()) return false;
  if (isGuidePath(path) || isRecyclePath(path) || isProviderPath(path)) return false;
  if (path.toLowerCase().startsWith("afm://")) return false;
  return true;
}

function onCrumbFileDragOver(event: DragEvent, index: number, crumb: { path: string; kind?: string; label: string }) {
  if (!crumbAcceptsFileDrop(crumb)) return;
  const mode = acceptFolderDragOver(event, crumb.path, {
    hintTarget: crumb.label,
    hintKey: `crumb:${index}`,
  });
  crumbFileDropOver.value = mode == null ? null : index;
}

function onCrumbFileDragLeave(event: DragEvent, index: number) {
  const related = event.relatedTarget as Node | null;
  const root = event.currentTarget as HTMLElement | null;
  if (root && related && root.contains(related)) return;
  hideDropHint(`crumb:${index}`);
  if (crumbFileDropOver.value === index) {
    crumbFileDropOver.value = null;
  }
}

async function onCrumbFileDrop(event: DragEvent, crumb: { path: string; kind?: string; label: string }) {
  crumbFileDropOver.value = null;
  if (!crumbAcceptsFileDrop(crumb)) return;
  const result = await commitFolderDrop(event, crumb.path);
  if (!result.ok) {
    if (result.error && result.error !== "empty") {
      toastError(result.error === "failed" ? t("contextMenu.opFailed") : result.error);
    }
    return;
  }
  if (result.mode && result.count != null) {
    toastSuccess(t(noticeKeyForDropMode(result.mode), { count: result.count, name: crumb.label }));
  }
}

/** Path segment = folder: same directory context menu as a list dir entry. */
function onBreadcrumbContextMenu(event: MouseEvent, crumb: { path: string; kind?: string }) {
  if (crumb.kind === "root") return;
  event.preventDefault();
  event.stopPropagation();
  closeChromeMenus();
  requestFolderContextMenu(crumb.path, event.clientX, event.clientY);
}

function favoriteLabel(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

function quickAccessLabel(path: string): string {
  return favoriteLabel(path);
}

function onGlobalKeydown(event: KeyboardEvent) {
  // Debug builds keep F12 / Ctrl+Shift+I after the WebView2 browser
  // accelerator keys were disabled at the source (webview_accelerators.rs):
  // the keys now reach the DOM, so forward them to the backend DevTools
  // command. Release builds keep the handler dead (env stripped by Vite).
  if (
    import.meta.env.DEV &&
    (event.key === "F12" ||
      (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "i"))
  ) {
    void invoke("open_devtools");
    event.preventDefault();
    return;
  }
  if (event.key === "Escape" && closeConfirmOpen.value) {
    cancelCloseConfirm();
    event.preventDefault();
    return;
  }
  if (
    event.key === "Escape" &&
    isNavigatorRoute.value &&
    navigatorFilterQuery.value.trim()
  ) {
    clearNavigatorFilter();
    event.preventDefault();
    return;
  }
  if (
    event.key === "Escape" &&
    (placesMenuOpen.value ||
      workGroupMenuOpen.value ||
      viewModeMenuOpen.value ||
      sortMenuOpen.value ||
      groupMenuOpen.value ||
      drillMenuOpen.value ||
      themeMenuOpen.value ||
      typeFilterDialogOpen.value ||
      crumbMenuIndex.value !== null ||
      tabContextGroupIndex.value !== null)
  ) {
    closeChromeMenus();
    event.preventDefault();
    return;
  }
  if (dispatchShortcutEvent(event)) {
    event.preventDefault();
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (
    !placesMenuOpen.value &&
    !workGroupMenuOpen.value &&
    !viewModeMenuOpen.value &&
    !sortMenuOpen.value &&
    !groupMenuOpen.value &&
    !drillMenuOpen.value &&
    !themeMenuOpen.value &&
    !typeFilterDialogOpen.value &&
    crumbMenuIndex.value === null &&
    tabContextGroupIndex.value === null
  ) {
    return;
  }
  const target = event.target;
  if (!(target instanceof Node)) return;
  const placesRoot = document.getElementById("navigator-places-menu");
  const wgRoot = document.getElementById("navigator-work-group-menu");
  const viewRoot = document.getElementById("navigator-view-mode-menu");
  const sortRoot = document.getElementById("navigator-sort-menu");
  const groupRoot = document.getElementById("navigator-group-menu");
  const drillRoot = document.getElementById("navigator-drill-menu");
  const typeFilterRoot = document.getElementById("navigator-type-filter-menu");
  const themeRoot = document.getElementById("titlebar-theme-menu");
  const crumbBar = document.getElementById("navigator-crumb-menu");
  const crumbFlyout = document.getElementById("navigator-crumb-siblings");
  const tabMenu = document.getElementById("navigator-tab-context-menu");
  const tabSendMenu = document.getElementById("navigator-tab-send-submenu");
  if (placesMenuOpen.value && placesRoot && !placesRoot.contains(target)) {
    closePlacesMenu();
  }
  if (workGroupMenuOpen.value && wgRoot && !wgRoot.contains(target)) {
    closeWorkGroupMenu();
  }
  if (viewModeMenuOpen.value && viewRoot && !viewRoot.contains(target)) {
    closeViewModeMenu();
  }
  if (sortMenuOpen.value && sortRoot && !sortRoot.contains(target)) {
    closeSortMenu();
  }
  if (groupMenuOpen.value && groupRoot && !groupRoot.contains(target)) {
    closeGroupMenu();
  }
  if (drillMenuOpen.value && drillRoot && !drillRoot.contains(target)) {
    closeDrillMenu();
  }
  if (themeMenuOpen.value && themeRoot && !themeRoot.contains(target)) {
    closeThemeMenu();
  }
  if (
    typeFilterDialogOpen.value &&
    typeFilterRoot &&
    !typeFilterRoot.contains(target)
  ) {
    closeTypeFilterMenu();
  }
  if (
    tabContextGroupIndex.value !== null &&
    !tabMenu?.contains(target) &&
    !tabSendMenu?.contains(target)
  ) {
    closeTabContextMenu();
  }
  if (crumbMenuIndex.value !== null) {
    const inBar = crumbBar?.contains(target);
    const inFlyout = crumbFlyout?.contains(target);
    if (!inBar && !inFlyout) closeCrumbMenu();
  }
}

function registerShellShortcuts() {
  registerShortcutHandler("commandPanel.toggle", () => {
    // 面板已开且录音中：开关快捷键 = 结束录音并转写，不关面板（Esc 仍是取消不出文本）。
    if (
      commandPanelOpen.value &&
      paletteVoiceActive.value &&
      voicePhase.value === "recording"
    ) {
      void stopPaletteVoice();
      return;
    }
    toggleCommandPanel();
  });
  /** ADR 0018：Ctrl+M 仅在搜索面板打开时切语音（Core 包 / 面板关闭时静默）。 */
  registerShortcutHandler("commandPanel.voiceToggle", () => {
    if (!AI_ADDON_ENABLED || !commandPanelOpen.value) return;
    void togglePaletteVoice();
  });
  registerShortcutHandler("discovery.globalSearch", () => {
    // Ctrl+Shift+F opens Settings → Search (Discovery probe). Folder search is Ctrl+E / F3.
    requestGlobalSearchFocus();
    if (route.path !== "/settings/discovery") {
      void router.push("/settings/discovery");
    }
  });
  registerShortcutHandler("navigator.folderSearch", () => {
    void focusCurrentFolderSearch();
  });
  registerShortcutHandler("navigator.folderSearchF3", () => {
    void focusCurrentFolderSearch();
  });
  registerShortcutHandler("navigator.goUp", () => {
    void ensureNavigatorThenGoUp();
  });
  registerShortcutHandler("navigator.newTab", () => {
    void onNewNavigatorTab();
  });
  registerShortcutHandler("navigator.nextTabGroup", () => {
    void onSwitchNavigatorTabAdjacent("next");
  });
  registerShortcutHandler("navigator.prevTabGroup", () => {
    void onSwitchNavigatorTabAdjacent("previous");
  });
  registerShortcutHandler("navigator.back", () => {
    void onGoBack();
  });
  registerShortcutHandler("navigator.forward", () => {
    void onGoForward();
  });
  registerShortcutHandler("navigator.backCtrlAlt", () => {
    void onGoBack();
  });
  registerShortcutHandler("navigator.forwardCtrlAlt", () => {
    void onGoForward();
  });
  registerShortcutHandler("navigator.backBrowser", () => {
    void onGoBack();
  });
  registerShortcutHandler("navigator.forwardBrowser", () => {
    void onGoForward();
  });
  registerShortcutHandler("chrome.focusAddress", () => {
    focusAddressBar();
  });
  registerShortcutHandler("chrome.focusAddressAltD", () => {
    focusAddressBar();
  });
  registerShortcutHandler("chrome.focusAddressF4", () => {
    focusAddressBar();
  });
  registerShortcutHandler("chrome.focusCycle", () => {
    cycleChromeFocus(false);
  });
  registerShortcutHandler("chrome.focusCycleReverse", () => {
    cycleChromeFocus(true);
  });
  registerShortcutHandler("view.settings", () => {
    void router.push("/settings");
  });
  registerShortcutHandler("view.shortcuts", () => {
    void router.push("/settings/shortcuts");
  });
  registerShortcutHandler("view.work-groups", () => {
    void openWorkGroupsPage();
  });
  for (let workGroupNumber = 0; workGroupNumber <= 9; workGroupNumber += 1) {
    const slot = workGroupNumber;
    registerShortcutHandler(`workGroup.switch${slot}`, () => {
      void onSilentSwitchWorkGroupBySlot(slot);
    });
  }
}

function unregisterShellShortcuts() {
  for (const id of [
    "commandPanel.toggle",
    "commandPanel.voiceToggle",
    "discovery.globalSearch",
    "navigator.folderSearch",
    "navigator.folderSearchF3",
    "navigator.goUp",
    "navigator.newTab",
    "navigator.nextTabGroup",
    "navigator.prevTabGroup",
    "navigator.back",
    "navigator.forward",
    "navigator.backCtrlAlt",
    "navigator.forwardCtrlAlt",
    "navigator.backBrowser",
    "navigator.forwardBrowser",
    "chrome.focusAddress",
    "chrome.focusAddressAltD",
    "chrome.focusAddressF4",
    "chrome.focusCycle",
    "chrome.focusCycleReverse",
    "view.settings",
    "view.shortcuts",
    "view.work-groups",
    "workGroup.switch0",
    "workGroup.switch1",
    "workGroup.switch2",
    "workGroup.switch3",
    "workGroup.switch4",
    "workGroup.switch5",
    "workGroup.switch6",
    "workGroup.switch7",
    "workGroup.switch8",
    "workGroup.switch9",
  ]) {
    unregisterShortcutHandler(id);
  }
}

const navItems = SIDE_NAV_ITEMS;

watch(
  currentPath,
  (path) => {
    addressDraft.value = path;
    syncProviderQueryDrafts(path);
  },
  { immediate: true },
);

watch(isNavigatorRoute, (onNavigator) => {
  if (!onNavigator) {
    closeChromeMenus();
    clearNavigatorFilter();
  }
});

watch(workGroupSoftNotice, (notice) => {
  if (!notice) return;
  const p = notice.openedMemberPaths;
  toastInfo(
    t("workGroups.softSync", {
      paths: p.length > 1 ? `${p[0]} (+${p.length - 1})` : (p[0] ?? ""),
    }),
  );
  dismissWorkGroupSoftNotice();
});

watch(workGroupChromeError, (err) => {
  if (!err || err === "REQUIRE_SAVE_PROMPT") return;
  toastError(err);
});

/** AIA-252: raise/restore OS window min-width when dual pane toggles. */
async function applyDualPaneWindowMinWidth(enabled: boolean): Promise<void> {
  try {
    const win = getCurrentWindow();
    const minW = windowMinWidthForDualPane(enabled);
    // Windows/Tauri v2 side effect: setMinSize on a *maximized* window silently
    // un-maximizes it and restores to the saved normal rect — the window visibly
    // jumps position whenever dual pane is toggled. A maximized window is
    // already full-width, so an OS min-width has no effect right now; skip it
    // entirely and let the isMaximized watcher re-apply once the window is
    // restored to a resizable state.
    if (await win.isMaximized()) return;
    await win.setMinSize(new LogicalSize(minW, DEFAULT_WINDOW_MIN_HEIGHT_PX));
    if (!enabled) return;
    const factor = await win.scaleFactor();
    const physical = await win.innerSize();
    const logicalW = physical.width / factor;
    const logicalH = physical.height / factor;
    if (logicalW < minW) {
      await win.setSize(
        new LogicalSize(minW, Math.max(logicalH, DEFAULT_WINDOW_MIN_HEIGHT_PX)),
      );
    }
  } catch (err) {
    console.error("dual-pane window min size failed", err);
  }
}

watch(
  dualPaneEnabled,
  (enabled) => {
    void applyDualPaneWindowMinWidth(enabled);
  },
  { immediate: true },
);

// Re-assert the dual-pane min-width when a previously-maximized window is
// restored to a resizable size (the toggle above is a no-op while maximized).
watch(isMaximized, (maximized) => {
  if (!maximized) void applyDualPaneWindowMinWidth(dualPaneEnabled.value);
});

const freeDiskText = ref("");

async function refreshFreeDisk(path: string) {
  if (
    !path ||
    isGuidePath(path) ||
    isRecyclePath(path) ||
    isProviderPath(path) ||
    path.toLowerCase().startsWith("afm://")
  ) {
    freeDiskText.value = "";
    return;
  }
  try {
    const info = await invoke<{ freeBytes: number; totalBytes: number }>("navigator_disk_space", {
      path,
    });
    freeDiskText.value = t("chrome.freeSpace", { size: formatBytes(info.freeBytes) });
  } catch {
    freeDiskText.value = "";
  }
}

watch(
  currentPath,
  (path) => {
    // AIA-259: free-disk status is non-critical; defer past content first paint.
    scheduleAfterPaint(() => {
      void refreshFreeDisk(path);
    });
  },
  { immediate: true },
);

function folderSearchText(state: FolderSearchState): string {
  switch (state.status) {
    case "idle": return "";
    case "loading": return t("navigator.filterSearching");
    case "failed": return t("navigator.filterFailed", { reason: state.reason });
    case "unsupported": return t("navigator.filterUnsupported");
    case "ready": {
      const count = state.result.entries.length;
      if (state.result.truncated) return t("navigator.filterTruncated", { count });
      return count ? t("navigator.filterStatus", { count }) : t("navigator.filterEmpty");
    }
  }
}

const folderSearchNotices = computed(() => {
  if (!navigatorFilterQuery.value.trim()) return [];
  const panes = [
    { label: "navigator.filterPrimary", state: primarySearchState.value },
    { label: "navigator.filterSecondary", state: secondarySearchState.value },
  ];
  return panes.filter(({ state }, index) => {
    if (index === 1 && !dualPaneEnabled.value) return false;
    if (state.status === "failed" || state.status === "unsupported") return true;
    // 主栏的空结果和截断提示由列表显示。
    return index === 1 && state.status === "ready" &&
      (state.result.truncated || !state.result.entries.length);
  });
});

/** Files-like primary status (item counts) — left side of the shell status bar. */
const browseStatusText = computed(() => {
  void locale.value;
  if (route.path !== "/navigator") return "";
  if (navigatorFilterQuery.value.trim()) {
    return folderSearchText(dualPaneEnabled.value && activePane.value === "secondary"
      ? secondarySearchState.value
      : primarySearchState.value);
  }
  if (showingGuide.value) return t("guide.status");
  if (listLoading.value) return t("chrome.navigatorLoading");
  if (listError.value === "PROVIDER_SEARCH_BLOCKED") {
    return t("providers.searchBlocked");
  }
  if (listError.value) return t("chrome.navigatorError");
  if (primaryDrillActive.value) {
    // ADR 0031: in drill-through mode the counts come from the flattened rows,
    // plus how many subfolders they came from. An active type filter narrows
    // the counts to the visible rows.
    const entries = typeFilteredDrillEntries();
    const dirs = entries.filter((entry) => entry.kind === "dir").length;
    const files = entries.length - dirs;
    const parts = [
      t("chrome.navigatorCounts", { dirs, files }),
      t("chrome.drillSources", {
        count: primaryDrill.sourceDirCount.value,
      }),
    ];
    if (primaryDrill.limitReached.value) {
      parts.push(
        t("chrome.drillLimited", { limit: primaryDrill.limit.value }),
      );
    }
    if (typeFilterActive.value) {
      parts.push(t("navigator.typeFilterStatus", { count: entries.length }));
    }
    if (selectedPaths.value.length) {
      const bytes = selectionByteSize(selectedPaths.value, entries);
      parts.push(
        t("chrome.selectionStatus", {
          count: selectedPaths.value.length,
          size: formatBytes(bytes),
        }),
      );
    }
    if (freeDiskText.value) parts.push(freeDiskText.value);
    return parts.join(" · ");
  }
  if (listing.value) {
    const filtered = typeFilteredListingEntries();
    const dirs = typeFilterActive.value
      ? filtered.filter((entry) => entry.kind === "dir").length
      : listing.value.dirCount;
    const files = typeFilterActive.value ? filtered.length - dirs : listing.value.fileCount;
    const parts = [t("chrome.navigatorCounts", { dirs, files })];
    if (typeFilterActive.value) {
      parts.push(t("navigator.typeFilterStatus", { count: filtered.length }));
    }
    if (selectedPaths.value.length) {
      const bytes = selectionByteSize(selectedPaths.value, filtered);
      parts.push(
        t("chrome.selectionStatus", {
          count: selectedPaths.value.length,
          size: formatBytes(bytes),
        }),
      );
    }
    if (freeDiskText.value) parts.push(freeDiskText.value);
    return parts.join(" · ");
  }
  return t("navigator.noPath");
});

/** Primary drill rows narrowed by the type filter (status bar counts). */
function typeFilteredDrillEntries(): NavigatorEntry[] {
  const entries = primaryDrill.entries.value;
  if (!typeFilterActive.value) return entries;
  return filterEntriesByType(
    entries,
    typeFilterCategories.value,
    typeFilterExtensions.value,
  );
}

/** Primary listing rows narrowed by the type filter (status bar counts). */
function typeFilteredListingEntries(): NavigatorEntry[] {
  const entries = listing.value?.entries ?? [];
  if (!typeFilterActive.value) return entries;
  return filterEntriesByType(
    entries,
    typeFilterCategories.value,
    typeFilterExtensions.value,
  );
}

const healthStatusText = computed(() => {
  void locale.value;
  if (healthError.value) return t("chrome.healthError");
  if (health.value?.ok) {
    return t("chrome.healthOk", { version: health.value.version });
  }
  return t("chrome.healthPending");
});

async function loadHealth() {
  healthError.value = null;
  try {
    health.value = await invoke<HealthPayload>("health_get");
  } catch (err) {
    health.value = null;
    healthError.value = err instanceof Error ? err.message : String(err);
  }
}

async function submitAddress() {
  disarmAddressOutsideListener();
  addressEditing.value = false;
  if (route.path !== "/navigator") {
    await router.push("/navigator");
  }
  let target = stripSurroundingQuotes(addressDraft.value);
  if (target.includes("%")) {
    try {
      target = await invoke<string>("navigator_expand_path", { path: target });
    } catch {
      /* keep typed path */
    }
  }
  await navigateTo(target);
}

/**
 * 粘贴带引号的路径（Explorer「复制为路径」/ 命令行补全）时先剥掉包裹引号再插入，
 * 地址框里直接显示可用路径；正文内部的引号不受影响。
 */
function onAddressPaste(event: ClipboardEvent) {
  const pasted = event.clipboardData?.getData("text");
  if (!pasted) return;
  const cleaned = stripSurroundingQuotes(pasted);
  if (cleaned === pasted) return;
  event.preventDefault();
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  const caret = input?.selectionStart ?? addressDraft.value.length;
  const anchor = input?.selectionEnd ?? caret;
  const next = addressDraft.value.slice(0, caret) + cleaned + addressDraft.value.slice(anchor);
  addressDraft.value = next;
  queueMicrotask(() => {
    if (!input) return;
    input.selectionStart = input.selectionEnd = caret + cleaned.length;
  });
}

/**
 * 短暂失焦（窗口切换/焦点被抢走）不退出地址编辑；拉回焦点。
 * 正式退出：Enter 提交 / Esc 取消 / 框外 pointerdown 还原。
 */
function onAddressBlur(event: FocusEvent) {
  // Allow Tab / programmatic focus to leave while editing; only reclaim when
  // focus would drop to a non-focusable target (outside pointer-down commits separately).
  if (event.relatedTarget) return;
  queueMicrotask(() => {
    if (!addressEditing.value) return;
    const input = document.getElementById("address-input");
    if (!(input instanceof HTMLInputElement) || document.activeElement === input) {
      return;
    }
    input.focus({ preventScroll: true });
  });
}

function onRefreshListing() {
  if (!isNavigatorRoute.value) return;
  refreshActiveListing();
  if (dualPaneEnabled.value && secondaryPath.value.trim()) {
    void navigateSecondary(secondaryPath.value);
  }
}

async function onGoUp() {
  if (route.path !== "/navigator") {
    await router.push("/navigator");
  }
  await goUp();
}

async function refreshMaximized() {
  try {
    isMaximized.value = await getCurrentWindow().isMaximized();
  } catch {
    isMaximized.value = false;
  }
}

async function minimizeWindow() {
  try {
    await getCurrentWindow().minimize();
  } catch (err) {
    console.error("window minimize failed", err);
  }
}

async function toggleMaximizeWindow() {
  try {
    await getCurrentWindow().toggleMaximize();
    await refreshMaximized();
  } catch (err) {
    console.error("window toggleMaximize failed", err);
  }
}

async function closeWindow() {
  try {
    await getCurrentWindow().close();
  } catch (err) {
    console.error("window close failed", err);
  }
}

async function applyCloseAction(action: Exclude<CloseBehavior, "ask">) {
  closeConfirmBusy.value = true;
  try {
    if (closeConfirmRemember.value) {
      await persistCloseBehavior(action);
    }
    closeConfirmOpen.value = false;
    await flushOpenStatePersist();
    if (action === "tray") {
      await hideMainWindowToTray();
      return;
    }
    await quitApplication();
  } catch (err) {
    console.error("close action failed", err);
  } finally {
    closeConfirmBusy.value = false;
  }
}

function cancelCloseConfirm() {
  if (closeConfirmBusy.value) return;
  closeConfirmOpen.value = false;
}

async function handleCloseRequested(event: { preventDefault: () => void }) {
  if (permitWindowClose.value) {
    await flushOpenStatePersist();
    return;
  }
  event.preventDefault();
  const behavior = await loadCloseBehavior();
  if (behavior === "tray") {
    await flushOpenStatePersist();
    await hideMainWindowToTray();
    return;
  }
  if (behavior === "quit") {
    await flushOpenStatePersist();
    await quitApplication();
    return;
  }
  // Ask: flush now so a later force-kill still keeps tabs.
  await flushOpenStatePersist();
  closeConfirmRemember.value = true;
  closeConfirmOpen.value = true;
}

/** Drop plugin boot sentinel / any fixed ghost titlebar so Fluent caption receives clicks. */
function reclaimFluentTitlebar() {
  document.getElementById("afm-frame-boot")?.remove();
  for (const el of document.querySelectorAll("[data-tauri-frame-tb]")) {
    if (el.classList.contains("titlebar")) continue;
    const pos = window.getComputedStyle(el).position;
    if (pos === "fixed" || el.id === "afm-frame-boot") {
      el.remove();
    }
  }
}

function isNavActive(item: SideNavItem) {
  return isSideNavActive(item, route.path);
}

function openTab(id: string, path: string) {
  activeTab.value = id;
  void router.push(path);
}

function tabLabel(path: string) {
  if (isGuidePath(path)) return t("guide.tabName");
  if (isRecyclePath(path)) return t("recycleBin.tabName");
  if (isProviderPath(path)) {
    if (path.trim().toLowerCase() === PROVIDER_ROOT) {
      return t("guide.providersRoot");
    }
    return providerLeafName(path) || t("nav.providers");
  }
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

async function ensureNavigatorRoute() {
  activeTab.value = "navigator";
  if (route.path !== "/navigator") {
    await router.push("/navigator");
  }
}

async function onSwitchNavigatorTab(groupIndex: number) {
  await ensureNavigatorRoute();
  await switchNavigatorTab(groupIndex);
}

async function onSwitchNavigatorTabAdjacent(direction: "next" | "previous") {
  const fromId =
    stripTabs.value.find(
      (tab) => tab.groupIndex === liveOpenState.value.currentTabGroupIndex,
    )?.id ?? "";
  await ensureNavigatorRoute();
  await switchNavigatorTabAdjacent(direction);
  const toId =
    stripTabs.value.find(
      (tab) => tab.groupIndex === liveOpenState.value.currentTabGroupIndex,
    )?.id ?? "";
  if (fromId && toId && fromId !== toId) {
    recordTabSwitch({
      fromId,
      toId,
      existingBoth: true,
      tabCount: stripTabs.value.length,
    });
  }
}

/** AIA-237: drag the sidenav / folder-tree edge to widen path labels. */
const sidenavResizing = ref(false);
let sidenavResizeStartX = 0;
let sidenavResizeStartWidth = DEFAULT_SIDENAV_WIDTH;

function onSidenavResizeStart(event: PointerEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  sidenavResizing.value = true;
  sidenavResizeStartX = event.clientX;
  sidenavResizeStartWidth = sidenavWidth.value;
  const target = event.currentTarget;
  if (target instanceof HTMLElement) {
    target.setPointerCapture(event.pointerId);
  }
  window.addEventListener("pointermove", onSidenavResizeMove);
  window.addEventListener("pointerup", onSidenavResizeEnd);
  window.addEventListener("pointercancel", onSidenavResizeEnd);
}

function onSidenavResizeMove(event: PointerEvent) {
  if (!sidenavResizing.value) return;
  const delta = event.clientX - sidenavResizeStartX;
  applySidenavWidth(sidenavResizeStartWidth + delta, window.innerWidth);
}

function onSidenavResizeEnd() {
  if (!sidenavResizing.value) return;
  sidenavResizing.value = false;
  window.removeEventListener("pointermove", onSidenavResizeMove);
  window.removeEventListener("pointerup", onSidenavResizeEnd);
  window.removeEventListener("pointercancel", onSidenavResizeEnd);
  setSidenavWidth(sidenavWidth.value, window.innerWidth);
}

function onSidenavSplitterKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 32 : 8;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    setSidenavWidth(sidenavWidth.value - step, window.innerWidth);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    setSidenavWidth(sidenavWidth.value + step, window.innerWidth);
  } else if (event.key === "Home") {
    event.preventDefault();
    setSidenavWidth(MIN_SIDENAV_WIDTH, window.innerWidth);
  } else if (event.key === "End") {
    event.preventDefault();
    setSidenavWidth(MAX_SIDENAV_WIDTH, window.innerWidth);
  }
}

/** Rendered sidenav width: the fixed rail when collapsed, else the resized width. */
const sidenavRenderWidth = computed(() =>
  sidenavCollapsed.value ? SIDENAV_COLLAPSED_WIDTH : sidenavWidth.value,
);

/** Fold the product menu to an icon rail (tree hidden) or expand it back. */
function onToggleSidenavCollapsed() {
  toggleSidenavCollapsed();
}

const tabDragFrom = ref<number | null>(null);
const tabDragOver = ref<number | null>(null);
/** AIA-242: HTML5 file-drag highlight on a tab (separate from pointer reorder). */
const tabFileDropOver = ref<number | null>(null);
/** Suppress click / +new-tab after a real drag (capture-loss can retarget click onto +). */
const tabDragMoved = ref(false);
/** 拖起浮层：跟随指针的标签预览。 */
const tabDragPreview = ref<{
  label: string;
  pinned: boolean;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
} | null>(null);
/** 落地插入线：目标标签左侧或右侧。 */
const tabDropEdge = ref<"before" | "after" | null>(null);
/** 刚落地的标签 id，用于短促落地动画。 */
const tabLandedId = ref<string | null>(null);
/** 标签上暂留满 500ms 自动切换，与树/Places 的 Explorer 节奏一致。 */
const tabHoverActivate = createDropHoverScheduler(TAB_DROP_HOVER_MS);

/** Pointer-based reorder — HTML5 DnD is unreliable in WebView2 chrome areas. */
const TAB_DRAG_THRESHOLD_PX = 6;
const TAB_DRAG_CLICK_SUPPRESS_MS = 200;
const TAB_LAND_ANIM_MS = 280;
let tabPointerId: number | null = null;
let tabPointerStartX = 0;
let tabPointerStartY = 0;
/** Stable identity across live Open State updates (never trust stale indices alone). */
let tabPointerFromId: string | null = null;
let tabReorderBusy = false;
let tabClickSuppressTimer: ReturnType<typeof setTimeout> | null = null;
let tabLandedTimer: ReturnType<typeof setTimeout> | null = null;

function clearTabFileDropHover() {
  tabFileDropOver.value = null;
  tabHoverActivate.clear();
}

function tabAcceptsFileDrop(path: string | null | undefined): boolean {
  if (!path || !path.trim()) return false;
  if (isGuidePath(path) || isRecyclePath(path) || isProviderPath(path)) return false;
  return true;
}

function onTabFileDragOver(event: DragEvent, groupIndex: number) {
  // Pointer tab-reorder owns the gesture — don't fight it.
  if (tabPointerId != null) return;
  const tab = stripTabs.value.find((item) => item.groupIndex === groupIndex);
  if (!tab || !tabAcceptsFileDrop(tab.path)) return;
  const mode = acceptFolderDragOver(event, tab.path, {
    hintTarget: tab.name || tabLabel(tab.path),
    hintKey: `tab:${groupIndex}`,
  });
  if (mode == null) {
    clearTabFileDropHover();
    return;
  }
  tabFileDropOver.value = groupIndex;
  if (liveOpenState.value.currentTabGroupIndex !== groupIndex) {
    tabHoverActivate.schedule(`tab:${groupIndex}`, () => {
      void switchNavigatorTab(groupIndex);
    });
  } else {
    tabHoverActivate.clear();
  }
}

function onTabFileDragLeave(event: DragEvent, groupIndex: number) {
  const related = event.relatedTarget as Node | null;
  const root = event.currentTarget as HTMLElement | null;
  if (root && related && root.contains(related)) return;
  if (tabFileDropOver.value === groupIndex) {
    hideDropHint(`tab:${groupIndex}`);
    clearTabFileDropHover();
  }
}

async function onTabFileDrop(event: DragEvent, groupIndex: number) {
  clearTabFileDropHover();
  const tab = stripTabs.value.find((item) => item.groupIndex === groupIndex);
  if (!tab || !tabAcceptsFileDrop(tab.path)) return;
  const result = await commitFolderDrop(event, tab.path);
  if (!result.ok) {
    if (result.error && result.error !== "empty") {
      toastError(result.error === "failed" ? t("contextMenu.opFailed") : result.error);
    }
    return;
  }
  if (result.mode && result.count != null) {
    const name = tab.name || tabLabel(tab.path);
    toastSuccess(t(noticeKeyForDropMode(result.mode), { count: result.count, name }));
  }
  recordNativeDropDone();
  if (liveOpenState.value.currentTabGroupIndex !== groupIndex) {
    await switchNavigatorTab(groupIndex);
  } else {
    refreshActiveListing();
  }
}

function clearTabPointerListeners() {
  window.removeEventListener("pointermove", onTabPointerMove);
  window.removeEventListener("pointerup", onTabPointerUp);
  window.removeEventListener("pointercancel", onTabPointerUp);
  tabPointerId = null;
}

function clearTabDragPreview() {
  tabDragPreview.value = null;
  tabDropEdge.value = null;
}

function armTabClickSuppress() {
  tabDragMoved.value = true;
  if (tabClickSuppressTimer != null) clearTimeout(tabClickSuppressTimer);
  tabClickSuppressTimer = setTimeout(() => {
    tabDragMoved.value = false;
    tabClickSuppressTimer = null;
  }, TAB_DRAG_CLICK_SUPPRESS_MS);
}

function armTabLanded(tabId: string) {
  if (tabLandedTimer != null) clearTimeout(tabLandedTimer);
  tabLandedId.value = tabId;
  tabLandedTimer = setTimeout(() => {
    tabLandedId.value = null;
    tabLandedTimer = null;
  }, TAB_LAND_ANIM_MS);
}

function beginTabDragPreview(event: PointerEvent, groupIndex: number) {
  const tab = stripTabs.value.find((item) => item.groupIndex === groupIndex);
  if (!tab) return;
  const el = document.querySelector<HTMLElement>(
    `[data-tab-group-index="${groupIndex}"]`,
  );
  if (!el) return;
  const rect = el.getBoundingClientRect();
  tabDragPreview.value = {
    label: tab.name || tabLabel(tab.path),
    pinned: isTabPinned(tab.id),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    x: event.clientX,
    y: event.clientY,
  };
}

function updateTabDragPreview(event: PointerEvent) {
  const preview = tabDragPreview.value;
  if (!preview) return;
  tabDragPreview.value = {
    ...preview,
    x: event.clientX,
    y: event.clientY,
  };
}

function dropEdgeFor(from: number, to: number): "before" | "after" {
  return from < to ? "after" : "before";
}

/** Explorer/browser muscle: middle-click a tab closes it (button 1 fires auxclick, not click). */
function onTabAuxClick(event: MouseEvent, groupIndex: number): void {
  if (event.button !== 1) return;
  void onCloseNavigatorTab(event, groupIndex).then(() => {
    recordTabCloseMiddle();
  });
}

/** Explicit × click: standard alternative to middle-click close (counted for A3). */
async function onTabCloseClick(event: Event, groupIndex: number): Promise<void> {
  await onCloseNavigatorTab(event, groupIndex);
  recordTabCloseX(stripTabs.value.length);
}

function onTabPointerDown(event: PointerEvent, groupIndex: number) {
  if (event.button !== 0) return;
  if (event.target instanceof Element && event.target.closest(".tab-close")) {
    return;
  }
  // Reset any half-finished gesture (duplicate window listeners → duplicate reorders).
  clearTabPointerListeners();
  const tab = stripTabs.value[groupIndex];
  if (!tab) return;

  tabPointerId = event.pointerId;
  tabPointerFromId = tab.id;
  tabPointerStartX = event.clientX;
  tabPointerStartY = event.clientY;
  tabDragFrom.value = groupIndex;
  tabDragOver.value = null;
  // Do not clear suppress mid-gesture if a prior drag just finished.
  if (tabClickSuppressTimer == null) {
    tabDragMoved.value = false;
  }
  // No setPointerCapture: Vue remount after reorder retargets click onto neighboring + tab.
  window.addEventListener("pointermove", onTabPointerMove);
  window.addEventListener("pointerup", onTabPointerUp);
  window.addEventListener("pointercancel", onTabPointerUp);
}

function tabIndexAtPoint(clientX: number, clientY: number): number | null {
  const nodes = document.querySelectorAll<HTMLElement>("[data-tab-group-index]");
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      const idx = Number(node.dataset.tabGroupIndex);
      return Number.isFinite(idx) ? idx : null;
    }
  }
  return null;
}

function currentFromIndex(): number {
  if (!tabPointerFromId) return -1;
  return stripTabs.value.findIndex((tab) => tab.id === tabPointerFromId);
}

function onTabPointerMove(event: PointerEvent) {
  if (tabPointerId !== event.pointerId || !tabPointerFromId) return;
  const dist = Math.hypot(
    event.clientX - tabPointerStartX,
    event.clientY - tabPointerStartY,
  );
  if (!tabDragMoved.value) {
    if (dist < TAB_DRAG_THRESHOLD_PX) return;
    tabDragMoved.value = true;
    const startFrom = currentFromIndex();
    if (startFrom >= 0) beginTabDragPreview(event, startFrom);
  } else {
    updateTabDragPreview(event);
  }
  const from = currentFromIndex();
  tabDragFrom.value = from >= 0 ? from : null;
  const idx = tabIndexAtPoint(event.clientX, event.clientY);
  if (idx == null || idx === from) {
    tabDragOver.value = null;
    tabDropEdge.value = null;
    return;
  }
  tabDragOver.value = idx;
  tabDropEdge.value = from >= 0 ? dropEdgeFor(from, idx) : null;
}

async function onTabPointerUp(event: PointerEvent) {
  if (tabPointerId !== event.pointerId) return;
  const fromId = tabPointerFromId;
  const to = tabDragOver.value;
  const moved = tabDragMoved.value;
  clearTabPointerListeners();
  tabDragFrom.value = null;
  tabDragOver.value = null;
  clearTabDragPreview();
  tabPointerFromId = null;

  if (moved) {
    // Prevent the post-drag click (often retargeted onto + new tab after DOM shuffle).
    event.preventDefault();
    armTabClickSuppress();
  }

  if (!moved || !fromId || to == null || tabReorderBusy) return;
  const from = stripTabs.value.findIndex((tab) => tab.id === fromId);
  if (from < 0 || from === to) return;
  tabReorderBusy = true;
  try {
    await reorderNavigatorTabs(from, to);
    recordTabReorderDone();
    armTabLanded(fromId);
  } finally {
    tabReorderBusy = false;
  }
}

/** A tab is "clipped" when the hidden-scrollbar strip cuts it at either edge. */
function isClippedTabTarget(event: MouseEvent): boolean {
  const strip = tabstripRef.value;
  if (!strip) return false;
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) return false;
  const tabRect = target.getBoundingClientRect();
  const stripRect = strip.getBoundingClientRect();
  return tabRect.left < stripRect.left - 1 || tabRect.right > stripRect.right + 1;
}

async function onTabClick(event: MouseEvent, groupIndex: number) {
  if (tabDragMoved.value) return;
  if (event.altKey) {
    await duplicateNavigatorTab(groupIndex);
    recordTabDuplicateAltClick();
    return;
  }
  const strip = tabstripRef.value;
  const clippedTab = strip ? isClippedTabTarget(event) : false;
  const overflow = Boolean(strip && strip.scrollWidth > strip.clientWidth);
  const fromId =
    stripTabs.value.find(
      (tab) => tab.groupIndex === liveOpenState.value.currentTabGroupIndex,
    )?.id ?? "";
  const toId = stripTabs.value.find((tab) => tab.groupIndex === groupIndex)?.id ?? "";
  await onSwitchNavigatorTab(groupIndex);
  if (fromId && toId && fromId !== toId) {
    recordTabSwitch({
      fromId,
      toId,
      existingBoth: true,
      tabCount: stripTabs.value.length,
      clippedTab,
      overflow,
    });
  }
}

function onToggleTabPin(tabId: string) {
  // FIL-68 / FIL-79：固定后追加进最左固定块并持久化路径；取消固定则留在原位成为普通块首。
  toggleNavigatorTabPin(tabId);
  recordTabPinDblclick();
}

const tabContextPinned = computed<boolean>(() => {
  const idx = tabContextGroupIndex.value;
  if (idx == null) return false;
  const tab = stripTabs.value.find((item) => item.groupIndex === idx);
  return Boolean(tab && isTabPinned(tab.id));
});

function onToggleTabPinFromContext() {
  const idx = tabContextGroupIndex.value;
  const tab = idx != null ? stripTabs.value.find((item) => item.groupIndex === idx) : null;
  closeTabContextMenu();
  if (!tab) return;
  // 菜单固定只说明功能已知（pullExposed 已由打开菜单记录），不算双击手势毕业。
  toggleNavigatorTabPin(tab.id);
}

/** Tab strip is a horizontal scroll container (see .tabstrip). The native
 *  scrollbar is hidden, so vertical wheel is mapped to horizontal scroll. */
const tabstripRef = ref<HTMLElement | null>(null);

function onTabstripWheel(event: WheelEvent) {
  const el = tabstripRef.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  // Native horizontal intent (trackpad swipe / shift-wheel) already scrolls.
  if (event.deltaX !== 0) return;
  cancelTabstripEdgeDwell();
  const before = el.scrollLeft;
  el.scrollLeft += event.deltaY;
  event.preventDefault();
  if (el.scrollLeft !== before) {
    recordTabWheelScrolled();
  }
}

/** A4 safe anchor: pointer resting on the overflow fade edge (not on a tab). */
const TABSTRIP_EDGE_DWELL_MS = 450;
let tabstripEdgeDwellTimer: number | null = null;
let tabstripEdgeOverflowing = false;

function cancelTabstripEdgeDwell(): void {
  if (tabstripEdgeDwellTimer != null) {
    window.clearTimeout(tabstripEdgeDwellTimer);
    tabstripEdgeDwellTimer = null;
  }
}

function onTabstripPointerMove(event: PointerEvent): void {
  const el = tabstripRef.value;
  if (!el || tabDragMoved.value) return;
  const overflow = el.scrollWidth > el.clientWidth;
  if (!overflow) {
    cancelTabstripEdgeDwell();
    return;
  }
  const rect = el.getBoundingClientRect();
  const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  const canLeft = el.scrollLeft > 1;
  const nearRight = canRight && event.clientX >= rect.right - 24;
  const nearLeft = canLeft && event.clientX <= rect.left + 24;
  const onEdge = nearRight || nearLeft;
  if (!onEdge) {
    cancelTabstripEdgeDwell();
    return;
  }
  if (tabstripEdgeDwellTimer != null && tabstripEdgeOverflowing === overflow) return;
  cancelTabstripEdgeDwell();
  tabstripEdgeOverflowing = overflow;
  tabstripEdgeDwellTimer = window.setTimeout(() => {
    tabstripEdgeDwellTimer = null;
    recordTabWheelEdgeDwell(true);
  }, TABSTRIP_EDGE_DWELL_MS);
}

function onTabstripPointerLeave(): void {
  cancelTabstripEdgeDwell();
}

/** Keep the active tab visible after switching / closing tabs in a narrow
 *  window, where it may otherwise sit off the edge of the scroll strip. */
async function scrollActiveTabIntoView() {
  await nextTick();
  const active = tabstripRef.value?.querySelector<HTMLElement>(".tab--active");
  active?.scrollIntoView({ inline: "nearest", block: "nearest" });
}

watch(
  () => [
    liveOpenState.value.currentTabGroupIndex,
    stripTabs.value.length,
  ] as const,
  () => {
    void scrollActiveTabIntoView();
  },
);

const tabContextGroupIndex = ref<number | null>(null);
const tabContextStyle = ref<Record<string, string>>({});
const tabSendSubmenuOpen = ref(false);
const tabSendSubmenuStyle = ref<Record<string, string>>({});
let tabSendCloseTimer: ReturnType<typeof setTimeout> | null = null;

const tabContextCanCloseOthers = computed(() => {
  const idx = tabContextGroupIndex.value;
  return idx != null && stripTabs.value.length > 1;
});

const tabContextCanCloseRight = computed(() => {
  const idx = tabContextGroupIndex.value;
  return idx != null && idx < stripTabs.value.length - 1;
});

/** 「复制标签」与「在第二窗口打开」都需要目标标签有真实路径（FIL-74）。 */
const tabContextHasPath = computed(() => {
  const idx = tabContextGroupIndex.value;
  if (idx == null) return false;
  const tab = stripTabs.value.find((item) => item.groupIndex === idx);
  return Boolean(tab?.path?.trim());
});

/** 标签右键「发送到工作组」：只列其他组，当前组不出现。 */
const tabContextOtherWorkGroups = computed(() =>
  (workGroupsDoc.value?.workGroups ?? [])
    .filter((group) => group.id !== activeWorkGroupId.value)
    .map((group) => ({
      id: group.id,
      name: workGroupDisplayName(group, t("workGroups.defaultName")),
    })),
);

const tabContextCanSend = computed(
  () => tabContextHasPath.value && tabContextOtherWorkGroups.value.length > 0,
);

function clearTabSendCloseTimer() {
  if (tabSendCloseTimer != null) {
    clearTimeout(tabSendCloseTimer);
    tabSendCloseTimer = null;
  }
}

function closeTabSendSubmenu() {
  clearTabSendCloseTimer();
  tabSendSubmenuOpen.value = false;
}

function scheduleTabSendClose() {
  clearTabSendCloseTimer();
  tabSendCloseTimer = setTimeout(() => {
    tabSendCloseTimer = null;
    tabSendSubmenuOpen.value = false;
  }, 220);
}

function onTabSendRowLeave() {
  scheduleTabSendClose();
}

function onTabSendSubmenuEnter() {
  clearTabSendCloseTimer();
}

function onTabSendSubmenuLeave() {
  scheduleTabSendClose();
}

function closeTabContextMenu() {
  tabContextGroupIndex.value = null;
  tabContextStyle.value = {};
  closeTabSendSubmenu();
}

function placeTabSendSubmenu(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const width = 200;
  const height = Math.max(80, tabContextOtherWorkGroups.value.length * 34 + 16);
  const pad = 8;
  let left = rect.right - 6;
  if (left + width > window.innerWidth - pad) {
    left = Math.max(pad, rect.left - width + 6);
  }
  let top = rect.top;
  if (top + height > window.innerHeight - pad) {
    top = Math.max(pad, window.innerHeight - height - pad);
  }
  tabSendSubmenuStyle.value = {
    position: "fixed",
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    zIndex: "1201",
  };
}

function openTabSendSubmenu(event: Event) {
  if (!tabContextCanSend.value) return;
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLElement)) return;
  clearTabSendCloseTimer();
  // Position before mount so the flyout never flashes at (0,0).
  placeTabSendSubmenu(anchor);
  tabSendSubmenuOpen.value = true;
}

function onTabContextMouseOver(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (!target.closest("[data-tab-send-row]")) closeTabSendSubmenu();
}

/** 悬停子菜单：把标签写进目标组的 openState，不切换当前工作组。 */
async function onSendTabToWorkGroup(workGroupId: string) {
  const idx = tabContextGroupIndex.value;
  const path =
    idx != null
      ? stripTabs.value.find((item) => item.groupIndex === idx)?.path?.trim()
      : "";
  const group = workGroupsDoc.value?.workGroups.find((item) => item.id === workGroupId);
  closeTabContextMenu();
  if (!path || !group) return;
  try {
    // 目标组的 openState 以磁盘为准；force 读取避免用到过期的 hydrate 缓存。
    const doc = await hydrateWorkGroups({ force: true });
    const target = doc.workGroups.find((item) => item.id === workGroupId);
    if (!target) {
      toastError(t("contextMenu.opFailed"));
      return;
    }
    const restored = normalizeRestoredOpenState(target.openState);
    const nextOpen = openStateOpenOrFocusPath(restored, path).state;
    // 只改目标组：active group / liveOpenState 完全不动，因此不会触发工作组切换。
    const nextDoc = await invoke<UserWorkGroupsDoc>("work_groups_save_open_state", {
      workGroupId,
      liveOpenState: nextOpen,
    });
    rememberHydratedWorkGroups(nextDoc);
    workGroupsDoc.value = nextDoc;
    toastSuccess(
      t("chrome.sentTabToWorkGroup", {
        name: workGroupDisplayName(target, t("workGroups.defaultName")),
      }),
    );
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

function onTabContextMenu(event: MouseEvent, groupIndex: number) {
  event.preventDefault();
  event.stopPropagation();
  closeChromeMenus();
  if (!Number.isInteger(groupIndex) || groupIndex < 0) return;
  recordTabMenuOpen();
  tabContextGroupIndex.value = groupIndex;
  const menuWidth = Math.min(220, window.innerWidth * 0.7);
  // 7 项（关闭 / 关闭其他 / 关闭右侧 / 复制 / 固定 + 分隔线 + 在第二窗格打开 / 发送到工作组）。
  const menuHeight = 306;
  let left = event.clientX;
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuWidth - 8);
  }
  let top = event.clientY;
  if (top + menuHeight > window.innerHeight - 8) {
    top = Math.max(8, window.innerHeight - menuHeight - 8);
  }
  tabContextStyle.value = {
    position: "fixed",
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    zIndex: "1200",
  };
}

/** 复制指定标签页：在其路径上新开一个标签页（右键菜单与 Alt+单击共用）。 */
async function duplicateNavigatorTab(groupIndex: number) {
  const path = stripTabs.value.find((item) => item.groupIndex === groupIndex)?.path?.trim();
  if (!path) return;
  await ensureNavigatorRoute();
  await newNavigatorTab(path);
}

async function onDuplicateTabFromContext() {
  const idx = tabContextGroupIndex.value;
  closeTabContextMenu();
  if (idx == null) return;
  await duplicateNavigatorTab(idx);
}

/** FIL-74: 标签右键 → 在第二窗口（双栏副栏）打开该标签的目录。 */
async function onOpenTabInSecondPane() {
  const idx = tabContextGroupIndex.value;
  const path =
    idx != null
      ? stripTabs.value.find((item) => item.groupIndex === idx)?.path?.trim()
      : "";
  closeTabContextMenu();
  if (!path) return;
  await ensureNavigatorRoute();
  await openInSecondPane(path);
}

async function onCloseTabFromContext() {
  const idx = tabContextGroupIndex.value;
  closeTabContextMenu();
  if (idx == null) return;
  await ensureNavigatorRoute();
  await closeNavigatorTab(idx);
}

async function onCloseOtherTabsFromContext() {
  const idx = tabContextGroupIndex.value;
  closeTabContextMenu();
  if (idx == null) return;
  await ensureNavigatorRoute();
  await closeOtherNavigatorTabs(idx);
}

async function onCloseRightTabsFromContext() {
  const idx = tabContextGroupIndex.value;
  closeTabContextMenu();
  if (idx == null) return;
  await ensureNavigatorRoute();
  await closeNavigatorTabsToRight(idx);
}

async function onCloseNavigatorTab(event: Event, groupIndex: number) {
  event.stopPropagation();
  event.preventDefault();
  await ensureNavigatorRoute();
  await closeNavigatorTab(groupIndex);
}

async function onNewNavigatorTab() {
  // Drag-end click retarget onto + must not spawn duplicate tabs.
  if (tabDragMoved.value) return;
  await ensureNavigatorRoute();
  await newNavigatorTab();
  recordTabOpened(stripTabs.value.length);
  // 新标签打开后，焦点直接落在地址栏，便于立即输入路径跳转。
  focusAddressBar();
}

onBeforeMount(() => {
  reclaimFluentTitlebar();
  // FIL-70：长任务中心 — 载入持久化任务记录 + 订阅复制/移动进度事件（幂等）。
  initTaskCenter();
});

function onVisibilityFlush() {
  if (document.visibilityState === "hidden") {
    void flushOpenStatePersist();
  }
}

/** 拖动被取消 / 落空 / 新一轮交互开始：清掉源路径缓存与投放提示。 */
function onGlobalDragEnd(): void {
  endDragSession();
}

let disposeUpdateAutoCheck: (() => void) | null = null;

/**
 * 托盘「检查更新」→ 立刻查一次，然后跳到关于页（说明与安装按钮都在那儿）。
 * 发现新版时托盘那项标题已经是「Update to vX」，点它到这里才有下文。
 */
async function onTrayCheckUpdate(): Promise<void> {
  await checkForUpdates({ silent: false });
  if (!route.path.endsWith("/settings/about")) {
    void router.push("/settings/about");
  }
}

onMounted(() => {
  disposeUpdateAutoCheck = startUpdateAutoCheck();
  reclaimFluentTitlebar();
  loadSidenavWidth();
  loadSidenavCollapsed();
  void refreshMaximized();
  // Critical path: OpenState + first listing. showHidden/viewMode/closeBehavior
  // were sync-applied in main.ts from the same settings hydrate.
  startupMark("shell:bootstrap_open_state");
  void bootstrapNavigatorOpenState().then(() => {
    startupMark("shell:open_state_ready");
  });
  // Shares work_groups_get single-flight with bootstrap (tabs + WG chrome).
  void loadWorkGroupsChrome().catch(() => undefined);
  registerShellShortcuts();
  // OS-level global shortcut (search panel only): hydrate state and listen
  // for backend-triggered / verification events.
  void initGlobalShortcutRuntime();
  // ADR 0045: native volume hotplug events → invalidate + reload drives list;
  // mirror host capabilities so eject actions stay capability-gated.
  void syncPlatformCaps();
  void ensureVolumesWatchStarted().catch(() => undefined);
  // FIL-51：鼠标侧键 / History traverse → Navigator 历史，而非 WebView SPA 历史。
  unlisteners.push(
    installBrowserNavGestureGuards({
      onBack: () => {
        void onGoBack();
      },
      onForward: () => {
        void onGoForward();
      },
    }),
  );
  window.addEventListener("keydown", onGlobalKeydown);
  window.addEventListener("keydown", onGuideKeydown, true);
  window.addEventListener("keyup", onGuideKeyup, true);
  window.addEventListener("blur", guideHold.handleBlur);
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("visibilitychange", onVisibilityFlush);
  // 拖动取消/落空时收尾；pointerdown 捕获阶段先清旧会话，文件行随后重新登记。
  window.addEventListener("dragend", onGlobalDragEnd, true);
  document.addEventListener("pointerdown", onGlobalDragEnd, true);

  // Side-nav / chrome IPC off the first navigator_list window.
  scheduleAfterPaint(() => {
    startupMark("shell:after_paint_side_loads");
    void loadShowHidden().catch(() => undefined);
    void loadNavigatorViewMode().catch(() => undefined);
    void loadCloseBehavior().catch(() => undefined);
    void loadFavorites().catch(() => undefined);
    void loadNavigatorPlaces().catch(() => undefined);
  });
  // Health + visit ranks are status/sidebar niceties — idle after shell paint.
  scheduleIdle(() => {
    startupMark("shell:idle_secondary_loads");
    void loadHealth();
    void loadVisitStats().catch(() => undefined);
  }, 2500);

  const win = getCurrentWindow();
  void win.onCloseRequested((event) => {
    void handleCloseRequested(event);
  }).then((unlisten) => {
    unlisteners.push(unlisten);
  });
  void win.onResized(() => {
    void refreshMaximized();
  }).then((unlisten) => {
    unlisteners.push(unlisten);
  });

  // Snap overlay owns the maximize hit-test (HTMAXBUTTON). Wire hover/click back to Fluent UI.
  void listen("tauri-frame://snap/click", () => {
    void toggleMaximizeWindow();
  }).then((unlisten) => unlisteners.push(unlisten));
  void listen("tauri-frame://snap/mouseenter", () => {
    maxHover.value = true;
  }).then((unlisten) => unlisteners.push(unlisten));
  void listen("tauri-frame://snap/mouseleave", () => {
    maxHover.value = false;
  }).then((unlisten) => unlisteners.push(unlisten));

  // ADR 0035 §6：托盘的非模态提醒入口。窗口已由 Rust 侧抬到前台，这里只管查与跳转。
  void listen(UPDATE_TRAY_CHECK_EVENT, () => {
    void onTrayCheckUpdate();
  }).then((unlisten) => unlisteners.push(unlisten));
});

onUnmounted(() => {
  clearTabSendCloseTimer();
  window.removeEventListener("keydown", onGlobalKeydown);
  window.removeEventListener("keydown", onGuideKeydown, true);
  window.removeEventListener("keyup", onGuideKeyup, true);
  window.removeEventListener("blur", guideHold.handleBlur);
  guideHold.dispose();
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("visibilitychange", onVisibilityFlush);
  window.removeEventListener("dragend", onGlobalDragEnd, true);
  document.removeEventListener("pointerdown", onGlobalDragEnd, true);
  disarmAddressOutsideListener();
  onSidenavResizeEnd();
  clearTabFileDropHover();
  clearPlacesFileDropHover();
  clearTabPointerListeners();
  clearTabDragPreview();
  if (tabLandedTimer != null) {
    clearTimeout(tabLandedTimer);
    tabLandedTimer = null;
  }
  clearDrillSliderTimer();
  tabLandedId.value = null;
  void flushOpenStatePersist();
  disposeUpdateAutoCheck?.();
  disposeUpdateAutoCheck = null;
  unregisterShellShortcuts();
  void disposeGlobalShortcutRuntime();
  for (const unlisten of unlisteners) {
    unlisten();
  }
});
</script>

<template>
  <div
    class="shell fluent-chrome"
    :class="{ 'mac-overlay-titlebar': isMacPlatform() }"
  >
    <header class="titlebar" data-tauri-frame-tb :aria-label="t('chrome.titleBar')">
      <!-- macOS Overlay: the 78px gutter under the native traffic lights is
           webview content now, so it needs its own drag region (7.18). -->
      <div
        v-if="isMacPlatform()"
        class="mac-traffic-light-gutter"
        data-tauri-drag-region
        @dblclick.prevent="toggleMaximizeWindow"
      />
      <div
        class="titlebar-drag"
        data-tauri-drag-region
        :title="t('chrome.titleBar')"
        @dblclick.prevent="toggleMaximizeWindow"
      >
        <span class="brand-cluster" data-tauri-drag-region>
          <img
            class="brand-icon"
            src="/app-icon.png"
            width="18"
            height="18"
            alt=""
            draggable="false"
            data-tauri-drag-region
          />
          <span class="brand" data-tauri-drag-region>{{ t("app.name") }}</span>
        </span>
      </div>
      <div class="titlebar-actions" role="group" :aria-label="t('chrome.commands')">
        <div id="titlebar-theme-menu" class="titlebar-theme-menu">
          <button
            type="button"
            class="fluent-control titlebar-action"
            data-testid="titlebar-theme-toggle"
            :class="{ 'titlebar-action--open': themeMenuOpen }"
            :title="t('chrome.themeSwitch')"
            :aria-label="t('chrome.themeSwitch')"
            :aria-expanded="themeMenuOpen"
            aria-haspopup="menu"
            @click.stop="toggleThemeMenu"
          >
            <FluentIcon name="theme" size="sm" />
          </button>
          <div
            v-if="themeMenuOpen"
            class="places-popover fluent-surface titlebar-theme-popover"
            role="menu"
            :aria-label="t('chrome.themeSwitch')"
          >
            <button
              v-for="option in UI_THEME_CHOICES"
              :key="option"
              type="button"
              class="fluent-list-row places-item"
              role="menuitemradio"
              :aria-checked="activeTheme === option"
              :class="{ 'places-item--active': activeTheme === option }"
              @click="chooseTheme(option)"
            >
              <FluentIcon
                v-if="activeTheme === option"
                name="check"
                size="sm"
                class="places-item-check"
              />
              <span v-else class="theme-item-spacer" aria-hidden="true" />
              <span>{{ t(uiThemeLabelKey(option)) }}</span>
            </button>
          </div>
        </div>
        <button
          type="button"
          class="fluent-control titlebar-action"
          data-tour-id="tour-global-search"
          v-action-tip="{ label: t('chrome.commands'), actionId: 'commandPanel.toggle' }"
          :title="platformShortcutLabel(String(t('chrome.commandsTitle')))"
          :aria-label="t('chrome.commands')"
          :aria-keyshortcuts="platformAriaKeys(ariaKeyshortcutsForId('commandPanel.toggle'))"
          @click="toggleCommandPanel"
        >
          <FluentIcon name="commands" size="sm" />
        </button>
        <button
          type="button"
          class="fluent-control titlebar-action"
          data-testid="titlebar-reload-window"
          :title="t('chrome.reloadWindowTitle')"
          :aria-label="t('chrome.reloadWindow')"
          @click="reloadWindow"
        >
          <FluentIcon name="refresh" size="sm" />
        </button>
      </div>
      <div class="window-controls" :aria-label="t('chrome.windowControls')">
        <button
          id="frame-tb-minimize"
          type="button"
          class="win-btn"
          :aria-label="t('chrome.minimize')"
          :title="t('chrome.minimize')"
          @click.stop.prevent="minimizeWindow"
        >
          <FluentIcon name="minimize" size="sm" />
        </button>
        <!--
          Snap: native HTMAXBUTTON overlay (tauri-plugin-frame) covers this button.
          :hover / click come from tauri-frame://snap/* events — see script.
        -->
        <button
          id="frame-tb-maximize"
          type="button"
          class="win-btn"
          :class="{ 'win-btn--hover': maxHover }"
          :aria-label="isMaximized ? t('chrome.restore') : t('chrome.maximize')"
          :title="isMaximized ? t('chrome.restore') : t('chrome.maximize')"
          @click.stop.prevent="toggleMaximizeWindow"
        >
          <FluentIcon :name="isMaximized ? 'restore' : 'maximize'" size="sm" />
        </button>
        <button
          id="frame-tb-close"
          type="button"
          class="win-btn win-btn--close"
          :aria-label="t('chrome.close')"
          :title="t('chrome.close')"
          @click.stop.prevent="closeWindow"
        >
          <FluentIcon name="close" size="sm" />
        </button>
      </div>
    </header>

    <div class="body">
      <nav
        class="sidenav fluent-layer-alt"
        :class="{ 'sidenav--collapsed': sidenavCollapsed, 'sidenav--resizing': sidenavResizing }"
        data-focus-region="sidenav"
        tabindex="-1"
        :aria-label="t('chrome.sideNav')"
        :style="{ width: `${sidenavRenderWidth}px` }"
      >
        <!-- Collapse toggle: its own top row when collapsed; overlaid on the
             first menu item's right edge when expanded (see .sidenav-collapse). -->
        <button
          type="button"
          class="sidenav-collapse"
          :aria-expanded="!sidenavCollapsed"
          :aria-label="sidenavCollapsed ? t('chrome.expandSideNav') : t('chrome.collapseSideNav')"
          :title="sidenavCollapsed ? t('chrome.expandSideNav') : t('chrome.collapseSideNav')"
          @click="onToggleSidenavCollapsed"
        >
          <FluentIcon
            name="chevronRight"
            size="sm"
            class="sidenav-collapse-icon"
            :class="{ 'sidenav-collapse-icon--flip': !sidenavCollapsed }"
          />
        </button>
        <button
          v-for="(item, index) in navItems"
          :key="item.id"
          type="button"
          class="fluent-list-row sidenav-item"
          :class="{
            'sidenav-item--active': isNavActive(item),
            'sidenav-item--later': item.later,
            'sidenav-item--lead': index === 0,
          }"
          :disabled="item.later"
          :title="sidenavCollapsed ? t(item.labelKey) : item.later ? t('chrome.later') : undefined"
          @click="item.to && router.push(item.to)"
        >
          <FluentIcon :name="sideNavIcon(item.id)" size="md" class="sidenav-icon" />
          <span class="sidenav-label">{{ t(item.labelKey) }}</span>
          <span v-if="item.later" class="later-badge">{{ t("chrome.later") }}</span>
        </button>
        <!-- AIA-276: v-show keeps FolderTree warm when leaving Explorer (remount was costly).
             The tree region is hidden entirely while the menu is collapsed to a rail. -->
        <div class="sidenav-tree-region" v-show="!sidenavCollapsed">
          <FolderTree v-show="isNavigatorRoute" :key="showHiddenItems ? 'show-hidden' : 'hide-hidden'" />
        </div>
      </nav>
      <div
        v-show="!sidenavCollapsed"
        class="sidenav-splitter"
        :class="{ 'sidenav-splitter--active': sidenavResizing }"
        role="separator"
        aria-orientation="vertical"
        tabindex="0"
        :aria-label="t('chrome.resizeSideNav')"
        :aria-valuenow="sidenavWidth"
        :aria-valuemin="MIN_SIDENAV_WIDTH"
        :aria-valuemax="MAX_SIDENAV_WIDTH"
        @pointerdown="onSidenavResizeStart"
        @keydown="onSidenavSplitterKey"
      />

      <div class="workspace">
      <!-- AIA-276: keep Explorer chrome warm; display:none when off Navigator. -->
      <div v-show="isNavigatorRoute" class="navigator-chrome-host">
        <div
          ref="tabstripRef"
          class="tabstrip"
          data-tip-anchor="tabstrip"
          :class="{ 'tabstrip--reordering': tabDragMoved && tabDragFrom != null }"
          role="tablist"
          data-focus-region="tabstrip"
          tabindex="-1"
          :aria-label="t('chrome.tabs')"
          @wheel="onTabstripWheel"
          @pointermove="onTabstripPointerMove"
          @pointerleave="onTabstripPointerLeave"
        >
          <div
            v-for="tab in stripTabs"
            :key="tab.id"
            class="tab"
            :class="{
              'tab--active': liveOpenState.currentTabGroupIndex === tab.groupIndex,
              'tab--pinned': isTabPinned(tab.id),
              'tab--drag-over': tabDragOver === tab.groupIndex,
              'tab--drop-before':
                tabDragOver === tab.groupIndex && tabDropEdge === 'before',
              'tab--drop-after':
                tabDragOver === tab.groupIndex && tabDropEdge === 'after',
              'tab--file-drop': tabFileDropOver === tab.groupIndex,
              'tab--dragging': tabDragFrom === tab.groupIndex && tabDragMoved,
              'tab--landed': tabLandedId === tab.id,
              'tab--guide': guideModifier === 'ctrl',
            }"
            role="tab"
            :data-tab-group-index="tab.groupIndex"
            data-drop-target="tab"
            :data-entry-path="tab.path"
            :aria-selected="liveOpenState.currentTabGroupIndex === tab.groupIndex"
            :title="tab.path"
            @click="onTabClick($event, tab.groupIndex)"
            @dblclick.stop="onToggleTabPin(tab.id)"
            @auxclick="onTabAuxClick($event, tab.groupIndex)"
            @contextmenu="onTabContextMenu($event, tab.groupIndex)"
            @pointerdown="onTabPointerDown($event, tab.groupIndex)"
            @dragover="onTabFileDragOver($event, tab.groupIndex)"
            @dragleave="onTabFileDragLeave($event, tab.groupIndex)"
            @drop="onTabFileDrop($event, tab.groupIndex)"
          >
            <span
              v-if="isTabPinned(tab.id)"
              class="tab-pin"
              aria-hidden="true"
            >
              <FluentIcon name="pin" size="sm" aria-hidden="true" />
            </span>
            <FluentIcon name="folder" size="sm" class="tab-icon" aria-hidden="true" />
            <span class="tab-label">{{ tab.name || tabLabel(tab.path) }}{{ tabDrillSuffix(tab.path) }}</span>
            <span
              class="tab-close"
              role="presentation"
              aria-hidden="true"
              :title="t('chrome.closeTab')"
              @click="onTabCloseClick($event, tab.groupIndex)"
              @pointerdown.stop
            >
              <FluentIcon name="close" size="sm" aria-hidden="true" />
            </span>
            <span
              v-if="tabGuideBadge(tab.groupIndex)"
              class="tab-guide-badge"
              aria-hidden="true"
            >{{ tabGuideBadge(tab.groupIndex) }}</span>
          </div>
          <button
            v-if="!stripTabs.length"
            type="button"
            role="tab"
            class="tab tab--active"
            :aria-selected="true"
            @click="openTab('navigator', '/navigator')"
          >
            <FluentIcon name="folderOpen" size="sm" />
            <span>{{ t("nav.navigator") }}</span>
          </button>
          <span
            class="tab tab--add guide-anchor"
            role="presentation"
            aria-hidden="true"
            v-action-tip="{ label: t('chrome.newTab'), actionId: 'navigator.newTab' }"
            @click="onNewNavigatorTab"
          >
            <FluentIcon name="add" size="sm" aria-hidden="true" />
            <span
              v-if="guideHighlight('navigator.newTab')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('navigator.newTab') }}</span>
          </span>
        </div>

        <form
          class="navigator-chrome"
          role="search"
          :aria-label="t('chrome.toolbar')"
          @submit.prevent="submitAddress"
        >
          <div id="navigator-work-group-menu" class="places-menu wg-menu">
            <button
              type="button"
              class="fluent-control wg-trigger"
              :class="{ 'wg-trigger--active': workGroupMenuOpen }"
              :title="t('chrome.workGroupMenu')"
              :aria-expanded="workGroupMenuOpen"
              aria-haspopup="menu"
              :disabled="workGroupChromeBusy"
              @click.stop="toggleWorkGroupMenu"
            >
              <FluentIcon name="viewAll" size="sm" />
              <span class="wg-trigger-label">{{
                activeWorkGroup
                  ? workGroupDisplayName(activeWorkGroup, t("workGroups.defaultName"))
                  : t("nav.workGroups")
              }}</span>
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="workGroupMenuOpen"
              class="places-popover fluent-surface wg-popover"
              role="menu"
              :aria-label="t('chrome.workGroupMenu')"
            >
              <div class="wg-popover-list">
                <p class="places-heading">{{ t("chrome.workGroupSwitch") }}</p>
                <div class="wg-popover-scroll">
                  <button
                    v-for="group in workGroupsDoc?.workGroups ?? []"
                    :key="'wg-' + group.id"
                    type="button"
                    class="fluent-list-row places-item"
                    :class="{
                      'places-item--active': group.id === activeWorkGroupId,
                      'places-item--guide': guideModifier === 'alt',
                    }"
                    role="menuitem"
                    :disabled="workGroupChromeBusy || group.id === activeWorkGroupId"
                    v-action-tip="{
                      label: workGroupDisplayName(group, t('workGroups.defaultName')),
                      actionId: workGroupActionTipId(group.id),
                    }"
                    @click="onSilentSwitchWorkGroup(group.id)"
                  >
                    <FluentIcon :name="group.isDefault ? 'home' : 'viewAll'" size="sm" />
                    <span class="places-item-label">{{
                      workGroupDisplayName(group, t("workGroups.defaultName"))
                    }}</span>
                    <span
                      v-if="workGroupGuideBadge(group)"
                      class="wg-guide-badge"
                      aria-hidden="true"
                    >{{ workGroupGuideBadge(group) }}</span>
                    <span
                      v-else-if="workGroupChordLabel(group)"
                      class="places-item-chord"
                    >{{ workGroupChordLabel(group) }}</span>
                  </button>
                  <p v-if="!(workGroupsDoc?.workGroups.length)" class="places-empty">
                    {{ t("chrome.workGroupEmpty") }}
                  </p>
                </div>
              </div>
              <div class="wg-popover-actions">
                <p class="places-heading">{{ t("chrome.workGroupSave") }}</p>
                <button
                  type="button"
                  class="fluent-list-row places-item"
                  role="menuitem"
                  :disabled="workGroupChromeBusy || !activeWorkGroup"
                  @click="onSaveMembersFromTabs"
                >
                  <FluentIcon name="folder" size="sm" />
                  <span>{{ t("workGroups.saveMembersFromTabs") }}</span>
                </button>
                <button
                  type="button"
                  class="fluent-list-row places-item"
                  role="menuitem"
                  :disabled="workGroupChromeBusy"
                  @click="onCreateWorkGroupFromTabs"
                >
                  <FluentIcon name="add" size="sm" />
                  <span>{{ t("chrome.workGroupNew") }}</span>
                </button>
                <button
                  type="button"
                  class="fluent-list-row places-item"
                  role="menuitem"
                  @click="openWorkGroupsPage"
                >
                  <FluentIcon name="settings" size="sm" />
                  <span>{{ t("chrome.workGroupManage") }}</span>
                </button>
              </div>
            </div>
          </div>

          <span class="navigator-chrome-sep" aria-hidden="true" />

          <button
            type="button"
            class="fluent-control nav-icon-btn guide-anchor"
            :disabled="!canGoBack"
            v-action-tip="{ label: t('chrome.back'), actionId: 'navigator.back' }"
            :aria-label="t('chrome.back')"
            @click="onGoBack"
          >
            <FluentIcon name="back" size="sm" />
            <span
              v-if="guideHighlight('navigator.back')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('navigator.back') }}</span>
          </button>
          <button
            type="button"
            class="fluent-control nav-icon-btn guide-anchor"
            :disabled="!canGoForward"
            v-action-tip="{ label: t('chrome.forward'), actionId: 'navigator.forward' }"
            :aria-label="t('chrome.forward')"
            @click="onGoForward"
          >
            <FluentIcon name="forward" size="sm" />
            <span
              v-if="guideHighlight('navigator.forward')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('navigator.forward') }}</span>
          </button>
          <button
            type="button"
            class="fluent-control nav-icon-btn guide-anchor"
            v-action-tip="{ label: t('chrome.up'), actionId: 'navigator.goUp' }"
            :aria-label="t('chrome.up')"
            @click="onGoUp"
          >
            <FluentIcon name="up" size="sm" />
            <span
              v-if="guideHighlight('navigator.goUp')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('navigator.goUp') }}</span>
          </button>
          <button
            type="button"
            class="fluent-control nav-icon-btn"
            :disabled="!currentPath"
            v-action-tip="{ label: t('chrome.refresh'), actionId: 'navigator.refresh' }"
            :aria-label="t('chrome.refresh')"
            @click="onRefreshListing"
          >
            <FluentIcon name="refresh" size="sm" />
          </button>

          <div
            id="navigator-places-menu"
            class="places-menu"
            data-drop-target="places"
            @dragover="onPlacesMenuDragOver"
            @dragleave="onPlacesMenuDragLeave"
          >
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              data-tour-id="tour-quick-tags"
              :class="{ 'nav-icon-btn--active': placesMenuOpen }"
              :title="t('chrome.placesMenu')"
              :aria-label="t('chrome.placesMenu')"
              :aria-expanded="placesMenuOpen"
              aria-haspopup="menu"
              @click.stop="togglePlacesMenu"
            >
              <FluentIcon name="star" size="sm" />
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="placesMenuOpen"
              class="places-popover fluent-surface"
              role="menu"
              :aria-label="t('chrome.placesMenu')"
            >
              <div class="places-heading places-heading--row">
                <span>{{ t("quickAccess.label") }}</span>
                <button
                  v-if="quickAccessList.length"
                  type="button"
                  class="places-clear"
                  @click.stop="onClearQuickAccess"
                >
                  {{ t("quickAccess.clearAll") }}
                </button>
              </div>
              <div v-for="item in quickAccessList" :key="'qa-' + item.path" class="places-row">
                <button
                  type="button"
                  class="fluent-list-row places-item places-open"
                  :class="{ 'places-item--file-drop': placesFileDropOver === item.path }"
                  role="menuitem"
                  data-drop-target="places-item"
                  :data-entry-path="item.path"
                  :title="`${item.path} · ${t('quickAccess.openCount', { count: item.openCount })}`"
                  @click="openPlacesPath(item.path)"
                  @dragover="onPlacesItemDragOver($event, item.path, item.isDir)"
                  @dragleave="onPlacesItemDragLeave($event, item.path)"
                  @drop="onPlacesItemDrop($event, item.path, item.isDir, quickAccessLabel(item.path))"
                >
                  <FluentIcon :name="item.isDir ? 'folder' : 'document'" size="sm" />
                  <span>{{ quickAccessLabel(item.path) }}</span>
                </button>
                <button
                  type="button"
                  class="places-remove"
                  :title="t('quickAccess.remove')"
                  :aria-label="t('quickAccess.remove')"
                  @click.stop="onRemoveQuickAccess(item.path)"
                >
                  <FluentIcon name="close" size="sm" />
                </button>
              </div>
              <p v-if="!quickAccessList.length" class="places-empty">{{ t("quickAccess.empty") }}</p>

              <p class="places-heading places-heading--fav">{{ t("favorites.label") }}</p>
              <button
                v-for="fav in favoritesDoc.favorites"
                :key="'fav-' + fav.path"
                type="button"
                class="fluent-list-row places-item"
                :class="{ 'places-item--file-drop': placesFileDropOver === fav.path }"
                role="menuitem"
                data-drop-target="places-item"
                :data-entry-path="fav.path"
                :title="fav.path"
                @click="openPlacesPath(fav.path)"
                @dragover="onPlacesItemDragOver($event, fav.path, fav.isDir)"
                @dragleave="onPlacesItemDragLeave($event, fav.path)"
                @drop="onPlacesItemDrop($event, fav.path, fav.isDir, favoriteLabel(fav.path))"
              >
                <FluentIcon :name="fav.isDir ? 'folder' : 'document'" size="sm" />
                <span>{{ favoriteLabel(fav.path) }}</span>
              </button>
              <p v-if="!favoritesDoc.favorites.length" class="places-empty">
                {{ t("favorites.empty") }}
              </p>

              <p class="places-heading places-heading--fav">{{ t("recycleBin.section") }}</p>
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :class="{ 'places-item--active': isRecyclePath(currentPath) }"
                @click="openPlacesPath(RECYCLE_PATH)"
              >
                <FluentIcon name="close" size="sm" />
                <span>{{ t("recycleBin.tabName") }}</span>
              </button>
            </div>
          </div>

          <span class="navigator-chrome-sep" aria-hidden="true" />

          <!-- Toolbar view-settings group: same order as the view panel
               (view mode → sort → group → filter → view settings). -->
          <div
            class="navigator-view-group"
            role="group"
            :aria-label="t('chrome.viewSettings')"
          >
          <div id="navigator-view-mode-menu" class="places-menu">
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              :class="{ 'nav-icon-btn--active': viewModeMenuOpen }"
              :title="t('chrome.viewMode')"
              :aria-label="t('chrome.viewMode')"
              :aria-expanded="viewModeMenuOpen"
              aria-haspopup="menu"
              @click.stop="toggleViewModeMenu"
            >
              <FluentIcon name="list" size="sm" />
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="viewModeMenuOpen"
              class="places-popover fluent-surface view-mode-popover"
              role="menu"
              :aria-label="t('chrome.viewMode')"
            >
              <button
                v-for="mode in NAVIGATOR_VIEW_MODES"
                :key="mode"
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="navigatorViewMode === mode"
                :class="{ 'places-item--active': navigatorViewMode === mode }"
                @click="chooseViewMode(mode)"
              >
                <FluentIcon
                  :name="mode === 'details' || mode.startsWith('icons') ? 'view' : 'viewAll'"
                  size="sm"
                />
                <span>{{ t(viewModeLabelKey(mode)) }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!canSaveFolderView"
                @click="onSaveCurrentFolderView"
              >
                <FluentIcon name="save" size="sm" />
                <span>{{ t("chrome.saveCurrentFolderView") }}</span>
              </button>
            </div>
          </div>

          <div id="navigator-sort-menu" class="places-menu">
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              :class="{ 'nav-icon-btn--active': sortMenuOpen }"
              :title="t('chrome.sortBy')"
              :aria-label="t('chrome.sortBy')"
              :aria-expanded="sortMenuOpen"
              aria-haspopup="menu"
              @click.stop="toggleSortMenu"
            >
              <FluentIcon name="arrowSwap" size="sm" />
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="sortMenuOpen"
              class="places-popover fluent-surface view-mode-popover"
              role="menu"
              :aria-label="t('chrome.sortBy')"
            >
              <button
                v-for="column in NAVIGATOR_SORT_COLUMNS"
                :key="column"
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="sortColumn === column"
                :class="{ 'places-item--active': sortColumn === column }"
                @click="chooseSortColumn(column)"
              >
                <FluentIcon
                  :name="sortColumn === column ? 'check' : 'viewAll'"
                  size="sm"
                  :class="{ 'places-item-check': sortColumn === column }"
                />
                <span>{{ t(sortColumnLabelKey(column)) }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="sortDirection === 'asc'"
                :class="{ 'places-item--active': sortDirection === 'asc' }"
                @click="chooseSortDirection('asc')"
              >
                <FluentIcon name="arrowUp" size="sm" />
                <span>{{ t("chrome.sortAscending") }}</span>
              </button>
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="sortDirection === 'desc'"
                :class="{ 'places-item--active': sortDirection === 'desc' }"
                @click="chooseSortDirection('desc')"
              >
                <FluentIcon name="arrowDown" size="sm" />
                <span>{{ t("chrome.sortDescending") }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!canSaveFolderView"
                @click="onSaveCurrentFolderView"
              >
                <FluentIcon name="save" size="sm" />
                <span>{{ t("chrome.saveCurrentFolderView") }}</span>
              </button>
            </div>
          </div>

          <div id="navigator-group-menu" class="places-menu">
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              :class="{ 'nav-icon-btn--active': groupMenuOpen || groupActive }"
              :title="t('chrome.groupBy')"
              :aria-label="t('chrome.groupBy')"
              :aria-expanded="groupMenuOpen"
              aria-haspopup="menu"
              @click.stop="toggleGroupMenu"
            >
              <FluentIcon name="group" size="sm" />
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="groupMenuOpen"
              class="places-popover fluent-surface view-mode-popover"
              role="menu"
              :aria-label="t('chrome.groupBy')"
            >
              <button
                v-for="field in NAVIGATOR_GROUP_FIELDS"
                :key="field"
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="navigatorGroupBy === field"
                :class="{ 'places-item--active': navigatorGroupBy === field }"
                @click="chooseGroupField(field)"
              >
                <FluentIcon
                  :name="navigatorGroupBy === field ? 'check' : 'viewAll'"
                  size="sm"
                  :class="{ 'places-item-check': navigatorGroupBy === field }"
                />
                <span>{{ t(groupFieldLabelKey(field)) }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="navigatorGroupDirection === 'asc'"
                :class="{ 'places-item--active': navigatorGroupDirection === 'asc' }"
                @click="chooseGroupDirection('asc')"
              >
                <FluentIcon name="arrowUp" size="sm" />
                <span>{{ t("chrome.sortAscending") }}</span>
              </button>
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="navigatorGroupDirection === 'desc'"
                :class="{ 'places-item--active': navigatorGroupDirection === 'desc' }"
                @click="chooseGroupDirection('desc')"
              >
                <FluentIcon name="arrowDown" size="sm" />
                <span>{{ t("chrome.sortDescending") }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!canSaveFolderView"
                @click="onSaveCurrentFolderView"
              >
                <FluentIcon name="save" size="sm" />
                <span>{{ t("chrome.saveCurrentFolderView") }}</span>
              </button>
            </div>
          </div>

          <div id="navigator-type-filter-menu" class="places-menu">
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              :class="{
                'nav-icon-btn--active': typeFilterDialogOpen || typeFilterActive,
              }"
              :title="t('navigator.typeFilterToggle')"
              :aria-label="t('navigator.typeFilterToggle')"
              :aria-expanded="typeFilterDialogOpen"
              aria-haspopup="menu"
              @click.stop="toggleTypeFilterMenu"
            >
              <FluentIcon name="filter" size="sm" />
            </button>
            <div
              v-if="typeFilterDialogOpen"
              class="places-popover fluent-surface type-filter-popover"
              role="menu"
              :aria-label="t('navigator.typeFilterTitle')"
            >
              <p class="type-filter-title">{{ t("navigator.typeFilterTitle") }}</p>
              <p v-if="!typeFacets.length" class="type-filter-none">
                {{ t("navigator.typeFilterNoTypes") }}
              </p>
              <template v-else>
                <div
                  v-for="facet in typeFacets"
                  :key="facet.key"
                  class="type-filter-group"
                >
                  <div class="type-filter-cat-row">
                    <button
                      type="button"
                      class="fluent-list-row places-item type-filter-cat"
                      role="menuitemcheckbox"
                      :aria-checked="typeCategoryChecked(facet.key)"
                      :class="{ 'places-item--active': typeCategoryChecked(facet.key) }"
                      @click="toggleTypeFilterCategory(facet.key)"
                    >
                      <FluentIcon
                        :name="typeCategoryChecked(facet.key) ? 'check' : 'viewAll'"
                        size="sm"
                        class="places-item-check"
                      />
                      <FluentIcon
                        :name="typeCategoryGlyph(facet.key)"
                        size="sm"
                        class="type-filter-cat-icon"
                      />
                      <span class="type-filter-cat-label">
                        {{ typeCategoryLabel(facet.key) }}
                      </span>
                      <span class="type-filter-count">{{ facet.count }}</span>
                    </button>
                    <button
                      v-if="facet.extensions.length"
                      type="button"
                      class="fluent-control type-filter-expand"
                      :title="t('navigator.typeFilterFormats')"
                      :aria-label="t('navigator.typeFilterFormats')"
                      :aria-expanded="typeCategoryExpanded(facet.key)"
                      @click.stop="toggleTypeCategoryExpanded(facet.key)"
                    >
                      <FluentIcon
                        name="chevronDown"
                        size="sm"
                        :class="{ 'type-filter-chevron--open': typeCategoryExpanded(facet.key) }"
                      />
                    </button>
                  </div>
                  <div
                    v-if="typeCategoryExpanded(facet.key) && facet.extensions.length"
                    class="type-filter-exts"
                  >
                    <button
                      v-for="extFacet in facet.extensions"
                      :key="extFacet.ext"
                      type="button"
                      class="type-filter-ext"
                      role="menuitemcheckbox"
                      :aria-checked="typeExtensionChecked(extFacet.ext)"
                      :class="{ 'type-filter-ext--on': typeExtensionChecked(extFacet.ext) }"
                      @click="toggleTypeFilterExtension(extFacet.ext)"
                    >
                      {{ extFacet.ext }}
                      <span class="type-filter-ext-count">{{ extFacet.count }}</span>
                    </button>
                  </div>
                </div>
              </template>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!typeFilterActive"
                @click="chooseTypeFilterClear"
              >
                <FluentIcon name="close" size="sm" class="places-item-check" />
                <span>{{ t("navigator.typeFilterClear") }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!canSaveFolderView"
                @click="onSaveCurrentFolderView"
              >
                <FluentIcon name="save" size="sm" />
                <span>{{ t("chrome.saveCurrentFolderView") }}</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            class="fluent-control nav-icon-btn"
            :disabled="!canOpenViewSettings"
            :title="t('chrome.viewSettings')"
            :aria-label="t('chrome.viewSettings')"
            @click="openViewSettings"
          >
            <FluentIcon name="tune" size="sm" />
          </button>
          </div>

          <span class="navigator-chrome-sep" aria-hidden="true" />

          <div id="navigator-drill-menu" class="places-menu">
            <button
              type="button"
              class="fluent-control nav-icon-btn places-trigger"
              :class="{ 'nav-icon-btn--active': drillMenuOpen || drillActive }"
              :title="t('quickTools.title')"
              :aria-label="t('quickTools.title')"
              :aria-expanded="drillMenuOpen"
              aria-haspopup="menu"
              @click.stop="toggleDrillMenu"
            >
              <FluentIcon name="drill" size="sm" force-svg />
              <FluentIcon name="chevronDown" size="sm" class="places-chevron" />
            </button>
            <div
              v-if="drillMenuOpen"
              class="places-popover fluent-surface view-mode-popover"
              role="menu"
              :aria-label="t('chrome.drillThrough')"
            >
              <div
                class="drill-slider-block"
                role="group"
                :aria-label="t('chrome.drillSliderLabel')"
                @pointerdown.stop
                @click.stop
              >
                <div class="drill-slider-head">
                  <span class="drill-slider-label">{{ t("chrome.drillSliderLabel") }}</span>
                  <span class="drill-slider-value">
                    {{
                      drillSliderValue <= 0
                        ? t("chrome.drillSliderOff")
                        : t("chrome.drillSliderValue", { depth: drillSliderValue })
                    }}
                  </span>
                </div>
                <input
                  class="drill-depth-slider"
                  type="range"
                  min="0"
                  :max="MAX_DRILL_DEPTH"
                  step="1"
                  :value="drillSliderValue"
                  :aria-valuemin="0"
                  :aria-valuemax="MAX_DRILL_DEPTH"
                  :aria-valuenow="drillSliderValue"
                  :aria-valuetext="
                    drillSliderValue <= 0
                      ? t('chrome.drillSliderOff')
                      : t('chrome.drillSliderValue', { depth: drillSliderValue })
                  "
                  :aria-label="t('chrome.drillSliderLabel')"
                  @input="onDrillSliderInput"
                  @change="onDrillSliderChange"
                />
                <div class="drill-slider-ticks" aria-hidden="true">
                  <button
                    v-for="tick in DRILL_SLIDER_TICKS"
                    :key="tick"
                    type="button"
                    class="drill-slider-tick"
                    :class="{ 'drill-slider-tick--active': drillSliderValue === tick }"
                    tabindex="-1"
                    @click="chooseDrillSliderTick(tick)"
                  >
                    {{ tick }}
                  </button>
                </div>
              </div>
              <div class="places-sep drill-slider-sep" role="separator" />
              <button
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="!drillActive"
                :class="{ 'places-item--active': !drillActive }"
                @click="chooseDrillOff"
              >
                <FluentIcon
                  :name="drillActive ? 'viewAll' : 'check'"
                  size="sm"
                  class="places-item-check"
                />
                <span>{{ t("chrome.drillOff") }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                v-for="depth in DRILL_DEPTHS"
                :key="depth"
                type="button"
                class="fluent-list-row places-item"
                role="menuitemradio"
                :aria-checked="drillActive && drillPaneDepth === depth"
                :class="{ 'places-item--active': drillActive && drillPaneDepth === depth }"
                @click="chooseDrillDepth(depth)"
              >
                <FluentIcon
                  :name="drillActive && drillPaneDepth === depth ? 'check' : 'viewAll'"
                  size="sm"
                  class="places-item-check"
                />
                <span>{{ t("chrome.drillDepth", { depth }) }}</span>
              </button>
              <div class="places-sep" role="separator" />
              <button
                id="quick-tool-flatten"
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!quickToolsFlattenEnabled"
                @click="chooseFlattenTool"
              >
                <FluentIcon name="folderOpen" size="sm" />
                <span>{{ t("quickTools.flatten.menu") }}</span>
              </button>
              <button
                id="quick-tool-merge"
                type="button"
                class="fluent-list-row places-item"
                role="menuitem"
                :disabled="!quickToolsMergeEnabled"
                @click="chooseMergeTool"
              >
                <FluentIcon name="folder" size="sm" />
                <span>{{ t("quickTools.merge.menu") }}</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            class="fluent-control nav-icon-btn"
            :class="{ 'nav-icon-btn--active': dualPaneEnabled }"
            :title="t('chrome.dualPane')"
            :aria-label="t('chrome.dualPane')"
            :aria-pressed="dualPaneEnabled"
            @click="toggleDualPane"
          >
            <FluentIcon name="dualPane" size="sm" force-svg />
          </button>

          <div
            v-if="!addressEditing"
            id="navigator-crumb-menu"
            class="breadcrumbs guide-anchor"
            :class="{ 'breadcrumbs--loading': route.path === '/navigator' && listLoading }"
            role="navigation"
            :aria-label="t('chrome.breadcrumbs')"
            :aria-busy="route.path === '/navigator' && listLoading ? 'true' : undefined"
            @click="focusAddressBar"
          >
            <span
              v-if="guideHighlight('chrome.focusAddress', 'chrome.focusAddressAltD')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('chrome.focusAddress', 'chrome.focusAddressAltD') }}</span>
            <template v-if="breadcrumbs.length">
              <div
                v-for="(crumb, index) in breadcrumbs"
                :key="crumb.path + String(index) + (crumb.kind ?? '')"
                class="crumb-seg"
                :class="{ 'crumb-seg--root': crumb.kind === 'root' }"
              >
                <button
                  type="button"
                  class="crumb"
                  :class="{
                    'crumb--root': crumb.kind === 'root',
                    'crumb--file-drop': crumbFileDropOver === index,
                  }"
                  :title="crumb.kind === 'root' ? t('guide.rootTitle') : crumb.path"
                  @click.stop="
                    crumb.kind === 'root' ? onRootCrumb() : onBreadcrumb(crumb.path)
                  "
                  @contextmenu="onBreadcrumbContextMenu($event, crumb)"
                  @dragover="onCrumbFileDragOver($event, index, crumb)"
                  @dragleave="onCrumbFileDragLeave($event, index)"
                  @drop="onCrumbFileDrop($event, crumb)"
                >
                  <FluentIcon
                    v-if="crumb.kind === 'root'"
                    name="home"
                    size="sm"
                    class="crumb-root-icon"
                  />
                  <span class="crumb-label">{{ crumb.label }}</span>
                </button>
                <div class="crumb-chevron-wrap">
                  <button
                    type="button"
                    class="crumb-chevron"
                    :data-crumb-chevron="index"
                    :class="{ 'crumb-chevron--open': crumbMenuIndex === index }"
                    :title="
                      crumb.kind === 'root'
                        ? t('guide.rootMenu')
                        : t('chrome.crumbSiblings')
                    "
                    :aria-label="
                      crumb.kind === 'root'
                        ? t('guide.rootMenu')
                        : t('chrome.crumbSiblings')
                    "
                    :aria-expanded="crumbMenuIndex === index"
                    :aria-controls="
                      crumbMenuIndex === index ? 'navigator-crumb-siblings' : undefined
                    "
                    @click.stop="toggleCrumbMenu(index, crumb.path, $event)"
                  >
                    ›
                  </button>
                </div>
              </div>
              <button
                v-if="primaryDrillActive"
                type="button"
                class="crumb crumb--drill"
                :title="t('chrome.drillChipTitle')"
                @click.stop="choosePrimaryDrillOff"
              >
                <FluentIcon name="drill" size="sm" force-svg class="crumb-drill-icon" />
                <span class="crumb-label">{{ t("chrome.drillChip", { depth: primaryDrill.depth.value }) }}</span>
              </button>
            </template>
            <span v-else class="crumb-placeholder">{{ t("chrome.pathPlaceholder") }}</span>
          </div>
          <input
            v-else
            id="address-input"
            v-model="addressDraft"
            class="address-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            :placeholder="t('chrome.pathPlaceholder')"
            @paste="onAddressPaste"
            @blur="onAddressBlur"
            @keydown.escape.prevent="exitAddressEditing"
          />
          <button type="submit" class="fluent-control address-go" :disabled="!addressEditing" :title="t('chrome.go')">
            {{ t("chrome.go") }}
          </button>

          <form
            v-if="providerQueryParams.length"
            class="provider-query-bar"
            @submit.prevent.stop="submitProviderQuery"
          >
            <input
              v-for="param in providerQueryParams"
              :key="param.key"
              v-model="providerQueryDrafts[param.key]"
              class="fluent-control provider-query-input"
              type="search"
              :placeholder="param.label || param.key"
              :aria-label="param.label || param.key"
            />
            <button type="submit" class="fluent-control">
              {{ t("chrome.providerQueryApply") }}
            </button>
          </form>

          <div
            id="navigator-filter-bar"
            class="navigator-filter-inline guide-anchor"
            role="search"
            :aria-label="t('navigator.filterToggle')"
            v-action-tip="{
              label: t('navigator.filterToggle'),
              actionId: 'navigator.folderSearch',
              placement: 'below',
            }"
          >
            <span
              v-if="guideHighlight('navigator.folderSearch')"
              class="guide-highlight-badge"
              aria-hidden="true"
            >{{ guideHighlight('navigator.folderSearch') }}</span>
            <FluentIcon name="search" size="sm" class="navigator-filter-icon" />
            <input
              id="navigator-folder-filter"
              v-model="navigatorFilterQuery"
              class="fluent-control navigator-filter-input"
              type="search"
              :placeholder="t('navigator.filterPlaceholder')"
              spellcheck="false"
              @keydown.enter.prevent
              @keydown.escape.prevent="clearNavigatorFilter"
            />
            <button
              v-if="navigatorFilterQuery.trim()"
              type="button"
              class="fluent-control navigator-filter-clear"
              :title="t('navigator.filterClear')"
              :aria-label="t('navigator.filterClear')"
              @click="clearNavigatorFilter"
            >
              <FluentIcon name="close" size="sm" />
            </button>
          </div>
        </form>

        <p
          v-for="notice in folderSearchNotices"
          :key="notice.label"
          class="fluent-banner folder-search-notice"
          :class="notice.state.status === 'failed' ? 'fluent-banner--error' : 'fluent-banner--info'"
          role="status"
        >
          <strong v-if="dualPaneEnabled">{{ t(notice.label) }} · </strong>
          {{ folderSearchText(notice.state) }}
        </p>

        <DropHintOverlay />
        <Teleport to="body">
          <div
            v-if="tabDragPreview && tabDragMoved"
            class="tab-drag-ghost"
            :class="{ 'tab-drag-ghost--pinned': tabDragPreview.pinned }"
            :style="{
              width: `${tabDragPreview.width}px`,
              height: `${tabDragPreview.height}px`,
              transform: `translate3d(${tabDragPreview.x - tabDragPreview.offsetX}px, ${tabDragPreview.y - tabDragPreview.offsetY - 6}px, 0) scale(1.04)`,
            }"
            aria-hidden="true"
          >
            <span
              v-if="tabDragPreview.pinned"
              class="tab-pin"
              aria-hidden="true"
            >
              <FluentIcon name="pin" size="sm" aria-hidden="true" />
            </span>
            <FluentIcon name="folder" size="sm" class="tab-icon" aria-hidden="true" />
            <span class="tab-label">{{ tabDragPreview.label }}</span>
          </div>
        </Teleport>
        <Teleport to="body">
          <div
            v-if="tabContextGroupIndex !== null"
            id="navigator-tab-context-menu"
            class="tab-context-menu fluent-surface"
            role="menu"
            :aria-label="t('chrome.tabs')"
            :style="tabContextStyle"
            @click.stop
            @mouseover="onTabContextMouseOver"
          >
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              @click="onCloseTabFromContext"
            >
              {{ t("chrome.tabCloseGesture") }}
            </button>
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              :disabled="!tabContextCanCloseOthers"
              @click="onCloseOtherTabsFromContext"
            >
              {{ t("chrome.closeOtherTabs") }}
            </button>
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              :disabled="!tabContextCanCloseRight"
              @click="onCloseRightTabsFromContext"
            >
              {{ t("chrome.closeRightTabs") }}
            </button>
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              :disabled="!tabContextHasPath"
              @click="onDuplicateTabFromContext"
            >
              {{ t("chrome.duplicateTabGesture") }}
            </button>
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              @click="onToggleTabPinFromContext"
            >
              {{ tabContextPinned ? t("chrome.unpinTabGesture") : t("chrome.pinTabGesture") }}
            </button>
            <div class="tab-context-sep" role="separator" />
            <button
              type="button"
              class="tab-context-item"
              role="menuitem"
              :disabled="!tabContextHasPath"
              @click="onOpenTabInSecondPane"
            >
              {{ t("chrome.openInSecondPane") }}
            </button>
            <div
              class="tab-context-sub"
              data-tab-send-row
              @mouseenter="openTabSendSubmenu"
              @mouseleave="onTabSendRowLeave"
            >
              <button
                type="button"
                class="tab-context-item tab-context-item--submenu"
                role="menuitem"
                aria-haspopup="menu"
                :aria-expanded="tabSendSubmenuOpen"
                :disabled="!tabContextCanSend"
                @click="openTabSendSubmenu"
                @focus="openTabSendSubmenu"
                @keydown.right.prevent="openTabSendSubmenu"
              >
                <span>{{ t("chrome.sendTabToWorkGroup") }}</span>
                <span class="tab-context-chevron" aria-hidden="true">›</span>
              </button>
            </div>
          </div>
        </Teleport>
        <Teleport to="body">
          <div
            v-if="
              tabContextGroupIndex !== null &&
              tabSendSubmenuOpen &&
              tabContextOtherWorkGroups.length
            "
            id="navigator-tab-send-submenu"
            class="tab-context-menu tab-context-sub fluent-surface"
            role="menu"
            :aria-label="t('chrome.sendTabToWorkGroup')"
            :style="tabSendSubmenuStyle"
            @click.stop
            @mouseenter="onTabSendSubmenuEnter"
            @mouseleave="onTabSendSubmenuLeave"
          >
            <button
              v-for="group in tabContextOtherWorkGroups"
              :key="'send-' + group.id"
              type="button"
              class="tab-context-item"
              role="menuitem"
              @click="onSendTabToWorkGroup(group.id)"
            >
              {{ group.name }}
            </button>
          </div>
        </Teleport>
        <Teleport to="body">
          <div
            v-if="crumbMenuIndex !== null"
            id="navigator-crumb-siblings"
            class="crumb-menu fluent-surface"
            role="menu"
            :aria-label="t('chrome.crumbSiblings')"
            :style="crumbMenuStyle"
            @click.stop
          >
            <p v-if="crumbMenuLoading" class="crumb-menu-status">
              {{ t("chrome.crumbSiblingsLoading") }}
            </p>
            <p v-else-if="crumbMenuError" class="crumb-menu-status crumb-menu-status--error">
              {{ crumbMenuError }}
            </p>
            <p v-else-if="!crumbSiblings.length" class="crumb-menu-status">
              {{ t("chrome.crumbSiblingsEmpty") }}
            </p>
            <button
              v-for="sibling in crumbSiblings"
              :key="sibling.path"
              type="button"
              class="crumb-menu-item"
              role="menuitem"
              :class="{
                'crumb-menu-item--active':
                  crumbMenuActivePath &&
                  pathKey(sibling.path) === pathKey(crumbMenuActivePath),
              }"
              :title="sibling.path"
              @click="onCrumbSibling(sibling.path)"
            >
              <FluentIcon name="folder" size="sm" />
              <span>{{ sibling.name }}</span>
            </button>
          </div>
        </Teleport>

        </div>

        <main
          class="content"
          data-focus-region="content"
          tabindex="-1"
          :class="{ 'content--navigator': isNavigatorRoute }"
        >
          <slot />
        </main>
      </div>
    </div>

    <footer
      class="statusbar"
      data-focus-region="statusbar"
      tabindex="-1"
      :aria-label="t('chrome.status')"
    >
      <span class="status-text status-primary">{{ browseStatusText }}</span>
      <div class="status-trailing">
        <span
          class="status-health"
          :class="{
            'fluent-status-text--down': Boolean(healthError),
            'fluent-status-text--ok': health?.ok && !healthError,
          }"
        >{{ healthStatusText }}</span>
        <button type="button" class="status-refresh" @click="loadHealth">
          {{ t("chrome.refreshHealth") }}
        </button>
      </div>
    </footer>

    <div
      v-if="closeConfirmOpen"
      id="close-confirm-dialog"
      class="close-confirm-backdrop"
      role="presentation"
      @click.self="cancelCloseConfirm"
    >
      <div
        class="close-confirm-dialog fluent-surface"
        role="dialog"
        aria-modal="true"
        :aria-label="t('chrome.closeConfirmTitle')"
      >
        <h2 class="close-confirm-title">{{ t("chrome.closeConfirmTitle") }}</h2>
        <p class="close-confirm-message">{{ t("chrome.closeConfirmMessage") }}</p>
        <label class="close-confirm-remember">
          <input v-model="closeConfirmRemember" type="checkbox" class="fluent-field-check" />
          {{ t("chrome.closeConfirmRemember") }}
        </label>
        <div class="close-confirm-actions">
          <button
            type="button"
            class="fluent-control"
            :disabled="closeConfirmBusy"
            @click="cancelCloseConfirm"
          >
            {{ t("chrome.closeConfirmCancel") }}
          </button>
          <button
            type="button"
            class="fluent-control"
            :disabled="closeConfirmBusy"
            @click="applyCloseAction('tray')"
          >
            {{ t("chrome.closeConfirmTray") }}
          </button>
          <button
            type="button"
            class="fluent-control fluent-control--accent"
            :disabled="closeConfirmBusy"
            @click="applyCloseAction('quit')"
          >
            {{ t("chrome.closeConfirmQuit") }}
          </button>
        </div>
      </div>
    </div>

    <ConfirmDialogHost />
    <NameConflictDialogHost />
    <FlattenDialogHost />
    <MergeDialogHost />
    <TransferErrorDialogHost />
    <DeleteFailureDialogHost />
    <UnlockDialogHost />
    <PromptDialogHost />
    <KnowledgeDocDialog />
    <MarkdownDocumentDialog />
    <ToastHost />
    <UpdateRecommendCard />
    <TaskCenterHost />
    <ActionTipHost />
    <CommandPanel :commands="panelCommands" />
    <HelpTourHost />
    <TeachingTipHost />
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 100%;
  background: var(--fluent-color-fill-subtle);
}

.titlebar {
  display: flex;
  align-items: stretch;
  height: var(--fluent-titlebar-height);
  flex-shrink: 0;
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
  user-select: none;
}

/* macOS `TitleBarStyle::Overlay`: the native title bar is transparent and the
   traffic lights float over webview content. Reserve room for them (the gutter
   doubles as a drag region now that the caption reaches the window top) and
   drop the Win11 caption buttons, which would duplicate the traffic lights. */
.shell.mac-overlay-titlebar .mac-traffic-light-gutter {
  flex: 0 0 78px;
}

.shell.mac-overlay-titlebar .window-controls {
  display: none;
}
.titlebar-drag {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--fluent-space-md);
  padding-inline: var(--fluent-space-lg);
  min-width: 0;
}

.brand-cluster {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-width: 0;
}

.brand-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: 3px;
  object-fit: contain;
  pointer-events: none;
}

.brand {
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.window-controls {
  display: flex;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  pointer-events: auto;
  /* Must not be a drag region — caption buttons need real clicks. */
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.win-btn {
  width: var(--fluent-titlebar-button-width);
  height: var(--fluent-titlebar-height);
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-primary);
  font-size: 12px;
  line-height: 1;
  cursor: default;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition: background-color 80ms ease;
}

.win-btn:hover,
.win-btn--hover {
  background: var(--fluent-color-fill-control-hover);
}

.win-btn:active {
  background: var(--fluent-color-fill-control-pressed);
}

.win-btn--close:hover {
  background: var(--fluent-color-status-danger);
  color: var(--fluent-color-text-on-accent);
}

.titlebar-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-inline-end: var(--fluent-space-xs);
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.titlebar-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--fluent-control-height-standard);
  height: var(--fluent-control-height-standard);
  min-width: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
  padding: 0;
}

/* Theme menu lives in the caption area: the trigger is also its popover anchor.
   Stretching to the full titlebar height makes `top: 100%` land on the caption
   edge, so the popover opens below the divider instead of 2px above it. */
.titlebar-theme-menu {
  position: relative;
  display: flex;
  align-items: center;
  align-self: stretch;
  flex-shrink: 0;
}

/* Menu open: keep the trigger visibly latched (same fill as a hovered control). */
.titlebar-action--open {
  background: var(--fluent-color-fill-control-hover);
}

/* Right-aligned: the trigger sits against the caption buttons, so a
   left-aligned 16rem popover would run past the window edge. The selector is
   doubled onto `.places-popover` so its `left: 0` (declared later in this
   sheet, same specificity) cannot win — otherwise the box keeps `left: 0` +
   `right: 0` and the min-width shoves it rightward past the window, causing a
   horizontal scrollbar. */
.places-popover.titlebar-theme-popover {
  left: auto;
  right: 0;
  min-width: 10.5rem;
  max-width: 13rem;
}

/* Reserve the checkmark column so labels stay aligned across rows. */
.theme-item-spacer {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
}

.navigator-chrome {
  display: flex;
  align-items: center;
  /* Wrap instead of overflowing: in a narrow window the toolbar buttons stay
     on the first line and the path bar + search box flow to a second line, so
     the row never widens the document. */
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
  min-height: var(--fluent-addressbar-height);
  flex-shrink: 0;
  padding-block: var(--fluent-space-xs);
  padding-inline: var(--fluent-space-md);
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-control);
}

.nav-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--fluent-control-height-standard);
  height: var(--fluent-control-height-standard);
  min-width: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
  padding: 0;
  flex-shrink: 0;
}

.nav-icon-btn--active {
  background: var(--fluent-color-fill-selected);
}

.view-mode-group {
  display: inline-flex;
  flex-shrink: 0;
  gap: 1px;
}

/* View-settings group: view mode / sort / group / filter / view settings sit
   inside one Fluent segmented outline, right after the navigation cluster. */
.navigator-view-group {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 1px;
  padding: 1px;
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
}

.places-menu {
  position: relative;
  flex-shrink: 0;
}

.places-trigger {
  width: auto;
  min-width: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-xs);
  gap: 2px;
}

.places-chevron {
  opacity: 0.75;
}

.places-popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 16rem;
  max-width: 22rem;
  max-height: min(70vh, 28rem);
  overflow: auto;
  padding: var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.places-heading {
  margin: var(--fluent-space-xs) var(--fluent-space-xs) 2px;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  font-weight: var(--fluent-font-weight-semibold);
}

.places-heading--fav {
  margin-top: var(--fluent-space-sm);
  padding-top: var(--fluent-space-sm);
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.places-item {
  gap: var(--fluent-space-sm);
  text-align: left;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-primary);
  cursor: pointer;
}

.places-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.places-item-label {
  flex: 1;
  min-width: 0;
}

.places-item-chord {
  flex-shrink: 0;
  margin-left: auto;
  overflow: visible;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
}

/* ADR 0034: Alt 引导态。编号徽标替换既有快捷键文本位。 */
.wg-guide-badge {
  flex-shrink: 0;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.1rem;
  height: 1.1rem;
  padding: 0 0.2rem;
  border-radius: 999px;
  background: var(--fluent-color-fill-accent);
  color: var(--fluent-color-text-on-accent);
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
}

.places-empty {
  margin: 0;
  padding: var(--fluent-space-xs) var(--fluent-space-sm);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.places-item--active {
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
}

/* —— Type filter dialog (major categories + dynamic specific types) —— */
.type-filter-popover {
  min-width: 18rem;
  max-width: 24rem;
}

.type-filter-title {
  margin: 0 0 var(--fluent-space-xs);
  padding: var(--fluent-space-xs) var(--fluent-space-xs) 0;
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-secondary);
}

.type-filter-none {
  margin: 0;
  padding: var(--fluent-space-xs) var(--fluent-space-sm);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.type-filter-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.type-filter-cat-row {
  display: flex;
  align-items: stretch;
  gap: 2px;
}

.type-filter-cat {
  flex: 1;
  min-width: 0;
}

.type-filter-cat-icon {
  flex-shrink: 0;
  color: var(--fluent-color-text-secondary);
}

.type-filter-cat-label {
  flex: 1;
  min-width: 0;
}

.type-filter-count {
  flex-shrink: 0;
  margin-left: auto;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
}

.type-filter-expand {
  flex-shrink: 0;
  width: auto;
  min-width: 1.5rem;
  padding-inline: var(--fluent-space-xs);
}

.type-filter-chevron--open {
  transform: rotate(180deg);
}

.type-filter-exts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px var(--fluent-space-xs) var(--fluent-space-xs) 2.2rem;
}

.type-filter-ext {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: 999px;
  background: transparent;
  color: var(--fluent-color-text-primary);
  font-size: var(--fluent-font-size-caption);
  cursor: pointer;
}

.type-filter-ext:hover {
  background: var(--fluent-color-fill-subtle-secondary);
}

.type-filter-ext--on {
  border-color: var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
}

.type-filter-ext-count {
  color: var(--fluent-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.places-item--file-drop {
  outline: 2px solid var(--fluent-color-stroke-accent-soft, var(--fluent-color-fill-accent));
  outline-offset: -2px;
  background: var(--fluent-color-fill-selected);
}

/* Quick Access row: open button + hover close glyph to forget one entry. The remove
   column is always reserved so revealing it on hover never shifts the label. */
.places-row {
  display: flex;
  align-items: stretch;
  gap: 2px;
}

.places-open {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
}

.places-remove {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.4rem;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
}

.places-row:hover .places-remove,
.places-row:focus-within .places-remove {
  opacity: 1;
  pointer-events: auto;
}

.places-remove:hover {
  background: var(--fluent-color-fill-control-hover);
  color: var(--fluent-color-status-danger);
}

.places-heading--row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.places-clear {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font: inherit;
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-regular);
  padding: 0 2px;
  cursor: pointer;
}

.places-clear:hover {
  color: var(--fluent-color-text-primary);
  text-decoration: underline;
}

.places-sep {
  height: 1px;
  margin: var(--fluent-space-xs) var(--fluent-space-sm);
  background: var(--fluent-color-stroke-divider);
}

.drill-slider-block {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-sm) var(--fluent-space-sm) var(--fluent-space-md);
}

.drill-slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.drill-slider-label {
  font-size: var(--fluent-font-size-caption);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-secondary);
}

.drill-slider-value {
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--fluent-color-text-primary);
}

.drill-depth-slider {
  width: 100%;
  margin: 0;
  accent-color: var(--fluent-color-fill-accent);
  cursor: pointer;
}

.drill-depth-slider:focus-visible {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 2px;
}

.drill-slider-ticks {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.drill-slider-tick {
  min-width: 1.4rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  cursor: pointer;
}

.drill-slider-tick:hover,
.drill-slider-tick:focus-visible {
  color: var(--fluent-color-text-primary);
}

.drill-slider-tick--active {
  color: var(--fluent-color-fill-accent);
  font-weight: var(--fluent-font-weight-semibold);
}

.drill-slider-sep {
  margin-top: var(--fluent-space-sm);
  margin-bottom: var(--fluent-space-md);
}

.navigator-chrome-sep {
  display: inline-block;
  width: 1px;
  height: 1.1rem;
  margin-inline: var(--fluent-space-xs);
  background: var(--fluent-color-stroke-divider);
  flex-shrink: 0;
}

.wg-menu {
  flex-shrink: 0;
}

.wg-trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  max-width: 12rem;
  height: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  font-weight: var(--fluent-font-weight-semibold);
}

.wg-trigger:hover:not(:disabled) {
  background: var(--fluent-color-fill-subtle-secondary);
}

.wg-trigger--active {
  background: var(--fluent-color-fill-selected);
  border-color: var(--fluent-color-stroke-accent-soft, var(--fluent-color-fill-accent));
}

.wg-trigger-label {
  max-width: 7rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fluent-font-size-caption);
}

/* 工作组下拉两列布局：左列组列表（自带滚动，名称过长省略），右列操作。
 * 右列用 max-content（配合 .places-item span 的 nowrap 即等于完整文案宽度），
 * 保证操作项文字不被省略号截断；可压缩余量留给左列，并放宽弹层上限。 */
.wg-popover {
  display: grid;
  grid-template-columns: minmax(11rem, 1fr) max-content;
  align-items: start;
  column-gap: var(--fluent-space-xs);
  max-width: min(34rem, calc(100vw - 2rem));
  overflow: hidden;
}

.wg-popover-list {
  min-width: 0;
}

.wg-popover-scroll {
  max-height: min(56vh, 22rem);
  overflow-y: auto;
}

.wg-popover-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: var(--fluent-space-sm);
  border-left: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.breadcrumbs {
  position: relative;
  /* Path bar keeps a usable minimum width and grows to fill the line. Combined
     with the navigator-chrome `flex-wrap`, a long path no longer pushes the row
     past the viewport — instead the bar wraps to its own line. `overflow: hidden`
     clips the crumbs inside the box. */
  flex: 1 1 16rem;
  min-width: 12rem;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  overflow: hidden;
  min-height: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  cursor: text;
}

.breadcrumbs:hover {
  background: var(--fluent-color-fill-subtle-secondary);
}

/* FIL-54: 非磁盘慢路径加载时路径栏底边轻提示，不遮挡交互。 */
.breadcrumbs--loading::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    var(--fluent-color-fill-accent) 35%,
    var(--fluent-color-fill-accent) 65%,
    transparent 100%
  );
  background-size: 200% 100%;
  animation: breadcrumbs-loading-sweep 1.1s linear infinite;
  pointer-events: none;
}

@keyframes breadcrumbs-loading-sweep {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}

.crumb-seg {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 1;
  min-width: 0;
}

.crumb {
  display: inline-flex;
  align-items: center;
  max-width: 10rem;
  border: 0;
  padding: 0.1rem 0.25rem;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: var(--fluent-color-text-primary);
  font: inherit;
  font-size: var(--fluent-font-size-body);
  cursor: pointer;
}

.crumb:hover,
.crumb:focus-visible {
  background: var(--fluent-color-fill-selected);
  outline: none;
}

/* File-drag drop target on a real folder segment (matches tab / Places highlight). */
.crumb--file-drop {
  outline: 2px solid var(--fluent-color-stroke-accent-soft, var(--fluent-color-fill-accent));
  outline-offset: -2px;
  background: var(--fluent-color-fill-selected);
}

/* ADR 0031: the drill chip at the end of the breadcrumb — click to turn it off. */
.crumb--drill {
  flex-shrink: 0;
  gap: 0.2rem;
  max-width: none;
  margin-left: 0.2rem;
  color: var(--fluent-color-text-secondary);
  border: 1px solid var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-accent-soft, transparent);
}

.crumb--drill:hover,
.crumb--drill:focus-visible {
  color: var(--fluent-color-text-primary);
  background: var(--fluent-color-fill-selected);
}

.crumb-drill-icon {
  flex-shrink: 0;
}

.crumb-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.crumb-chevron-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.crumb-chevron {
  border: 0;
  padding: 0.1rem 0.2rem;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.crumb-chevron:hover,
.crumb-chevron:focus-visible,
.crumb-chevron--open {
  background: var(--fluent-color-fill-selected);
  color: var(--fluent-color-text-primary);
  outline: none;
}

/* Portaled to body (fixed via inline style) so path-bar overflow cannot clip it. */
.crumb-menu {
  min-width: 11rem;
  max-width: min(18rem, 70vw);
  max-height: min(18rem, 50vh);
  overflow: auto;
  padding: var(--fluent-space-xs);
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  box-shadow: var(--fluent-shadow-flyout);
}

.crumb-menu-status {
  -webkit-user-select: text;
  user-select: text;
  margin: 0;
  padding: var(--fluent-space-sm);
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.crumb-menu-status--error {
  color: var(--fluent-color-status-danger);
}

.crumb-menu-item {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  width: 100%;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  padding: 0.35rem 0.5rem;
  background: transparent;
  color: var(--fluent-color-text-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.crumb-menu-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.crumb-menu-item:hover,
.crumb-menu-item:focus-visible {
  background: var(--fluent-color-fill-selected);
  outline: none;
}

.crumb-menu-item--active {
  background: var(--fluent-color-fill-subtle-secondary, var(--fluent-color-fill-selected));
  font-weight: var(--fluent-font-weight-semibold);
}

.crumb-placeholder {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  padding-inline: var(--fluent-space-xs);
}

.address-input {
  flex: 1 1 16rem;
  min-width: 12rem;
  height: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  font: inherit;
}

.address-input:hover {
  background: var(--fluent-color-fill-subtle-secondary);
}

.address-input:focus {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 1px;
  background: var(--fluent-color-fill-control);
}

.address-go {
  height: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
}

.provider-query-bar {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  flex: 0 1 auto;
  min-width: 0;
}

.provider-query-input {
  width: 9rem;
  min-width: 6rem;
  max-width: 12rem;
  height: var(--fluent-control-height-standard);
  min-height: var(--fluent-control-height-standard);
}

.tabstrip {
  display: flex;
  align-items: flex-end;
  gap: var(--fluent-space-xs);
  min-height: var(--fluent-control-height-standard);
  flex-shrink: 0;
  /* Many tabs must scroll inside the strip, not widen the document: without a
     scroll boundary the overflowing tab row grows the page's scrollWidth, the
     content panels stay viewport-wide, and scrolling right reveals the white
     area behind them. `min-width: 0` lets this flex child shrink. */
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: var(--fluent-space-xs) var(--fluent-space-md) 0;
  border-bottom: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-subtle);
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.tabstrip::-webkit-scrollbar {
  display: none;
}

.tabstrip--reordering,
.tabstrip--reordering .tab {
  cursor: grabbing;
}

.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  flex-shrink: 0;
  max-width: 14rem;
  min-height: var(--fluent-control-height-standard);
  padding: 0 var(--fluent-space-sm) 0 var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid transparent;
  border-bottom: 0;
  border-radius: var(--fluent-radius-sm) var(--fluent-radius-sm) 0 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  font: inherit;
  cursor: grab;
  touch-action: none;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  user-select: none;
}

.tab .tab-icon,
.tab .tab-label {
  pointer-events: none;
}

.tab:hover:not(:disabled) {
  background: var(--fluent-color-fill-control-hover);
  color: var(--fluent-color-text-primary);
}

.tab--active {
  background: var(--fluent-color-fill-control);
  border-color: var(--fluent-color-stroke-divider);
  color: var(--fluent-color-text-primary);
  font-weight: var(--fluent-font-weight-semibold);
  box-shadow: inset 0 -2px 0 var(--fluent-color-fill-accent);
}

/* AIA-227 / AIA-245: pinned tabs keep a durable accent (left bar + pin glyph, not hover-only). */
.tab--pinned {
  border-color: var(--fluent-color-stroke-accent-soft, var(--fluent-color-fill-accent));
  border-left: 3px solid var(--fluent-color-fill-accent);
  padding-left: calc(var(--fluent-space-md) - 2px);
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--fluent-color-fill-accent) 35%, transparent);
}

.tab--pinned.tab--active {
  border-color: var(--fluent-color-fill-accent);
  border-left-color: var(--fluent-color-fill-accent);
  box-shadow:
    inset 0 -2px 0 var(--fluent-color-fill-accent),
    inset 0 0 0 1px
      color-mix(in srgb, var(--fluent-color-fill-accent) 45%, transparent);
}

.tab--drag-over {
  background: color-mix(in srgb, var(--fluent-color-fill-selected) 70%, transparent);
}

.tab--drop-before::before,
.tab--drop-after::after {
  content: "";
  position: absolute;
  top: 4px;
  bottom: 2px;
  width: 3px;
  border-radius: 2px;
  background: var(--fluent-color-fill-accent);
  box-shadow: 0 0 0 1px
    color-mix(in srgb, var(--fluent-color-fill-accent) 35%, transparent);
  pointer-events: none;
  z-index: 1;
}

.tab--drop-before::before {
  left: -3px;
}

.tab--drop-after::after {
  right: -3px;
}

.tab--file-drop {
  outline: 2px solid var(--fluent-color-stroke-accent-soft, var(--fluent-color-fill-accent));
  outline-offset: -2px;
  background: var(--fluent-color-fill-selected);
}

.tab--dragging {
  opacity: 0.4;
  color: transparent;
  background: color-mix(in srgb, var(--fluent-color-fill-subtle-secondary) 80%, transparent);
  border-color: var(--fluent-color-stroke-divider);
  border-style: dashed;
  box-shadow: none;
}

.tab--dragging .tab-pin,
.tab--dragging .tab-icon,
.tab--dragging .tab-label,
.tab--dragging .tab-close {
  visibility: hidden;
}

.tab--landed {
  animation: tab-land 280ms ease-out;
}

@keyframes tab-land {
  0% {
    transform: translateY(-3px) scale(1.03);
  }
  100% {
    transform: none;
  }
}

.tab:active {
  cursor: grabbing;
}

.tab-drag-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 10000;
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  max-width: 14rem;
  padding: 0 var(--fluent-space-sm) 0 var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-sm) var(--fluent-radius-sm) 0 0;
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  font: inherit;
  font-weight: var(--fluent-font-weight-semibold);
  box-shadow: var(--fluent-shadow-flyout);
  opacity: 0.96;
  pointer-events: none;
  will-change: transform;
}

.tab-drag-ghost--pinned {
  border-left: 3px solid var(--fluent-color-fill-accent);
  padding-left: calc(var(--fluent-space-md) - 2px);
}

.tab-drag-ghost .tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 已固定标签的状态图标（不可点击；未固定时不展示） */
.tab-pin {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 22%, transparent);
  color: var(--fluent-color-fill-accent);
  opacity: 1;
  pointer-events: none;
}

.tab-close {
  pointer-events: auto;
  cursor: pointer;
  touch-action: manipulation;
}

.tab-icon {
  flex-shrink: 0;
  opacity: 0.85;
}

.tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-close {
  flex-shrink: 0;
  width: 1.25rem;
  height: 1.25rem;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
}

.tab-close:hover {
  background: var(--fluent-color-fill-control-pressed);
  opacity: 1;
}

/* ADR 0034: hold-reveal 引导态。徽标覆盖关闭图标位，不改变标签本体。 */
.tab--guide .tab-close {
  visibility: hidden;
}

.tab-guide-badge {
  position: absolute;
  right: var(--fluent-space-sm);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.1rem;
  height: 1.1rem;
  padding: 0 0.2rem;
  border-radius: 999px;
  background: var(--fluent-color-fill-accent);
  color: var(--fluent-color-text-on-accent);
  font-size: var(--fluent-font-size-caption);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

/* ADR 0034 二期：高亮态锚点 + 键名芯片（无数字序号的目标）。 */
.guide-anchor {
  position: relative;
}

.guide-highlight-badge {
  position: absolute;
  right: -2px;
  top: -2px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  height: 1.05rem;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--fluent-color-fill-accent);
  color: var(--fluent-color-text-on-accent);
  font-size: var(--fluent-font-size-caption);
  white-space: nowrap;
  pointer-events: none;
}

.tab--add {
  min-width: var(--fluent-control-height-standard);
  justify-content: center;
  padding-inline: 0;
}

.tab-context-menu {
  min-width: 8rem;
  padding: var(--fluent-space-xs);
  display: flex;
  flex-direction: column;
  gap: 2px;
  box-shadow: var(--fluent-shadow-flyout);
}

.tab-context-menu.tab-context-sub {
  min-width: 12rem;
  z-index: 1201;
}

.tab-context-sep {
  height: 1px;
  margin: var(--fluent-space-xs) var(--fluent-space-sm);
  background: var(--fluent-color-stroke-divider);
}

.tab-context-item--submenu {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-md);
}

.tab-context-chevron {
  color: var(--fluent-color-text-secondary);
  line-height: 1;
}

.tab-context-item {
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  cursor: pointer;
}

.tab-context-item:hover,
.tab-context-item:focus-visible {
  background: var(--fluent-color-fill-selected);
  outline: none;
}

.tab-context-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.tab-context-item:disabled:hover,
.tab-context-item:disabled:focus-visible {
  background: transparent;
}

.body {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.workspace {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* Hard guard: nothing inside the workspace may widen the document. `clip`
     (not `hidden`) clips the horizontal axis only and keeps `overflow-y: visible`
     so the chrome flyout menus still render below their triggers. */
  overflow-x: clip;
}

/* AIA-276: wrapper for v-show chrome; contents keeps flex children as before. */
.navigator-chrome-host {
  display: contents;
}

/* Two independent regions: the product menu (fixed at top) and the folder
   tree (the only scrollable area). The sidenav itself must never scroll —
   scrolling the tree must not move the menu out of view. */
.sidenav {
  position: relative;
  width: var(--fluent-sidenav-width);
  flex-shrink: 0;
  padding: var(--fluent-space-sm);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  transition: width 140ms ease;
}

/* No width animation while dragging the splitter — the transition is for the
   collapse/expand toggle only, otherwise live resize would feel rubbery. */
.sidenav--resizing {
  transition: none;
}

/* The folder tree is a flex child of the sidenav; the wrapper carries the
   grow/scroll contract so collapse can hide the whole region via v-show. */
.sidenav-tree-region {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Collapse toggle. Expanded: overlaid on the first menu item's right edge
   (out of flex flow). Collapsed: a normal-flow row of its own at the top. */
.sidenav-collapse {
  position: absolute;
  top: var(--fluent-space-sm);
  right: var(--fluent-space-sm);
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--fluent-control-height-standard);
  height: var(--fluent-list-row-height-standard);
  padding: 0;
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
}

.sidenav-collapse:hover {
  background: var(--fluent-color-fill-control-hover);
  color: var(--fluent-color-text-primary);
}

/* Expanded: the chevron points left (collapse toward the edge); reserve room
   on the lead item so its label never runs under the overlaid toggle. */
.sidenav-collapse-icon--flip {
  transform: scaleX(-1);
}

.sidenav:not(.sidenav--collapsed) .sidenav-item--lead {
  padding-right: calc(var(--fluent-control-height-standard) + var(--fluent-space-sm));
}

/* Collapsed rail: the toggle becomes its own row, items center to icons only. */
.sidenav--collapsed {
  align-items: stretch;
}

.sidenav--collapsed .sidenav-collapse {
  position: static;
  width: 100%;
  height: var(--fluent-list-row-height-standard);
}

.sidenav--collapsed .sidenav-item {
  justify-content: center;
  padding-inline: 0;
}

.sidenav--collapsed .sidenav-label,
.sidenav--collapsed .later-badge {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .sidenav {
    transition: none;
  }
}

.sidenav-splitter {
  position: relative;
  flex: 0 0 5px;
  width: 5px;
  margin: 0;
  padding: 0;
  border: 0;
  border-right: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: transparent;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}

.sidenav-splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -2px;
  right: -2px;
}

.sidenav-splitter:hover,
.sidenav-splitter:focus-visible,
.sidenav-splitter--active {
  border-right-color: var(--fluent-color-stroke-accent-soft);
  background: color-mix(in srgb, var(--fluent-color-fill-accent) 18%, transparent);
}

.sidenav-item {
  position: relative;
  flex: 0 0 auto;
  width: 100%;
  justify-content: flex-start;
  gap: var(--fluent-space-sm);
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.sidenav-item:hover:not(:disabled) {
  background: var(--fluent-color-fill-control-hover);
}

.sidenav-item--active {
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
  color: var(--fluent-color-text-primary);
}

.sidenav-item--active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--fluent-color-stroke-accent-soft);
}

.sidenav-icon {
  color: var(--fluent-color-fill-accent);
}

.sidenav-item--active .sidenav-icon {
  color: var(--fluent-color-stroke-accent-soft);
}

.sidenav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidenav-item--later {
  opacity: 0.55;
  cursor: not-allowed;
}

.later-badge {
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: var(--fluent-space-lg);
  overflow: auto;
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
}

.content--navigator {
  padding-top: var(--fluent-space-md);
}

.statusbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-md);
  min-height: var(--fluent-statusbar-height);
  flex-shrink: 0;
  padding-inline: var(--fluent-space-md);
  border-top: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  background: var(--fluent-color-fill-layer-alt);
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.status-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  -webkit-user-select: text;
  user-select: text;
}

.status-primary {
  flex: 1;
}

.status-trailing {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  flex-shrink: 0;
}

.status-health {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 28ch;
  -webkit-user-select: text;
  user-select: text;
}

.status-refresh {
  border: 0;
  background: transparent;
  color: var(--fluent-color-fill-accent);
  font: inherit;
  cursor: pointer;
  min-height: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-sm);
}

.close-confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--fluent-space-lg);
  background: color-mix(in srgb, var(--fluent-color-text-primary) 28%, transparent);
}

.close-confirm-dialog {
  width: min(26rem, 100%);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  box-shadow: var(--fluent-shadow-flyout);
}

.close-confirm-title {
  margin: 0;
  font-size: var(--fluent-font-size-subtitle);
  font-weight: var(--fluent-font-weight-semibold);
}

.close-confirm-message {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  line-height: 1.45;
  -webkit-user-select: text;
  user-select: text;
}

.close-confirm-remember {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  font-size: var(--fluent-font-size-body);
}

.close-confirm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--fluent-space-sm);
}

.folder-search-notice {
  overflow-wrap: anywhere;
}

.navigator-filter-inline {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  flex: 0 1 14rem;
  min-width: 8rem;
  max-width: 18rem;
  height: var(--fluent-control-height-standard);
  padding-inline: var(--fluent-space-sm);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
}

.navigator-filter-inline:focus-within {
  outline: 2px solid var(--fluent-color-stroke-focus);
  outline-offset: 1px;
  background: var(--fluent-color-fill-control);
}

.navigator-filter-icon {
  color: var(--fluent-color-fill-accent);
  flex-shrink: 0;
}

.navigator-filter-input {
  flex: 1;
  min-width: 0;
  min-height: calc(var(--fluent-control-height-standard) - 4px);
  height: calc(var(--fluent-control-height-standard) - 4px);
  border: 0;
  padding-inline: 0;
  background: transparent;
  box-shadow: none;
}

.navigator-filter-input:focus {
  outline: none;
  box-shadow: none;
}

.navigator-filter-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  min-width: 1.5rem;
  min-height: 1.5rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  flex-shrink: 0;
}

.navigator-filter-clear:hover {
  color: var(--fluent-color-text-primary);
  background: var(--fluent-color-fill-selected);
}
</style>
