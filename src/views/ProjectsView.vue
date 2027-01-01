<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * AIA-213 / C7 — Projects UI talks only to Workspace disk APIs (C1–C6).
 * Legacy projects.json is no longer the authority.
 */
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { invoke } from "@tauri-apps/api/core";
import {
  applyProjectSilentSwitch,
  openPathsAsNavigatorTabs,
  snapshotLeavingOpenState,
  type SilentSwitchResult,
} from "../state/navigatorBrowse";
import { normalizePathKey } from "../state/pathKey";
import { ensureWorkGroupActive, openWorkGroupMemberTab } from "../state/workGroup";
import { openConfirmDialog } from "../state/confirmDialog";
import {
  DISPLAY_NAME_LIMITS,
  invalidNameMessage,
  normalizeDisplayName,
} from "../state/displayName";
import { toastError, toastInfo, toastSuccess } from "../state/toast";
import { createListPointerReorder } from "../state/listPointerReorder";
import FluentIcon from "../components/icons/FluentIcon.vue";
import HelpLink from "../help/components/HelpLink.vue";
import HintBubble from "../help/components/HintBubble.vue";
import {
  recordListMenuOpen,
  recordListReorderDone,
  recordListRenameDblclick,
  recordProjectActivate,
} from "../help/tips/index.ts";
import { AI_ADDON_ENABLED } from "../config/flavor";
import { aiProjectOpenEditor } from "../ai";
import {
  listOpenTools,
  toolsForProject,
  type OpenToolInfo,
} from "../state/openTools";
import ProjectAiPanel from "../ai/ProjectAiPanel.vue";

const { t } = useI18n();
const aiAddonEnabled = AI_ADDON_ENABLED;

/** Member junction surfaced as a path card (openPath = real target). */
type WorkspaceLink = {
  id: string;
  path: string;
  label: string;
  kind: string;
  addedAt: number;
};

/** View-model for one disk Workspace (id === slug). */
type UserProject = {
  id: string;
  name: string;
  description: string;
  workGroupId?: string | null;
  workspaceLinks: WorkspaceLink[];
  context: string;
  createdAt: number;
  updatedAt: number;
  path: string;
};

type UserProjects = {
  projects: UserProject[];
  activeProjectId: string | null;
};

type WorkGroupOption = {
  id: string;
  name: string;
  isDefault: boolean;
  memberPaths?: string[];
};

type WorkspaceListResult = {
  projectsRoot: string;
  workspaces: Array<{
    path: string;
    project: {
      slug: string;
      displayName: string;
      description: string;
      boundWorkGroupId?: string | null;
      createdAt: number;
      updatedAt: number;
    };
  }>;
  activeSlug: string | null;
};

type WorkspaceMember = {
  name: string;
  junctionPath: string;
  targetPath: string;
  openPath: string;
};

type ActivateWorkspaceResult = {
  workspace: { path: string; project: WorkspaceListResult["workspaces"][0]["project"] };
  index: { activeProject?: { slug: string } | null };
  silentSwitch: SilentSwitchResult | null;
};

const PROJECT_ERROR_KEYS: Record<string, string> = {
  PROJECT_DEFAULT_WORK_GROUP_FORBIDDEN: "projects.errorDefaultWorkGroup",
  PROJECT_UNKNOWN_WORK_GROUP: "projects.errorUnknownWorkGroup",
  PROJECT_UNBOUND: "projects.errorUnbound",
  PROJECT_WORKSPACE_NOT_FOUND: "projects.errorWorkspaceNotFound",
  PROJECT_SLUG_CONFLICT: "projects.errorSlugConflict",
  PROJECT_SILENT_SWITCH_SAVE_PROMPT: "workGroups.errorSavePrompt",
};

function mapProjectError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [code, key] of Object.entries(PROJECT_ERROR_KEYS)) {
    if (raw.includes(code)) return t(key);
  }
  return raw;
}

/** 打开成员标签前的工作组切换失败：不跳转，给出可见提示。 */
function reportWorkGroupSwitch(code: string): void {
  const msg =
    code === "REQUIRE_SAVE_PROMPT" ? t("workGroups.errorSavePrompt") : code;
  error.value = msg;
  toastError(msg);
}

const router = useRouter();
const route = useRoute();
const document = ref<UserProjects | null>(null);
const workGroups = ref<WorkGroupOption[]>([]);
const selectedId = ref<string | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
/** Project "open with" launchers — shared with the file Navigator registry. */
const projectOpenTools = ref<OpenToolInfo[]>([]);

const newName = ref("");
const bindWorkGroupId = ref("");
const createFromWorkGroupId = ref("");
const creatingFromWorkGroup = ref(false);
const syncingMembers = ref(false);
const sidePanelOpen = ref(true);
const linkPath = ref("");
const contextDraft = ref("");

const selected = computed(
  () => document.value?.projects.find((p) => p.id === selectedId.value) ?? null,
);

const bindableWorkGroups = computed(() =>
  workGroups.value.filter((group) => !group.isDefault && group.id !== "default-work-group"),
);

const boundWorkGroupName = computed(() => {
  const id = selected.value?.workGroupId;
  if (!id) return null;
  return workGroups.value.find((group) => group.id === id)?.name ?? id;
});

function mapListItem(
  item: WorkspaceListResult["workspaces"][0],
  extras?: Partial<Pick<UserProject, "workspaceLinks" | "context">>,
): UserProject {
  const p = item.project;
  return {
    id: p.slug,
    name: p.displayName,
    description: p.description,
    workGroupId: p.boundWorkGroupId ?? null,
    workspaceLinks: extras?.workspaceLinks ?? [],
    context: extras?.context ?? "",
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    path: item.path,
  };
}

function membersToLinks(members: WorkspaceMember[]): WorkspaceLink[] {
  return members.map((m) => ({
    id: m.name,
    path: m.openPath,
    label: m.name,
    kind: "folder",
    addedAt: 0,
  }));
}

async function loadProjectDetails(slug: string): Promise<{
  workspaceLinks: WorkspaceLink[];
  context: string;
}> {
  const [members, context] = await Promise.all([
    invoke<WorkspaceMember[]>("projects_workspace_member_list", { slug }),
    invoke<string>("projects_workspace_context_get", { slug }),
  ]);
  return {
    workspaceLinks: membersToLinks(members),
    context,
  };
}

async function patchSelectedDetails(slug: string) {
  if (!document.value) return;
  const details = await loadProjectDetails(slug);
  const idx = document.value.projects.findIndex((p) => p.id === slug);
  if (idx < 0) return;
  document.value.projects[idx] = {
    ...document.value.projects[idx],
    ...details,
  };
}

