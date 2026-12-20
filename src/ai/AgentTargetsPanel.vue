<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * AIA-215 / A2 — Agent Target registry UI.
 * Discover / enable / customize; MCP usage prompt is stored only (not injected).
 */
import { computed, nextTick, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { toastSuccess } from "../state/toast";
import { openConfirmDialog } from "../state/confirmDialog";
import {
  aiAgentTargetOpenPath,
  aiAgentTargetsDiscover,
  aiAgentTargetsList,
  aiAgentTargetsRemove,
  aiAgentTargetsSetDefaultInProjects,
  aiAgentTargetsSetEnabled,
  aiAgentTargetsUpdate,
  aiAgentTargetsUpsertCustom,
} from "./client";
import type { AgentGlobalPathSlot, AgentTarget, AiConfigDocument } from "./types";
import { aiEntryId, matchAiEntry, useAiEditor } from "./aiEditor";

const { t } = useI18n();

const document = ref<AiConfigDocument | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const selectedId = ref<string | null>(null);
const showAdd = ref(false);

const filterText = ref("");
const nameInput = ref<HTMLInputElement | null>(null);
const { draft, dirty, busy, load, reset, canLeave } = useAiEditor({
  displayName: "", id: "", globalSkillsDir: "", projectSkillsDir: "",
  globalMcpPath: "", projectMcpPath: "", globalSessionsDir: "",
  globalRulesPath: "", projectRulesDir: "", mcpUsagePrompt: "",
});
defineExpose({ canLeave });

const AGENT_ERROR_KEYS: Record<string, string> = {
  AI_AGENT_ID_EMPTY: "ai.agents.errorIdEmpty",
  AI_AGENT_ID_INVALID: "ai.agents.errorIdInvalid",
  AI_AGENT_NAME_EMPTY: "ai.agents.errorNameEmpty",
  AI_AGENT_UNKNOWN: "ai.agents.errorUnknown",
  AI_AGENT_BUILTIN_REMOVE: "ai.agents.errorBuiltinRemove",
  AI_AGENT_ID_CONFLICT: "ai.agents.errorIdConflict",
  AI_AGENT_SLOT_UNKNOWN: "ai.agents.errorSlotUnknown",
  AI_AGENT_PATH_EMPTY: "ai.agents.errorPathEmpty",
  AI_AGENT_PATH_NOT_FOUND: "ai.agents.errorPathNotFound",
};

function mapError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [code, key] of Object.entries(AGENT_ERROR_KEYS)) {
    if (raw.includes(code)) return t(key);
  }
  return raw;
}

const selected = computed(
  () => document.value?.agentTargets.find((a) => a.id === selectedId.value) ?? null,
);

const discoveredCount = computed(
  () => document.value?.agentTargets.filter((a) => a.discovered).length ?? 0,
);

const enabledCount = computed(
  () => document.value?.agentTargets.filter((a) => a.enabled).length ?? 0,
);

// 仿 skills-manager：默认只展开「常用」Agent（已安装 / 已启用 / 自定义），
// 其余内置预设折叠在「显示全部」之后，点击再加载。
const expandedAll = ref(false);

const commonAgents = computed(() => {
  const all = document.value?.agentTargets ?? [];
  return all.filter((a) => a.discovered || a.enabled || a.kind === "custom");
});

const visibleAgents = computed(() => {
  const all = document.value?.agentTargets ?? [];
  if (filterText.value.trim()) return all.filter((a) => matchAiEntry(filterText.value, a));
  return expandedAll.value ? all : commonAgents.value;
});

const hiddenAgentCount = computed(
  () => (document.value?.agentTargets.length ?? 0) - commonAgents.value.length,
);

function loadAgent(target?: AgentTarget) {
  selectedId.value = target?.id ?? null;
  showAdd.value = false;
  error.value = null;
  load({
    displayName: target?.displayName ?? "",
    id: target?.id ?? "",
    globalSkillsDir: target?.globalSkillsDir ?? "",
    projectSkillsDir: target?.projectSkillsDir ?? "",
    globalMcpPath: target?.globalMcpPath ?? "",
    projectMcpPath: target?.projectMcpPath ?? "",
    globalSessionsDir: target?.globalSessionsDir ?? "",
    globalRulesPath: target?.globalRulesPath ?? "",
    projectRulesDir: target?.projectRulesDir ?? "",
    mcpUsagePrompt: target?.mcpUsagePrompt ?? "",
  });
}

async function selectAgent(agent: AgentTarget) {
  if (showAdd.value || selectedId.value !== agent.id) {
    if (!(await canLeave())) return;
    loadAgent(agent);
    await nextTick();
  }
  nameInput.value?.scrollIntoView({ block: "nearest" });
}

async function startCustom() {
  if (!showAdd.value) {
    if (!(await canLeave())) return;
    const previous = selectedId.value;
    loadAgent();
    selectedId.value = previous;
    showAdd.value = true;
    await nextTick();
  }
  nameInput.value?.focus();
}

function cancelEdit() {
  if (showAdd.value) loadAgent(selected.value ?? visibleAgents.value[0]);
  else reset();
  error.value = null;
}

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    document.value = await aiAgentTargetsList();
    loadAgent(visibleAgents.value[0]);
  } catch (err) {
    error.value = mapError(err);
  } finally {
    loading.value = false;
  }
}

async function updateAgents(action: () => Promise<AiConfigDocument>) {
  if (busy.value) return false;
  busy.value = true;
  error.value = null;
  try {
    document.value = await action();
    return true;
  } catch (err) {
    error.value = mapError(err);
    return false;
  } finally {
    busy.value = false;
  }
}

async function discover() {
  if (await updateAgents(aiAgentTargetsDiscover)) {
    if (!showAdd.value && !dirty.value) loadAgent(selected.value ?? visibleAgents.value[0]);
    toastSuccess(t("ai.agents.noticeDiscovered"));
  }
}

function toggleEnabled(target: AgentTarget) {
  return updateAgents(() => aiAgentTargetsSetEnabled(target.id, !target.enabled));
}

function toggleDefaultInProjects(target: AgentTarget) {
  return updateAgents(() =>
    aiAgentTargetsSetDefaultInProjects(target.id, !target.defaultInProjects),
  );
}

async function saveSelected() {
  if (busy.value || !dirty.value || !draft.value.displayName.trim()) return;
  const { id, ...fields } = draft.value;
  const creating = showAdd.value;
  const targetId = creating ? aiEntryId(id, fields.displayName, true) : id;
  if (creating && document.value?.agentTargets.some((a) => a.id === targetId)) {
    error.value = t("ai.editor.duplicateId", { id: targetId });
    return;
  }
  const saved = await updateAgents(() => creating
    ? aiAgentTargetsUpsertCustom({ ...fields, id: id.trim() || null })
    : aiAgentTargetsUpdate(targetId, fields));
  if (saved) {
    if (creating) filterText.value = "";
    loadAgent(document.value?.agentTargets.find((a) => a.id === targetId));
    toastSuccess(creating ? t("ai.agents.noticeCustomAdded") : t("ai.agents.noticeSaved"));
  }
}

/** ADR 0028：在系统资源管理器 / 默认程序中打开选中 Agent 的全局路径槽。 */
async function openSlot(slot: AgentGlobalPathSlot) {
  if (!selected.value) return;
  error.value = null;
  try {
    const result = await aiAgentTargetOpenPath(selected.value.id, slot);
    if (!result.success) {
      error.value = result.error || mapError(new Error("AI_AGENT_PATH_NOT_FOUND"));
      return;
    }
    toastSuccess(t("ai.agents.noticeOpened"));
  } catch (err) {
    error.value = mapError(err);
  }
}