async function refresh(preferSlug?: string | null) {
  loading.value = true;
  error.value = null;
  try {
    const [list, wgDoc] = await Promise.all([
      invoke<WorkspaceListResult>("projects_workspace_list"),
      invoke<{ workGroups: WorkGroupOption[] }>("work_groups_get"),
    ]);
    workGroups.value = wgDoc.workGroups;
    const projects = list.workspaces.map((w) => mapListItem(w));
    document.value = {
      projects,
      activeProjectId: list.activeSlug,
    };
    const prefer = preferSlug ?? selectedId.value;
    if (prefer && projects.some((p) => p.id === prefer)) {
      selectedId.value = prefer;
    } else {
      selectedId.value = list.activeSlug ?? projects[0]?.id ?? null;
    }
    if (selectedId.value) {
      await patchSelectedDetails(selectedId.value);
    }
    syncBindDraft();
    syncContextDraft();
  } catch (err) {
    error.value = mapProjectError(err);
  } finally {
    loading.value = false;
  }
}

function syncContextDraft() {
  contextDraft.value = selected.value?.context ?? "";
}

function syncBindDraft() {
  bindWorkGroupId.value = selected.value?.workGroupId ?? "";
}

async function selectProject(id: string) {
  // 未保存的 Context 草稿不能被切走时静默吞掉 —— 先让用户决定。
  if (selected.value && id !== selected.value.id && contextDraft.value !== selected.value.context) {
    const { confirmed } = await openConfirmDialog({
      title: t("projects.discardContextTitle"),
      message: t("projects.discardContextMessage"),
      confirmLabel: t("projects.discardContextConfirm"),
      cancelLabel: t("common.cancel"),
      danger: true,
    });
    if (!confirmed) return;
  }
  error.value = null;
  selectedId.value = id;
  syncBindDraft();
  try {
    const result = await invoke<ActivateWorkspaceResult>("projects_workspace_activate", {
      slug: id,
      liveOpenState: snapshotLeavingOpenState(),
    });
    if (document.value) {
      document.value.activeProjectId = result.index.activeProject?.slug ?? id;
    }
    await patchSelectedDetails(id);
    syncContextDraft();
    const soft = await applyProjectSilentSwitch(result.silentSwitch);
    if (soft?.openedMemberPaths?.length) {
      toastInfo(
        t("workGroups.softSync", { paths: soft.openedMemberPaths.join(", ") }),
      );
    }
    recordProjectActivate({
      projectId: id,
      projectCount: document.value?.projects.length ?? 0,
    });
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

async function reorderProjects(fromId: string, toId: string) {
  error.value = null;
  try {
    const list = await invoke<WorkspaceListResult>("projects_workspace_reorder", {
      fromSlug: fromId,
      toSlug: toId,
    });
    const prior = document.value;
    const projects = list.workspaces.map((w) => {
      const old = prior?.projects.find((p) => p.id === w.project.slug);
      return mapListItem(
        w,
        old
          ? {
              workspaceLinks: old.workspaceLinks,
              context: old.context,
            }
          : undefined,
      );
    });
    document.value = {
      projects,
      activeProjectId: list.activeSlug,
    };
    recordListReorderDone();
  } catch (err) {
    error.value = mapProjectError(err);
    toastError(error.value);
  }
}

/** C3 non-drag alternative: move one project up/down via the same reorder IPC. */
function canMoveProject(projectId: string, delta: number): boolean {
  const list = document.value?.projects ?? [];
  const idx = list.findIndex((project) => project.id === projectId);
  if (idx < 0) return false;
  return idx + delta >= 0 && idx + delta < list.length;
}

async function moveProjectByStep(projectId: string, delta: number) {
  const list = document.value?.projects ?? [];
  const idx = list.findIndex((project) => project.id === projectId);
  const target = idx >= 0 ? list[idx + delta] : undefined;
  listMoreOpenId.value = null;
  projectMoreOpen.value = false;
  if (!target) return;
  await reorderProjects(projectId, target.id);
}

const {
  dragFromId: listDragFromId,
  dragOverId: listDragOverId,
  dragMoved: listDragMoved,
  dragPreview: listDragPreview,
  dropEdge: listDropEdge,
  landedId: listLandedId,
  onPointerDown: onListPointerDown,
  shouldSuppressActivate: shouldSuppressProjectActivate,
  dispose: disposeListReorder,
} = createListPointerReorder({
  onReorder: reorderProjects,
  getPreview: (itemId) => {
    const project = document.value?.projects.find((item) => item.id === itemId);
    if (!project) return null;
    return {
      label: project.name,
      meta: project.workGroupId
        ? t("projects.listSummaryBound", { members: project.workspaceLinks.length })
        : t("projects.listSummary", { members: project.workspaceLinks.length }),
    };
  },
});

async function onProjectActivate(id: string) {
  if (shouldSuppressProjectActivate()) return;
  await selectProject(id);
}

const creatingProject = ref(false);

async function createProject() {
  // 并发建项目会真建出两个目录（slug 后缀递增），必须挡住双击/连按回车。
  if (creatingProject.value) return;
  const message = invalidNameMessage(newName.value, DISPLAY_NAME_LIMITS.project);
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  error.value = null;
  creatingProject.value = true;
  try {
    const created = await invoke<{ project: { slug: string } }>("projects_workspace_create", {
      displayName: newName.value.trim() || t("projects.defaultName"),
      description: null,
      slug: null,
      workGroupId: null,
    });
    const slug = created.project.slug;
    newName.value = "";
    // Refresh list then select/activate so rename & detail edit target the new project (AIA-247).
    await refresh(slug);
    await selectProject(slug);
  } catch (err) {
    error.value = mapProjectError(err);
  } finally {
    creatingProject.value = false;
  }
}

type PromoteWorkspaceResult = {
  workspace: { project: { slug: string; displayName: string }; path: string };
};

/** 从工作组创建项目：同一工作组可重复创建（后端每次分配新的唯一 slug）。 */
async function createProjectFromWorkGroup() {
  const groupId = createFromWorkGroupId.value.trim();
  if (!groupId || creatingFromWorkGroup.value) return;
  const groupName = workGroups.value.find((group) => group.id === groupId)?.name ?? groupId;
  // D4: preview + confirm before creating an on-disk project directory; source WG kept.
  const { confirmed } = await openConfirmDialog({
    title: t("workGroups.promoteToProject"),
    message: t("workGroups.promotePreviewMessage", { name: groupName }),
    confirmLabel: t("workGroups.promoteToProject"),
  });
  if (!confirmed) return;
  error.value = null;
  creatingFromWorkGroup.value = true;
  try {
    const result = await invoke<PromoteWorkspaceResult>(
      "projects_workspace_promote_from_work_group",
      { workGroupId: groupId },
    );
    const slug = result.workspace.project.slug;
    await focusProjectWithoutActivate(slug);
    toastSuccess(t("projects.createFromWorkGroupDone", { name: groupName }));
  } catch (err) {
    error.value = mapProjectError(err);
    toastError(error.value);
  } finally {
    creatingFromWorkGroup.value = false;
  }
}

const renamingProject = ref(false);
const projectRenameDraft = ref("");
const projectMoreOpen = ref(false);
const projectRenameInputEl = ref<HTMLInputElement | null>(null);
const projectMoreMenuEl = ref<HTMLElement | null>(null);
const projectMoreTriggerEl = ref<HTMLElement | null>(null);
const projectTitleRowEl = ref<HTMLElement | null>(null);
const listMoreOpenId = ref<string | null>(null);
const listMoreMenuEl = ref<HTMLElement | null>(null);
const listMoreMenuStyle = ref<Record<string, string>>({});
const projectMoreMenuStyle = ref<Record<string, string>>({});
const pathMenuPath = ref<string | null>(null);
const pathMenuEl = ref<HTMLElement | null>(null);
const pathMenuStyle = ref<Record<string, string>>({});
/** "在其他地方打开" floating menu (Explorer + project-capable open tools). */
const elsewhereOpen = ref(false);
const elsewhereMenuEl = ref<HTMLElement | null>(null);
const elsewhereTriggerEl = ref<HTMLElement | null>(null);
const elsewhereMenuStyle = ref<Record<string, string>>({});
const listRenamingId = ref<string | null>(null);
const listRenameDraft = ref("");
const listRenameInputEl = ref<HTMLInputElement | null>(null);
const masterListEl = ref<HTMLElement | null>(null);

const listMoreProject = computed(
  () => document.value?.projects.find((p) => p.id === listMoreOpenId.value) ?? null,
);

function positionMorePopover(
  anchor: HTMLElement,
  styleRef: typeof listMoreMenuStyle,
) {
  const rect = anchor.getBoundingClientRect();
  const menuWidth = Math.min(160, window.innerWidth * 0.7);
  let left = rect.right - menuWidth;
  if (left < 8) left = 8;
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuWidth - 8);
  }
  styleRef.value = {
    position: "fixed",
    top: `${Math.round(rect.bottom + 4)}px`,
    left: `${Math.round(left)}px`,
    zIndex: "1200",
  };
}