async function removeSelected() {
  if (!selected.value || selected.value.kind !== "custom") return;
  const id = selected.value.id;
  const result = await openConfirmDialog({
    title: t("ai.agents.removeConfirmTitle"),
    message: t("ai.agents.removeConfirmMessage", { name: selected.value.displayName }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!result.confirmed) return;
  if (await updateAgents(() => aiAgentTargetsRemove(id))) {
    loadAgent(visibleAgents.value[0]);
    toastSuccess(t("ai.agents.noticeRemoved"));
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="agents-panel" data-ai-agents-panel>
    <div class="agents-toolbar">
      <input
        v-model="filterText"
        type="search"
        class="fluent-control agents-filter"
        :placeholder="t('ai.editor.filter')"
        :aria-label="t('ai.editor.filter')"
        @keydown.enter.prevent="visibleAgents.length === 1 && selectAgent(visibleAgents[0]!)"
      />
      <button type="button" class="fluent-control" :disabled="busy || !document" @click="startCustom">
        {{ t("ai.agents.addCustom") }}
      </button>
      <button type="button" class="fluent-control" :disabled="busy || loading" @click="discover">
        {{ t("ai.agents.discover") }}
      </button>
    </div>
      <p v-if="document" class="agents-summary">
        {{
          t("ai.agents.summary", {
            total: document?.agentTargets.length ?? 0,
            discovered: discoveredCount,
            enabled: enabledCount,
          })
        }}
      </p>

    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" role="alert" class="fluent-banner fluent-banner--error">{{ error }}</p>

    <div v-if="document" class="agents-layout">
      <div class="agents-list-col">
        <ul class="agents-grid" :aria-label="t('ai.sections.agents.title')">
          <li
            v-for="agent in visibleAgents"
            :key="agent.id"
            class="agents-list-item"
            :class="{ 'agents-list-item--active': !showAdd && agent.id === selectedId }"
            @click="selectAgent(agent)"
          >
            <button
              type="button"
              class="agents-item-top"
              :aria-current="!showAdd && agent.id === selectedId ? 'true' : undefined"
              :disabled="busy"
              @click.stop="selectAgent(agent)"
            >
              <strong class="agents-item-name">{{ agent.displayName }}</strong>
              <span
                class="fluent-chip fluent-chip--status agents-install-chip"
                :class="agent.discovered ? 'fluent-chip--ok' : 'fluent-chip--stub'"
              >
                {{ agent.discovered ? t("ai.agents.installed") : t("ai.agents.notInstalled") }}
              </span>
            </button>
            <span class="agents-list-meta">
              {{ agent.id }}
              ·
              {{
                agent.kind === "custom"
                  ? t("ai.agents.kindCustom")
                  : t("ai.agents.kindBuiltin")
              }}
            </span>
            <div class="agents-card-foot">
              <span class="agents-switch-row">
                <button
                  type="button"
                  class="fluent-switch"
                  :class="{ 'fluent-switch--on': agent.enabled }"
                  role="switch"
                  :aria-checked="agent.enabled"
                  :aria-label="`${t('ai.agents.enable')} ${agent.displayName}`"
                  :disabled="busy"
                  @click.stop="toggleEnabled(agent)"
                >
                  <span class="fluent-switch-thumb" aria-hidden="true"></span>
                </button>
                <span class="agents-switch-label">{{ t("ai.agents.enable") }}</span>
              </span>
              <button
                type="button"
                class="fluent-control agents-default-btn"
                :aria-pressed="agent.defaultInProjects"
                :disabled="busy"
                :class="{ 'agents-default-btn--on': agent.defaultInProjects }"
                @click.stop="toggleDefaultInProjects(agent)"
              >
                {{
                  agent.defaultInProjects
                    ? t("ai.agents.defaultInProjectsOn")
                    : t("ai.agents.defaultInProjectsOff")
                }}
              </button>
            </div>
          </li>
        </ul>
        <p v-if="!visibleAgents.length" class="fluent-hint">
          {{ filterText.trim() ? t("searchPalette.empty") : t("ai.agents.noInstalledHint") }}
        </p>
        <button
          v-if="!filterText.trim() && (hiddenAgentCount > 0 || expandedAll)"
          :aria-expanded="expandedAll"
          type="button"
          class="fluent-control agents-show-all"
          @click="expandedAll = !expandedAll"
        >
          {{
            expandedAll
              ? t("ai.agents.collapseList")
              : t("ai.agents.showAll", { count: hiddenAgentCount })
          }}
        </button>
      </div>

      <fieldset v-if="selected || showAdd" class="fluent-surface agents-detail" :disabled="busy">
        <div class="agents-detail-head">
          <h3 class="agents-subhead">{{ showAdd ? t("ai.agents.addCustom") : selected?.displayName }}</h3>
          <span
            v-if="selected && !showAdd"
            class="fluent-chip fluent-chip--status"
            :class="selected.discovered ? 'fluent-chip--ok' : 'fluent-chip--stub'"
          >
            {{ selected.discovered ? t("ai.agents.installed") : t("ai.agents.notInstalled") }}
          </span>
        </div>
        <details v-if="!showAdd">
          <summary>{{ t("ai.editor.agentHelp") }}</summary>
          <p class="agents-hint">{{ t("ai.agents.installHint") }}</p>
          <p class="agents-hint">{{ t("ai.agents.defaultInProjectsHint") }}</p>
        </details>
        <div class="agents-fields">
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldName") }}</span>
          <input ref="nameInput" v-model="draft.displayName" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ showAdd ? t("ai.agents.fieldId") : "ID" }}</span>
          <input v-model="draft.id" class="fluent-control" type="text" :readonly="!showAdd" :placeholder="t('ai.agents.fieldIdHint')" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalSkills") }}</span>
          <input v-model="draft.globalSkillsDir" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectSkills") }}</span>
          <input v-model="draft.projectSkillsDir" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalMcp") }}</span>
          <input v-model="draft.globalMcpPath" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectMcp") }}</span>
          <input v-model="draft.projectMcpPath" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalRules") }}</span>
          <input v-model="draft.globalRulesPath" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectRules") }}</span>
          <input v-model="draft.projectRulesDir" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalSessions") }}</span>
          <input v-model="draft.globalSessionsDir" class="fluent-control" type="text" />
        </label>
        </div>
        <div
          v-if="
            selected && !showAdd && (selected.globalSkillsDir ||
            selected.globalSessionsDir ||
            selected.globalRulesPath ||
            selected.globalMcpPath)
          "
          class="agents-open-row"
        >
          <button
            v-if="selected.globalSkillsDir"
            :disabled="draft.globalSkillsDir !== selected.globalSkillsDir"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalSkillsDir')"
          >
            {{ t("ai.agents.openGlobalSkills") }}
          </button>
          <button
            v-if="selected.globalSessionsDir"
            :disabled="draft.globalSessionsDir !== selected.globalSessionsDir"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalSessionsDir')"
          >
            {{ t("ai.agents.openGlobalSessions") }}
          </button>
          <button
            v-if="selected.globalRulesPath"
            :disabled="draft.globalRulesPath !== selected.globalRulesPath"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalRulesPath')"
          >
            {{ t("ai.agents.openGlobalRules") }}
          </button>
          <button
            v-if="selected.globalMcpPath"
            :disabled="draft.globalMcpPath !== selected.globalMcpPath"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalMcpPath')"
          >
            {{ t("ai.agents.openGlobalMcp") }}
          </button>
        </div>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldMcpPrompt") }}</span>
          <textarea
            v-model="draft.mcpUsagePrompt"
            class="fluent-control agents-textarea"
            rows="3"
            :placeholder="t('ai.agents.fieldMcpPromptHint')"
          />
          <span class="agents-hint">{{ t("ai.agents.mcpPromptNote") }}</span>
        </label>
        <div class="ai-editor-actions">
          <button
            type="button"
            class="fluent-control fluent-control--accent"
            :disabled="!dirty || !draft.displayName.trim()"
            @click="saveSelected"
          >
            {{ showAdd ? t("common.create") : t("ai.agents.save") }}
          </button>
          <button v-if="dirty || showAdd" type="button" class="fluent-control" @click="cancelEdit">
            {{ t("common.cancel") }}
          </button>
          <span v-if="dirty" role="status" class="ai-dirty">{{ t("ai.editor.unsaved") }}</span>
          <button
            v-if="!showAdd && selected?.kind === 'custom'"
            type="button"
            class="fluent-control ai-remove"
            @click="removeSelected"
          >
            {{ t("common.delete") }}
          </button>
        </div>
      </fieldset>
    </div>
  </div>
</template>

<style scoped>
.agents-panel {
  margin-top: var(--fluent-space-md);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
}

.agents-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.agents-summary {
  margin: 0;
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
}

.agents-filter {
  flex: 1 1 12rem;
}

.agents-layout {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-md);
}

.agents-list-col {
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-xs);
  min-width: 0;
}