function setListRenameInputEl(el: unknown) {
  listRenameInputEl.value = el instanceof HTMLInputElement ? el : null;
}

function startProjectInlineRename(event?: Event) {
  if (!selected.value) return;
  if (event?.type === "dblclick") recordListRenameDblclick();
  projectRenameDraft.value = selected.value.name;
  renamingProject.value = true;
  projectMoreOpen.value = false;
  listMoreOpenId.value = null;
  listRenamingId.value = null;
  void nextTick(() => {
    projectRenameInputEl.value?.focus();
    projectRenameInputEl.value?.select();
  });
}

function cancelProjectInlineRename() {
  renamingProject.value = false;
  projectRenameDraft.value = "";
}

/**
 * Brief focus loss (window switch / focus stolen) must not exit rename; refocus.
 * Real exits: Enter commits / Esc cancels / pointerdown outside cancels.
 */
function onProjectRenameBlur() {
  queueMicrotask(() => {
    if (!renamingProject.value) return;
    const input = projectRenameInputEl.value;
    if (!input || window.document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

async function commitProjectInlineRename() {
  if (!selected.value || !renamingProject.value) return;
  const raw = projectRenameDraft.value;
  const message = invalidNameMessage(raw, DISPLAY_NAME_LIMITS.project);
  const next = normalizeDisplayName(raw, DISPLAY_NAME_LIMITS.project);
  renamingProject.value = false;
  projectRenameDraft.value = "";
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  if (!next || next === selected.value.name) return;
  error.value = null;
  try {
    await invoke("projects_workspace_rename", {
      slug: selected.value.id,
      displayName: next,
      newSlug: null,
    });
    toastSuccess(t("projects.renamed"));
    await refresh(selected.value.id);
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

function toggleListMore(projectId: string, event: Event) {
  event.stopPropagation();
  projectMoreOpen.value = false;
  if (listMoreOpenId.value === projectId) {
    listMoreOpenId.value = null;
    return;
  }
  const anchor =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  if (anchor) positionMorePopover(anchor, listMoreMenuStyle);
  listMoreOpenId.value = projectId;
  recordListMenuOpen();
}

function toggleProjectDetailMore() {
  listMoreOpenId.value = null;
  if (projectMoreOpen.value) {
    projectMoreOpen.value = false;
    return;
  }
  if (projectMoreTriggerEl.value) {
    positionMorePopover(projectMoreTriggerEl.value, projectMoreMenuStyle);
  }
  projectMoreOpen.value = true;
  recordListMenuOpen();
}

/** Open/close the "在其他地方打开" menu. Its entries are the shared open-tool
 *  registry (same names + order as Settings → Open tools) plus the Explorer
 *  shortcut, so how a project opens is delegated to the open-tool config. */
function toggleProjectElsewhere() {
  projectMoreOpen.value = false;
  listMoreOpenId.value = null;
  pathMenuPath.value = null;
  if (elsewhereOpen.value) {
    elsewhereOpen.value = false;
    return;
  }
  if (elsewhereTriggerEl.value) {
    positionMorePopover(elsewhereTriggerEl.value, elsewhereMenuStyle);
  }
  elsewhereOpen.value = true;
}

/** Pick an "open elsewhere" target: "explorer" or an open-tool id. */
function chooseElsewhere(target: string) {
  elsewhereOpen.value = false;
  if (target === "explorer") {
    void openWorkspaceFolderInSystemExplorer();
    return;
  }
  void openInEditor(target);
}

function startListRename(project: UserProject, event?: Event) {
  event?.stopPropagation();
  if (event?.type === "dblclick") recordListRenameDblclick();
  listMoreOpenId.value = null;
  projectMoreOpen.value = false;
  renamingProject.value = false;
  listRenamingId.value = project.id;
  listRenameDraft.value = project.name;
  void nextTick(() => {
    listRenameInputEl.value?.focus();
    listRenameInputEl.value?.select();
  });
}

function cancelListRename() {
  listRenamingId.value = null;
  listRenameDraft.value = "";
}

/**
 * Brief focus loss (window switch / focus stolen) must not exit list rename; refocus.
 * Real exits: Enter commits / Esc cancels / pointerdown outside cancels.
 */
function onListRenameBlur() {
  queueMicrotask(() => {
    if (!listRenamingId.value) return;
    const input = listRenameInputEl.value;
    if (!input || window.document.activeElement === input) return;
    input.focus({ preventScroll: true });
  });
}

async function commitListRename(projectId: string) {
  if (listRenamingId.value !== projectId) return;
  const project = document.value?.projects.find((p) => p.id === projectId);
  const raw = listRenameDraft.value;
  const message = invalidNameMessage(raw, DISPLAY_NAME_LIMITS.project);
  const next = normalizeDisplayName(raw, DISPLAY_NAME_LIMITS.project);
  listRenamingId.value = null;
  listRenameDraft.value = "";
  if (message) {
    toastError(t(message.key, message.values ?? {}));
    return;
  }
  if (!project || !next || next === project.name) return;
  error.value = null;
  try {
    await invoke("projects_workspace_rename", {
      slug: projectId,
      displayName: next,
      newSlug: null,
    });
    toastSuccess(t("projects.renamed"));
    await refresh(projectId);
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

function onProjectDetailPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (projectMoreOpen.value) {
    const inMenu = projectMoreMenuEl.value?.contains(target);
    const inTrigger = projectMoreTriggerEl.value?.contains(target);
    if (!inMenu && !inTrigger) projectMoreOpen.value = false;
  }
  if (elsewhereOpen.value) {
    const inMenu = elsewhereMenuEl.value?.contains(target);
    const inTrigger = elsewhereTriggerEl.value?.contains(target);
    if (!inMenu && !inTrigger) elsewhereOpen.value = false;
  }
  if (pathMenuPath.value && !pathMenuEl.value?.contains(target)) {
    pathMenuPath.value = null;
  }
  if (
    renamingProject.value &&
    projectTitleRowEl.value &&
    !projectTitleRowEl.value.contains(target)
  ) {
    cancelProjectInlineRename();
  }
  if (listMoreOpenId.value) {
    const trigger = masterListEl.value?.querySelector(
      `[data-list-more-id="${listMoreOpenId.value}"]`,
    );
    const inMenu = listMoreMenuEl.value?.contains(target);
    if (!inMenu && !trigger?.contains(target)) {
      listMoreOpenId.value = null;
    }
  }
  if (listRenamingId.value) {
    const row = masterListEl.value?.querySelector(
      `[data-list-item-id="${listRenamingId.value}"]`,
    );
    if (!row?.contains(target)) {
      cancelListRename();
    }
  }
}

async function bindSelectedWorkGroup() {
  if (!selected.value) return;
  error.value = null;
  try {
    await invoke("projects_workspace_bind_work_group", {
      slug: selected.value.id,
      workGroupId: bindWorkGroupId.value.trim() || null,
    });
    await refresh(selected.value.id);
    syncBindDraft();
    toastSuccess(
      bindWorkGroupId.value
        ? t("projects.noticeBound")
        : t("projects.noticeUnbound"),
    );
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

const boundMemberPaths = computed(() => {
  const id = selected.value?.workGroupId;
  if (!id) return [] as string[];
  return workGroups.value.find((group) => group.id === id)?.memberPaths ?? [];
});

/** 把绑定工作组的成员同步为项目成员（members/ junction），已存在的跳过。 */
async function syncMembersFromWorkGroup() {
  if (!selected.value?.workGroupId) {
    toastInfo(t("projects.errorUnbound"));
    return;
  }
  if (syncingMembers.value) return;
  error.value = null;
  const slug = selected.value.id;
  const paths = boundMemberPaths.value;
  if (!paths.length) {
    toastInfo(t("projects.syncMembersEmpty"));
    return;
  }
  const existing = new Set(
    selected.value.workspaceLinks.map((link) => normalizePathKey(link.path)),
  );
  const pending = paths.filter((path) => {
    const key = normalizePathKey(path);
    if (!key || existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (!pending.length) {
    toastInfo(t("projects.syncMembersNone"));
    return;
  }
  syncingMembers.value = true;
  let added = 0;
  try {
    for (const targetPath of pending) {
      try {
        await invoke("projects_workspace_member_add", {
          slug,
          targetPath,
          linkName: null,
        });
        added += 1;
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        // 同名 junction 视为已同步，不阻断其余成员。
        if (raw.includes("PROJECT_MEMBER_EXISTS")) continue;
        throw err;
      }
    }
    toastSuccess(t("projects.syncMembersDone", { count: added }));
  } catch (err) {
    error.value = mapProjectError(err);
    toastError(error.value);
  } finally {
    await patchSelectedDetails(slug);
    syncingMembers.value = false;
  }
}

const copyingProject = ref(false);

async function copyProject(project: UserProject) {
  if (copyingProject.value) return;
  listMoreOpenId.value = null;
  projectMoreOpen.value = false;
  error.value = null;
  copyingProject.value = true;
  try {
    const result = await invoke<{
      workspace: { project: { slug: string; displayName: string } };
      copiedWorkGroup?: { id: string; name: string } | null;
    }>("projects_workspace_copy", { slug: project.id });
    const slug = result.workspace.project.slug;
    toastSuccess(
      result.copiedWorkGroup
        ? t("projects.copiedWithWorkGroup", {
            name: result.workspace.project.displayName,
            workGroup: result.copiedWorkGroup.name,
          })
        : t("projects.copied", { name: result.workspace.project.displayName }),
    );
    await refresh(slug);
    await selectProject(slug);
  } catch (err) {
    error.value = mapProjectError(err);
  } finally {
    copyingProject.value = false;
  }
}

async function deleteProject(project: UserProject) {
  const confirmed = await openConfirmDialog({
    title: t("dialog.deleteTitle"),
    message: t("projects.confirmDelete", { name: project.name }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!confirmed.confirmed) return;
  listMoreOpenId.value = null;
  projectMoreOpen.value = false;
  error.value = null;
  try {
    const result = await invoke<{ deletedSlug: string; index: { activeProject?: { slug: string } | null } }>(
      "projects_workspace_delete",
      { slug: project.id },
    );
    selectedId.value = result.index.activeProject?.slug ?? null;
    await refresh(selectedId.value);
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

async function deleteSelected() {
  if (!selected.value) return;
  await deleteProject(selected.value);
}

const addingLink = ref(false);

async function addLink() {
  if (!selected.value || !linkPath.value.trim() || addingLink.value) return;
  error.value = null;
  addingLink.value = true;
  try {
    await invoke("projects_workspace_member_add", {
      slug: selected.value.id,
      targetPath: linkPath.value.trim(),
      linkName: null,
    });
    linkPath.value = "";
    await patchSelectedDetails(selected.value.id);
  } catch (err) {
    error.value = mapProjectError(err);
  } finally {
    addingLink.value = false;
  }
}

async function removeLink(linkId: string) {
  if (!selected.value) return;
  error.value = null;
  try {
    await invoke("projects_workspace_member_remove", {
      slug: selected.value.id,
      name: linkId,
    });
    await patchSelectedDetails(selected.value.id);
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

async function copyLinkPath(path: string) {
  pathMenuPath.value = null;
  const text = path.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toastSuccess(t("contextMenu.copiedPath"));
  } catch {
    toastError(t("contextMenu.opFailed"));
  }
}

function openPathMenu(event: MouseEvent, path: string) {
  event.preventDefault();
  event.stopPropagation();
  projectMoreOpen.value = false;
  listMoreOpenId.value = null;
  const text = path.trim();
  if (!text) {
    pathMenuPath.value = null;
    return;
  }
  pathMenuPath.value = text;
  pathMenuStyle.value = {
    position: "fixed",
    top: `${Math.round(event.clientY)}px`,
    left: `${Math.round(event.clientX)}px`,
    zIndex: "1200",
  };
}

const savingContext = ref(false);

async function saveContext() {
  if (!selected.value || savingContext.value) return;
  error.value = null;
  savingContext.value = true;
  try {
    await invoke("projects_workspace_context_set", {
      slug: selected.value.id,
      content: contextDraft.value,
    });
    selected.value.context = contextDraft.value;
    toastSuccess(t("projects.noticeContextSaved"));
  } catch (err) {
    error.value = mapProjectError(err);
  } finally {
    savingContext.value = false;
  }
}

async function openAllLinks() {
  if (!selected.value) return;
  error.value = null;
  try {
    const members = await invoke<WorkspaceMember[]>("projects_workspace_member_list", {
      slug: selected.value.id,
    });
    const paths = members.map((m) => m.openPath);
    if (!paths.length) {
      toastInfo(t("projects.noticeNoLinks"));
      return;
    }
    // 会话标签属于项目绑定的工作组，先在那个组里落地。
    const switchCode = await ensureWorkGroupActive(selected.value?.workGroupId ?? null);
    if (switchCode) {
      reportWorkGroupSwitch(switchCode);
      return;
    }
    await openPathsAsNavigatorTabs(paths);
    toastSuccess(t("projects.noticeOpened", { count: paths.length }));
    await router.push("/navigator");
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

/**
 * FIL-64 — 默认在本软件 Navigator 中打开 Project Workspace 目录
 *（与成员路径 openLink / openOrFocus 习惯一致）。
 */
async function openWorkspaceFolder() {
  if (!selected.value?.path) return;
  error.value = null;
  try {
    await openLink(selected.value.path);
    toastSuccess(t("projects.noticeOpenedWorkspace"));
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

/** 次要动作：在系统资源管理器中打开 Workspace 目录。 */
async function openWorkspaceFolderInSystemExplorer() {
  if (!selected.value?.path) return;
  await openPathInSystemExplorer(selected.value.path);
}

/** 在系统资源管理器中打开路径（次要；不阻塞 UI）。 */
async function openPathInSystemExplorer(path: string) {
  pathMenuPath.value = null;
  const text = path.trim();
  if (!text) return;
  error.value = null;
  try {
    const result = await invoke<{ success: boolean; error: string | null }>(
      "open_path_default",
      { path: text },
    );
    if (!result.success) {
      error.value = result.error || t("projects.openWorkspaceFailed");
      return;
    }
    toastSuccess(t("projects.noticeOpenedInSystemExplorer"));
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

async function openPathMenuInNavigator(path: string) {
  pathMenuPath.value = null;
  await openLink(path);
}

/** Load the shared open-tool registry, narrowed to project-capable launchers. */
async function refreshProjectOpenTools() {
  if (!aiAddonEnabled) return;
  try {
    projectOpenTools.value = toolsForProject(await listOpenTools());
  } catch {
    projectOpenTools.value = [];
  }
}

/** AIA-221 / A8 — open the project in any project-capable launcher from the
 * shared registry (Cursor/Qoder/QwenWork/VS Code or a custom tool). The tool's
 * project mode (workspace dir vs CONTEXT.md) is resolved backend-side. */
async function openInEditor(ideId: string) {
  if (!selected.value?.path) return;
  error.value = null;
  try {
    const report = await aiProjectOpenEditor(selected.value.path, ideId);
    if (!report.success) {
      error.value = report.error || t("projects.openEditorFailed");
      return;
    }
    const ideName =
      projectOpenTools.value.find((tool) => tool.id === ideId)?.name ?? report.ideId;
    toastSuccess(
      t("projects.noticeOpenedEditor", {
        ide: ideName,
        mode: report.mode,
      }),
    );
  } catch (err) {
    error.value = mapProjectError(err);
  }
}

async function openLink(path: string) {
  // 先切到项目绑定的工作组，再跳到该组已打开的成员标签；没有则新建（Sigma openOrFocusTabGroup）。
  const switchCode = await openWorkGroupMemberTab(
    selected.value?.workGroupId ?? null,
    path,
  );
  if (switchCode) {
    reportWorkGroupSwitch(switchCode);
    return;
  }
  await router.push("/navigator");
}

/** 聚焦项目详情但不 activate（避免 silent-switch / OpenState）。 */
async function focusProjectWithoutActivate(slug: string | null) {
  await refresh(slug);
}

onMounted(() => {
  const focusSlug =
    typeof route.query.slug === "string" && route.query.slug.trim()
      ? route.query.slug.trim()
      : null;
  void (async () => {
    await focusProjectWithoutActivate(focusSlug);
    // 消费 query，避免后续刷新仍被 query 锁死；升级落地不走 selectProject。
    if (focusSlug && route.query.slug) {
      await router.replace({ name: "projects" });
    }
  })();
  void refreshProjectOpenTools();
  window.addEventListener("pointerdown", onProjectDetailPointerDown, true);
});

onUnmounted(() => {
  window.removeEventListener("pointerdown", onProjectDetailPointerDown, true);
  disposeListReorder();
});
</script>

<template>
  <section class="fluent-page">
    <header class="fluent-page-header" data-tour-id="tour-projects-header">
      <h1 class="fluent-page-title">{{ t("projects.title") }}</h1>
      <div class="fluent-page-help-row">
        <p class="fluent-page-meta">{{ t("concepts.projects") }}</p>
        <HelpLink entry-id="projects" tour />
      </div>
    </header>

    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" class="fluent-banner fluent-banner--error" role="alert">
      {{ error }}
      <button type="button" class="fluent-control projects-error-retry" @click="refresh()">
        {{ t("common.retry") }}
      </button>
    </p>

    <div v-if="document" class="layout">
      <div
        ref="masterListEl"
        data-tour-id="tour-projects-list"
        data-tip-anchor="master-list"
        class="master-list"
        :class="{ 'master-list--reordering': listDragMoved && listDragFromId != null }"
      >
        <div class="master-list-scroll">
          <div
            v-for="project in document.projects"
            :key="project.id"
            class="fluent-surface group"
            :class="{
              'group--active fluent-accent-edge': project.id === selectedId,
              'group--dragging': listDragFromId === project.id && listDragMoved,
              'group--drop-target': listDragOverId === project.id,
              'group--drop-before':
                listDragOverId === project.id && listDropEdge === 'before',
              'group--drop-after':
                listDragOverId === project.id && listDropEdge === 'after',
              'group--landed': listLandedId === project.id,
            }"
            role="presentation"
            data-tour-id="tour-projects-group"
            :data-list-item-id="project.id"
            @pointerdown="onListPointerDown($event, project.id)"
            @click="onProjectActivate(project.id)"
          >
            <div class="group-top">
              <span class="group-head">
                <span class="fluent-icon-wash">
                  <FluentIcon name="board" size="md" />
                </span>
                <input
                  v-if="listRenamingId === project.id"
                  :ref="setListRenameInputEl"
                  v-model="listRenameDraft"
                  :maxlength="DISPLAY_NAME_LIMITS.project"
                  class="fluent-control list-inline-rename inline-name-input inline-name-input--fill"
                  @click.stop
                  @keydown.enter.prevent="commitListRename(project.id)"
                  @keydown.escape.prevent="cancelListRename"
                  @blur="onListRenameBlur"
                />
                <strong
                  v-else
                  class="group-title"
                  role="button"
                  tabindex="0"
                  @click.stop="onProjectActivate(project.id)"
                  @dblclick.stop="startListRename(project, $event)"
                  @keydown.enter.prevent="onProjectActivate(project.id)"
                  @keydown.space.prevent="onProjectActivate(project.id)"
                >{{ project.name }}</strong>
              </span>
              <div
                class="list-more-menu"
                :data-list-more-id="project.id"
                @click.stop
              >
                <button
                  type="button"
                  class="fluent-control more-trigger list-more-trigger"
                  :aria-expanded="listMoreOpenId === project.id"
                  aria-haspopup="menu"
                  :title="t('common.more')"
                  @click="toggleListMore(project.id, $event)"
                >
                  ···
                </button>
              </div>
            </div>
            <span class="fluent-page-meta">{{
              project.workGroupId
                ? t("projects.listSummaryBound", { members: project.workspaceLinks.length })
                : t("projects.listSummary", { members: project.workspaceLinks.length })
            }}</span>
          </div>
        </div>

        <form class="create" data-tour-id="tour-projects-create" @submit.prevent="createProject">
          <input
            v-model="newName"
            class="fluent-control"
            :maxlength="DISPLAY_NAME_LIMITS.project"
            :placeholder="t('projects.newNamePlaceholder')"
          />
          <button
            class="fluent-control fluent-control--accent"
            type="submit"
            :disabled="creatingProject"
          >
            {{ t("common.create") }}
          </button>
        </form>
        <form class="create" @submit.prevent="createProjectFromWorkGroup">
          <select
            v-model="createFromWorkGroupId"
            class="fluent-control"
            :aria-label="t('projects.createFromWorkGroup')"
            :title="t('projects.createFromWorkGroupHint')"
          >
            <option value="">{{ t("projects.createFromWorkGroupNone") }}</option>
            <option
              v-for="group in bindableWorkGroups"
              :key="group.id"
              :value="group.id"
            >
              {{ group.name }}
            </option>
          </select>
          <button
            class="fluent-control"
            type="submit"
            :disabled="!createFromWorkGroupId || creatingFromWorkGroup"
          >
            {{ t("projects.createFromWorkGroup") }}
          </button>
        </form>
      </div>

      <div v-if="selected" class="fluent-surface detail">
        <div ref="projectTitleRowEl" class="detail-title-row">
          <input
            v-if="renamingProject"
            ref="projectRenameInputEl"
            v-model="projectRenameDraft"
            :maxlength="DISPLAY_NAME_LIMITS.project"
            class="fluent-control inline-rename inline-name-input inline-name-input--title"
            @keydown.enter.prevent="commitProjectInlineRename"
            @keydown.escape.prevent="cancelProjectInlineRename"
            @blur="onProjectRenameBlur"
          />
          <h2
            v-else
            class="inline-title"
            data-tour-id="tour-projects-rename"
            @dblclick="startProjectInlineRename"
          >
            {{ selected.name }}
          </h2>
          <div class="detail-header-actions">
            <button
              type="button"
              class="fluent-control action-icon"
              :aria-label="t('projects.openAllLinks')"
              :title="t('projects.openAllLinks')"
              @click="openAllLinks"
            >
              <FluentIcon name="viewAll" size="sm" />
            </button>
            <button
              type="button"
              class="fluent-control action-icon"
              :aria-label="t('projects.openWorkspaceFolder')"
              :title="t('projects.openWorkspaceFolder')"
              @click="openWorkspaceFolder"
            >
              <FluentIcon name="folderOpen" size="sm" />
            </button>
            <button
              v-if="selected.path"
              type="button"
              class="fluent-control action-icon"
              :aria-label="t('contextMenu.copyPath')"
              :title="t('contextMenu.copyPath')"
              @click="copyLinkPath(selected.path)"
            >
              <FluentIcon name="copyPath" size="sm" />
            </button>
            <div v-if="selected.path" class="more-menu">
              <button
                ref="elsewhereTriggerEl"
                type="button"
                class="fluent-control more-trigger action-icon action-icon--menu"
                :aria-expanded="elsewhereOpen"
                aria-haspopup="menu"
                :aria-label="t('projects.openElsewhere')"
                :title="t('projects.openElsewhere')"
                @click="toggleProjectElsewhere"
              >
                <FluentIcon name="shortcut" size="sm" />
                <FluentIcon name="chevronDown" size="sm" />
              </button>
            </div>
            <button
              type="button"
              class="fluent-control panel-toggle"
              :class="{ 'panel-toggle--collapsed': !sidePanelOpen }"
              :aria-expanded="sidePanelOpen"
              :aria-label="t('projects.toggleSidePanel')"
              :title="t('projects.toggleSidePanel')"
              @click="sidePanelOpen = !sidePanelOpen"
            >
              <svg viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                <rect
                  x="1.5"
                  y="3"
                  width="15"
                  height="12"
                  rx="2.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.3"
                />
                <path
                  d="M11.5 3.5 V14.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.3"
                />
                <rect
                  x="12.4"
                  y="4.4"
                  width="3.2"
                  height="9.2"
                  rx="0.9"
                  fill="currentColor"
                  :opacity="sidePanelOpen ? 0.3 : 0"
                />
              </svg>
            </button>
            <div class="more-menu">
              <button
                ref="projectMoreTriggerEl"
                type="button"
                class="fluent-control more-trigger"
                :aria-expanded="projectMoreOpen"
                aria-haspopup="menu"
                :title="t('common.more')"
                @click="toggleProjectDetailMore"
              >
                ···
              </button>
            </div>
          </div>
        </div>
        <p class="fluent-page-meta">{{ selected.description || t("projects.noDescription") }}</p>
        <div class="detail-split" :class="{ 'detail-split--collapsed': !sidePanelOpen }">
          <div class="detail-main">
            <h3>{{ t("projects.sessionBinding") }}</h3>
            <p class="fluent-page-meta">
              {{
                boundWorkGroupName
                  ? t("projects.boundTo", { name: boundWorkGroupName })
                  : t("projects.unbound")
              }}
            </p>
            <div class="row">
              <select
                v-model="bindWorkGroupId"
                :aria-label="t('projects.sessionBinding')"
                class="fluent-control"
                @change="bindSelectedWorkGroup"
              >
                <option value="">{{ t("projects.bindNone") }}</option>
                <option
                  v-for="group in bindableWorkGroups"
                  :key="group.id"
                  :value="group.id"
                >
                  {{ group.name }}
                </option>
              </select>
              <button
                class="fluent-control"
                type="button"
                :disabled="!selected.workGroupId || syncingMembers"
                @click="syncMembersFromWorkGroup"
              >
                {{ t("projects.syncMembersFromWorkGroup") }}
              </button>
            </div>

            <h3>{{ t("projects.workspaceLinks") }}</h3>
            <div v-if="selected.workspaceLinks.length" class="path-card-grid">
              <div
                v-for="link in selected.workspaceLinks"
                :key="link.id"
                class="fluent-surface path-card path-card--with-action"
                @contextmenu="openPathMenu($event, link.path)"
              >
                <div class="path-card-main" :title="link.path">
                  <span class="fluent-icon-wash">
                    <FluentIcon name="folder" size="md" />
                  </span>
                  <span class="path-card-body">
                    <span class="path-card-name">{{ link.label || link.path }}</span>
                    <span class="fluent-page-meta path-card-path">{{ link.path }}</span>
                  </span>
                </div>
                <div class="path-card-actions">
                  <button
                    type="button"
                    class="fluent-control path-card-open"
                    :title="t('projects.openDirectory')"
                    :aria-label="t('projects.openDirectory')"
                    @click.stop="openLink(link.path)"
                  >
                    <FluentIcon name="folderOpen" size="sm" />
                  </button>
                  <button
                    type="button"
                    class="fluent-control path-card-copy"
                    :title="t('contextMenu.copyPath')"
                    :aria-label="t('contextMenu.copyPath')"
                    @click.stop="copyLinkPath(link.path)"
                  >
                    <FluentIcon name="copyPath" size="sm" />
                  </button>
                  <button
                    type="button"
                    class="fluent-control path-card-remove"
                    :title="t('common.remove')"
                    :aria-label="t('common.remove')"
                    @click.stop="removeLink(link.id)"
                  >
                    <FluentIcon name="close" size="sm" />
                  </button>
                </div>
              </div>
            </div>
            <p v-else class="fluent-page-meta">{{ t("projects.noFolderLinks") }}</p>
            <form class="row" @submit.prevent="addLink">
              <input
                v-model="linkPath"
                class="fluent-control"
                :placeholder="t('projects.addLinkPlaceholder')"
              />
              <button
                class="fluent-control fluent-control--accent"
                type="submit"
                :disabled="addingLink"
              >
                {{ t("projects.addLink") }}
              </button>
            </form>

            <ProjectAiPanel
              v-if="aiAddonEnabled && selected.path"
              :workspace-path="selected.path"
            />
          </div>

          <div v-if="sidePanelOpen" class="side-panel">
            <h3>{{ t("projects.sidePanelTitle") }}</h3>
            <div class="side-panel-section">
              <h4>{{ t("projects.context") }}</h4>
              <textarea
                v-model="contextDraft"
                class="fluent-control context"
                rows="4"
                :placeholder="t('projects.contextPlaceholder')"
              />
              <button
                class="fluent-control"
                type="button"
                :disabled="savingContext"
                @click="saveContext"
              >
                {{ t("projects.saveContext") }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="fluent-surface detail detail--empty">
        <p class="fluent-page-meta">{{ t("projects.emptyStart") }}</p>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="listDragPreview && listDragMoved"
        class="list-drag-ghost fluent-surface"
        :style="{
          width: `${listDragPreview.width}px`,
          height: `${listDragPreview.height}px`,
          transform: `translate3d(${listDragPreview.x - listDragPreview.offsetX}px, ${listDragPreview.y - listDragPreview.offsetY - 6}px, 0) scale(1.03)`,
        }"
        aria-hidden="true"
      >
        <div class="group-top">
          <span class="group-head">
            <span class="fluent-icon-wash">
              <FluentIcon name="board" size="md" />
            </span>
            <strong>{{ listDragPreview.label }}</strong>
          </span>
        </div>
        <span v-if="listDragPreview.meta" class="fluent-page-meta">{{
          listDragPreview.meta
        }}</span>
      </div>
    </Teleport>
    <!-- Portaled out of .fluent-surface { overflow: hidden } cards / scrollers. -->
    <Teleport to="body">
      <div
        v-if="listMoreProject"
        ref="listMoreMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="listMoreMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyProject(listMoreProject)"
        >
          {{ t("projects.copy") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveProject(listMoreProject.id, -1)"
          @click="moveProjectByStep(listMoreProject.id, -1)"
        >
          {{ t("common.moveUp") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveProject(listMoreProject.id, 1)"
          @click="moveProjectByStep(listMoreProject.id, 1)"
        >
          {{ t("common.moveDown") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="startListRename(listMoreProject, $event)"
        >
          {{ t("common.renameDblclick") }}
        </button>
        <button
          type="button"
          class="more-item more-item--danger"
          role="menuitem"
          @click="deleteProject(listMoreProject)"
        >
          {{ t("common.delete") }}
        </button>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="projectMoreOpen && selected"
        ref="projectMoreMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="projectMoreMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyProject(selected)"
        >
          {{ t("projects.copy") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveProject(selected.id, -1)"
          @click="moveProjectByStep(selected.id, -1)"
        >
          {{ t("common.moveUp") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          :disabled="!canMoveProject(selected.id, 1)"
          @click="moveProjectByStep(selected.id, 1)"
        >
          {{ t("common.moveDown") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="startProjectInlineRename"
        >
          {{ t("common.renameDblclick") }}
        </button>
        <button
          type="button"
          class="more-item more-item--danger"
          role="menuitem"
          @click="
            projectMoreOpen = false;
            deleteSelected();
          "
        >
          {{ t("common.delete") }}
        </button>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="elsewhereOpen && selected"
        ref="elsewhereMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="elsewhereMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="chooseElsewhere('explorer')"
        >
          {{ t("contextMenu.openWithExplorer") }}
        </button>
        <template v-if="aiAddonEnabled && projectOpenTools.length">
          <button
            v-for="tool in projectOpenTools"
            :key="tool.id"
            type="button"
            class="more-item"
            role="menuitem"
            :title="t('projects.openInToolHint', { name: tool.name })"
            @click="chooseElsewhere(tool.id)"
          >
            {{ tool.name }}
          </button>
        </template>
      </div>
    </Teleport>
    <Teleport to="body">
      <div
        v-if="pathMenuPath"
        ref="pathMenuEl"
        class="more-popover more-popover--portal fluent-surface"
        role="menu"
        :style="pathMenuStyle"
        @click.stop
      >
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="openPathMenuInNavigator(pathMenuPath)"
        >
          {{ t("projects.openDirectory") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="openPathInSystemExplorer(pathMenuPath)"
        >
          {{ t("contextMenu.openWithExplorer") }}
        </button>
        <button
          type="button"
          class="more-item"
          role="menuitem"
          @click="copyLinkPath(pathMenuPath)"
        >
          {{ t("contextMenu.copyPath") }}
        </button>
      </div>
    </Teleport>
    <HintBubble entry-id="projects" />
  </section>
</template>

<style scoped>
.fluent-page {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.layout {
  display: grid;
  grid-template-columns: 16rem 1fr;
  gap: var(--fluent-space-lg);
  flex: 1;
  min-height: 0;
  align-items: stretch;
}

.master-list {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  min-height: 0;
  overflow: hidden;
}

.master-list--reordering,
.master-list--reordering .group {
  cursor: grabbing;
}

.master-list-scroll {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  flex: 1;
  min-height: 0;
  max-height: 100%;
  overflow-x: hidden;
  overflow-y: auto;
}

.group {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-xs);
  min-height: var(--fluent-control-height-comfortable);
  padding: var(--fluent-space-md);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: grab;
  width: 100%;
  box-sizing: border-box;
  touch-action: none;
  user-select: none;
}

.group-top {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-width: 0;
}

.group-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-width: 0;
  flex: 1;
}

.group-head strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list-more-menu {
  position: relative;
  flex-shrink: 0;
  margin-inline-start: auto;
}

.list-more-trigger {
  min-height: 1.75rem;
  padding-block: 0;
}

.list-inline-rename {
  /* Shared .inline-name-input--fill supplies sizing + typography. */
  font-weight: var(--fluent-font-weight-semibold);
}

.group--active {
  border-color: var(--fluent-color-stroke-accent-soft);
  background: var(--fluent-color-fill-selected);
  /* 左侧强调边由全局 .fluent-accent-edge 原语提供（inset 3px accent-soft）。 */
}

.group--dragging {
  opacity: 0.4;
  color: transparent;
  background: color-mix(in srgb, var(--fluent-color-fill-subtle-secondary) 80%, transparent);
  border-style: dashed;
  box-shadow: none;
}

.group--dragging .group-top,
.group--dragging .fluent-page-meta {
  visibility: hidden;
}

/* Reorder shows only the before/after gap line (same affordance as tab
   reorder); the filled "target" block made it read as swapping two rows. */
.group--drop-target {
  background: transparent;
}

.group--drop-before,
.group--drop-after {
  position: relative;
  z-index: 2;
}

.group--drop-before::before,
.group--drop-after::after {
  content: "";
  position: absolute;
  left: 8px;
  right: 8px;
  height: 3px;
  border-radius: 2px;
  background: var(--fluent-color-fill-accent);
  box-shadow: 0 0 0 1px
    color-mix(in srgb, var(--fluent-color-fill-accent) 35%, transparent);
  pointer-events: none;
  z-index: 3;
}

.group--drop-before::before {
  top: -1px;
}

.group--drop-after::after {
  bottom: -1px;
}

.group--landed {
  animation: list-item-land 280ms ease-out;
}

@keyframes list-item-land {
  0% {
    transform: translateY(-3px) scale(1.02);
  }
  100% {
    transform: none;
  }
}

.group:active {
  cursor: grabbing;
}

.list-drag-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fluent-space-xs);
  padding: var(--fluent-space-md);
  box-sizing: border-box;
  box-shadow: var(--fluent-shadow-flyout);
  opacity: 0.96;
  pointer-events: none;
  will-change: transform;
}

.list-drag-ghost .group-top {
  display: flex;
  align-items: flex-start;
  gap: var(--fluent-space-sm);
  width: 100%;
  min-width: 0;
}

.list-drag-ghost .group-head {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  min-width: 0;
  flex: 1;
}

.list-drag-ghost .group-head strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.create,
.row {
  display: flex;
  gap: var(--fluent-space-sm);
  flex-wrap: wrap;
  align-items: center;
}

.create {
  flex-shrink: 0;
}

.create .fluent-control:first-child,
.row .fluent-control:first-child {
  flex: 1;
}

.detail {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  padding: var(--fluent-space-lg);
  min-height: 0;
  overflow: hidden;
}

.detail--empty {
  align-items: center;
  justify-content: center;
  min-height: 12rem;
}

.detail-split {
  display: flex;
  gap: var(--fluent-space-lg);
  flex: 1;
  min-height: 0;
}

.detail-main {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding-inline-end: 2px;
}

.side-panel {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
  flex: 0 0 min(26rem, 42%);
  min-width: 0;
  overflow-y: auto;
  padding-inline-start: var(--fluent-space-lg);
  border-inline-start: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
}

.side-panel-section {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
}

.detail-header-actions {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  flex: 1 1 auto;
  min-width: 0;
}

.detail-header-actions .more-menu {
  margin-inline-start: 0;
}

.panel-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2rem;
  padding-inline: var(--fluent-space-sm);
  /* Push the side-panel toggle + the "···" menu to the far right, so the
     project action icons stay immediately after the name. */
  margin-inline-start: auto;
}

.panel-toggle svg {
  display: block;
  width: 16px;
  height: 16px;
}

/* Icon-only action buttons that sit right after the project name (open all
   members / open workspace folder / copy path) and the "open elsewhere"
   trigger. Hover tooltip carries the operation name. */
.action-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2rem;
  height: 2rem;
  padding-inline: var(--fluent-space-sm);
}

.action-icon--menu {
  gap: 2px;
}

.detail-title-row {
  display: flex;
  align-items: center;
  gap: var(--fluent-space-sm);
  flex-wrap: wrap;
  margin-bottom: var(--fluent-space-xs);
}

.inline-title {
  margin: 0;
  cursor: text;
}

.inline-rename {
  /* Geometry + typography come from the shared .inline-name-input classes. */
  flex: 0 1 auto;
}

.more-menu {
  margin-inline-start: auto;
  flex-shrink: 0;
}

.more-trigger {
  min-width: 2rem;
  padding-inline: var(--fluent-space-sm);
  letter-spacing: 0.08em;
}

.more-popover {
  min-width: 9rem;
  padding: var(--fluent-space-xs);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.more-popover--portal {
  /* position/top/left/z-index set via Teleport fixed inline style */
  box-shadow: var(--fluent-shadow-flyout);
}

.more-item {
  border: 0;
  border-radius: var(--fluent-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  cursor: pointer;
}

.more-item:hover {
  background: var(--fluent-color-fill-selected);
}

.more-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.more-item:disabled:hover {
  background: transparent;
}

.more-item--danger {
  color: var(--fluent-color-status-danger);
}

.projects-error-retry {
  margin-inline-start: var(--fluent-space-sm);
  min-height: 1.75rem;
  padding-block: 0;
  padding-inline: var(--fluent-space-sm);
}

.detail h2,
.detail h3,
.detail h4 {
  margin: 0;
}

.context {
  width: 100%;
  min-height: 6rem;
  resize: vertical;
  font: inherit;
}

@media (max-width: 960px) {
  .layout {
    grid-template-columns: 1fr;
    overflow: auto;
  }

  .master-list {
    max-height: min(40vh, 20rem);
  }

  .detail {
    overflow: auto;
  }

  .detail-split {
    flex-direction: column;
    overflow: visible;
  }

  .detail-main {
    overflow: visible;
  }

  .side-panel {
    flex: none;
    width: 100%;
    overflow: visible;
    padding-inline-start: 0;
    padding-block-start: var(--fluent-space-md);
    border-inline-start: 0;
    border-block-start: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  }
}
</style>