/* 横铺卡片网格：全部展开时所有卡片直接可见可点，不做内部滚动。 */
.agents-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
  gap: var(--fluent-space-sm);
}

.agents-show-all {
  align-self: flex-start;
  font-size: var(--fluent-font-size-caption);
}

.agents-list-item {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--fluent-space-xs);
  min-width: 0;
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-subtle);
  color: var(--fluent-color-text-primary);
  cursor: pointer;
}

.agents-list-item:hover {
  background: var(--fluent-color-fill-control-hover);
}

.agents-list-item--active {
  background: var(--fluent-color-fill-selected);
  font-weight: var(--fluent-font-weight-semibold);
  box-shadow: inset 3px 0 0 var(--fluent-color-stroke-accent-soft);
}

.agents-item-top {
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-xs);
  min-width: 0;
}

.agents-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agents-list-meta {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  -webkit-user-select: text;
  user-select: text;
}

.agents-card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-xs);
  margin-top: auto;
  padding-top: var(--fluent-space-xs);
}

.agents-switch-row {
  display: inline-flex;
  align-items: center;
  gap: var(--fluent-space-xs);
  min-width: 0;
}

.agents-switch-label {
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agents-default-btn {
  min-width: 0;
  padding-inline: var(--fluent-space-sm);
  font-size: var(--fluent-font-size-caption);
}

.agents-default-btn--on {
  border-color: var(--fluent-color-fill-accent);
  color: var(--fluent-color-fill-accent);
}

.agents-detail {
  margin: 0;
  min-width: 0;
  padding: var(--fluent-space-md) var(--fluent-space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
}

.agents-install-chip {
  flex-shrink: 0;
  font-size: var(--fluent-font-size-caption);
}

.agents-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
  flex-wrap: wrap;
}

.agents-subhead {
  margin: 0 0 var(--fluent-space-xs);
  font-size: var(--fluent-font-size-body);
}

.agents-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fluent-font-size-caption);
  color: var(--fluent-color-text-secondary);
}

.agents-textarea {
  resize: vertical;
  min-height: 3.5rem;
  font-family: var(--fluent-font-family-mono);
}

.agents-hint {
  font-size: var(--fluent-font-size-caption);
  opacity: 0.85;
  -webkit-user-select: text;
  user-select: text;
}

.agents-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: var(--fluent-space-sm) var(--fluent-space-md);
}
@container ai-panel (min-width: 37rem) {
  .agents-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.agents-detail summary {
  color: var(--fluent-color-text-secondary);
  font-size: var(--fluent-font-size-caption);
  cursor: pointer;
}

/* ADR 0028：全局路径「打开」按钮行。 */
.agents-open-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--fluent-space-xs);
}

.agents-open-btn {
  font-size: var(--fluent-font-size-caption);
  padding-inline: var(--fluent-space-sm);
}
</style>
