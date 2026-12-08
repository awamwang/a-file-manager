<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * AIA-215 / A2 — Agent Target registry UI.
 * Discover / enable / customize; MCP usage prompt is stored only (not injected).
 */
import { computed, onMounted, ref, watch } from "vue";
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

const { t } = useI18n();

const document = ref<AiConfigDocument | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const selectedId = ref<string | null>(null);
const showAdd = ref(false);

const draftName = ref("");
const draftGlobalSkills = ref("");
const draftProjectSkills = ref("");
const draftGlobalMcp = ref("");
const draftProjectMcp = ref("");
const draftGlobalSessions = ref("");
const draftGlobalRules = ref("");
const draftProjectRules = ref("");
const draftPrompt = ref("");

const customName = ref("");
const customId = ref("");
const customGlobalSkills = ref("");
const customProjectSkills = ref("");
const customGlobalMcp = ref("");
const customProjectMcp = ref("");
const customGlobalSessions = ref("");
const customGlobalRules = ref("");
const customProjectRules = ref("");
const customPrompt = ref("");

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

const visibleAgents = computed(() => {
  const all = document.value?.agentTargets ?? [];
  if (expandedAll.value) return all;
  return all.filter((a) => a.discovered || a.enabled || a.kind === "custom");
});

const hiddenAgentCount = computed(
  () => (document.value?.agentTargets.length ?? 0) - visibleAgents.value.length,
);

watch(visibleAgents, (list) => {
  if (list.length && !list.some((a) => a.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? null;
  }
});

function syncDraft(target: AgentTarget | null) {
  if (!target) {
    draftName.value = "";
    draftGlobalSkills.value = "";
    draftProjectSkills.value = "";
    draftGlobalMcp.value = "";
    draftProjectMcp.value = "";
    draftGlobalSessions.value = "";
    draftGlobalRules.value = "";
    draftProjectRules.value = "";
    draftPrompt.value = "";
    return;
  }
  draftName.value = target.displayName;
  draftGlobalSkills.value = target.globalSkillsDir;
  draftProjectSkills.value = target.projectSkillsDir;
  draftGlobalMcp.value = target.globalMcpPath;
  draftProjectMcp.value = target.projectMcpPath;
  draftGlobalSessions.value = target.globalSessionsDir;
  draftGlobalRules.value = target.globalRulesPath;
  draftProjectRules.value = target.projectRulesDir;
  draftPrompt.value = target.mcpUsagePrompt;
}

watch(selected, (value) => syncDraft(value));

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    document.value = await aiAgentTargetsList();
    if (
      selectedId.value &&
      !document.value.agentTargets.some((a) => a.id === selectedId.value)
    ) {
      selectedId.value = null;
    }
    if (!selectedId.value && document.value.agentTargets.length) {
      selectedId.value = document.value.agentTargets[0]?.id ?? null;
    }
  } catch (err) {
    error.value = mapError(err);
  } finally {
    loading.value = false;
  }
}

async function discover() {
  error.value = null;
  try {
    document.value = await aiAgentTargetsDiscover();
    toastSuccess(t("ai.agents.noticeDiscovered"));
  } catch (err) {
    error.value = mapError(err);
  }
}

async function toggleEnabled(target: AgentTarget) {
  error.value = null;
  try {
    document.value = await aiAgentTargetsSetEnabled(target.id, !target.enabled);
  } catch (err) {
    error.value = mapError(err);
  }
}

async function toggleDefaultInProjects(target: AgentTarget) {
  error.value = null;
  try {
    document.value = await aiAgentTargetsSetDefaultInProjects(
      target.id,
      !target.defaultInProjects,
    );
  } catch (err) {
    error.value = mapError(err);
  }
}

async function saveSelected() {
  if (!selected.value) return;
  error.value = null;
  try {
    document.value = await aiAgentTargetsUpdate(selected.value.id, {
      displayName: draftName.value,
      globalSkillsDir: draftGlobalSkills.value,
      projectSkillsDir: draftProjectSkills.value,
      globalMcpPath: draftGlobalMcp.value,
      projectMcpPath: draftProjectMcp.value,
      globalSessionsDir: draftGlobalSessions.value,
      globalRulesPath: draftGlobalRules.value,
      projectRulesDir: draftProjectRules.value,
      mcpUsagePrompt: draftPrompt.value,
    });
    toastSuccess(t("ai.agents.noticeSaved"));
  } catch (err) {
    error.value = mapError(err);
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

async function addCustom() {
  error.value = null;
  try {
    document.value = await aiAgentTargetsUpsertCustom({
      id: customId.value.trim() || null,
      displayName: customName.value,
      globalSkillsDir: customGlobalSkills.value,
      projectSkillsDir: customProjectSkills.value,
      globalMcpPath: customGlobalMcp.value,
      projectMcpPath: customProjectMcp.value,
      globalSessionsDir: customGlobalSessions.value,
      globalRulesPath: customGlobalRules.value,
      projectRulesDir: customProjectRules.value,
      mcpUsagePrompt: customPrompt.value,
    });
    const created =
      document.value.agentTargets.find(
        (a) => a.displayName === customName.value.trim() && a.kind === "custom",
      ) ?? document.value.agentTargets.find((a) => a.kind === "custom");
    selectedId.value = created?.id ?? selectedId.value;
    showAdd.value = false;
    customName.value = "";
    customId.value = "";
    customGlobalSkills.value = "";
    customProjectSkills.value = "";
    customGlobalMcp.value = "";
    customProjectMcp.value = "";
    customGlobalSessions.value = "";
    customGlobalRules.value = "";
    customProjectRules.value = "";
    customPrompt.value = "";
    toastSuccess(t("ai.agents.noticeCustomAdded"));
  } catch (err) {
    error.value = mapError(err);
  }
}

async function removeSelected() {
  if (!selected.value || selected.value.kind !== "custom") return;
  const result = await openConfirmDialog({
    title: t("ai.agents.removeConfirmTitle"),
    message: t("ai.agents.removeConfirmMessage", { name: selected.value.displayName }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!result.confirmed) return;
  error.value = null;
  try {
    const id = selected.value.id;
    document.value = await aiAgentTargetsRemove(id);
    selectedId.value = document.value.agentTargets[0]?.id ?? null;
    toastSuccess(t("ai.agents.noticeRemoved"));
  } catch (err) {
    error.value = mapError(err);
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="agents-panel" data-ai-agents-panel>
    <div class="agents-toolbar">
      <p class="agents-summary">
        {{
          t("ai.agents.summary", {
            total: document?.agentTargets.length ?? 0,
            discovered: discoveredCount,
            enabled: enabledCount,
          })
        }}
      </p>
      <div class="agents-toolbar-actions">
        <button type="button" class="fluent-control" :disabled="loading" @click="discover">
          {{ t("ai.agents.discover") }}
        </button>
        <button type="button" class="fluent-control" @click="showAdd = !showAdd">
          {{ t("ai.agents.addCustom") }}
        </button>
      </div>
    </div>

    <p v-if="loading" class="fluent-hint">{{ t("common.loading") }}</p>
    <p v-else-if="error" class="fluent-banner fluent-banner--error">{{ error }}</p>

    <div v-if="showAdd" class="fluent-surface agents-add">
      <h3 class="agents-subhead">{{ t("ai.agents.addCustom") }}</h3>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldName") }}</span>
        <input v-model="customName" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldId") }}</span>
        <input
          v-model="customId"
          class="fluent-control"
          type="text"
          :placeholder="t('ai.agents.fieldIdHint')"
        />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldGlobalSkills") }}</span>
        <input v-model="customGlobalSkills" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldProjectSkills") }}</span>
        <input v-model="customProjectSkills" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldGlobalMcp") }}</span>
        <input v-model="customGlobalMcp" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldProjectMcp") }}</span>
        <input v-model="customProjectMcp" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldGlobalSessions") }}</span>
        <input v-model="customGlobalSessions" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldGlobalRules") }}</span>
        <input v-model="customGlobalRules" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldProjectRules") }}</span>
        <input v-model="customProjectRules" class="fluent-control" type="text" />
      </label>
      <label class="agents-field">
        <span>{{ t("ai.agents.fieldMcpPrompt") }}</span>
        <textarea
          v-model="customPrompt"
          class="fluent-control agents-textarea"
          rows="2"
          :placeholder="t('ai.agents.fieldMcpPromptHint')"
        />
      </label>
      <div class="agents-row-actions">
        <button type="button" class="fluent-control fluent-control--accent" @click="addCustom">
          {{ t("common.create") }}
        </button>
        <button type="button" class="fluent-control" @click="showAdd = false">
          {{ t("common.cancel") }}
        </button>
      </div>
    </div>

    <div v-if="document" class="agents-layout">
      <div class="agents-list-col">
        <ul class="agents-grid" role="listbox" :aria-label="t('ai.sections.agents.title')">
          <li
            v-for="agent in visibleAgents"
            :key="agent.id"
            class="agents-list-item"
            :class="{ 'agents-list-item--active': agent.id === selectedId }"
            role="option"
            :aria-selected="agent.id === selectedId"
            @click="selectedId = agent.id"
          >
            <div class="agents-item-top">
              <strong class="agents-item-name">{{ agent.displayName }}</strong>
              <span
                class="fluent-chip fluent-chip--status agents-install-chip"
                :class="agent.discovered ? 'fluent-chip--ok' : 'fluent-chip--stub'"
              >
                {{ agent.discovered ? t("ai.agents.installed") : t("ai.agents.notInstalled") }}
              </span>
            </div>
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
                  :aria-label="t('ai.agents.enable')"
                  @click.stop="toggleEnabled(agent)"
                >
                  <span class="fluent-switch-thumb" aria-hidden="true"></span>
                </button>
                <span class="agents-switch-label">{{ t("ai.agents.enable") }}</span>
              </span>
              <button
                type="button"
                class="fluent-control agents-default-btn"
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
          {{ t("ai.agents.noInstalledHint") }}
        </p>
        <button
          v-if="hiddenAgentCount > 0 || expandedAll"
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

      <div v-if="selected" class="fluent-surface agents-detail">
        <div class="agents-detail-head">
          <h3 class="agents-subhead">{{ selected.displayName }}</h3>
          <span
            class="fluent-chip fluent-chip--status"
            :class="selected.discovered ? 'fluent-chip--ok' : 'fluent-chip--stub'"
          >
            {{ selected.discovered ? t("ai.agents.installed") : t("ai.agents.notInstalled") }}
          </span>
        </div>
        <p class="agents-hint">{{ t("ai.agents.installHint") }}</p>
        <p class="agents-hint">{{ t("ai.agents.defaultInProjectsHint") }}</p>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldName") }}</span>
          <input v-model="draftName" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalSkills") }}</span>
          <input v-model="draftGlobalSkills" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectSkills") }}</span>
          <input v-model="draftProjectSkills" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalMcp") }}</span>
          <input v-model="draftGlobalMcp" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectMcp") }}</span>
          <input v-model="draftProjectMcp" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalSessions") }}</span>
          <input v-model="draftGlobalSessions" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldGlobalRules") }}</span>
          <input v-model="draftGlobalRules" class="fluent-control" type="text" />
        </label>
        <label class="agents-field">
          <span>{{ t("ai.agents.fieldProjectRules") }}</span>
          <input v-model="draftProjectRules" class="fluent-control" type="text" />
        </label>
        <div
          v-if="
            selected.globalSkillsDir ||
            selected.globalSessionsDir ||
            selected.globalRulesPath ||
            selected.globalMcpPath
          "
          class="agents-open-row"
        >
          <button
            v-if="selected.globalSkillsDir"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalSkillsDir')"
          >
            {{ t("ai.agents.openGlobalSkills") }}
          </button>
          <button
            v-if="selected.globalSessionsDir"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalSessionsDir')"
          >
            {{ t("ai.agents.openGlobalSessions") }}
          </button>
          <button
            v-if="selected.globalRulesPath"
            type="button"
            class="fluent-control agents-open-btn"
            @click="openSlot('globalRulesPath')"
          >
            {{ t("ai.agents.openGlobalRules") }}
          </button>
          <button
            v-if="selected.globalMcpPath"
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
            v-model="draftPrompt"
            class="fluent-control agents-textarea"
            rows="3"
            :placeholder="t('ai.agents.fieldMcpPromptHint')"
          />
          <span class="agents-hint">{{ t("ai.agents.mcpPromptNote") }}</span>
        </label>
        <div class="agents-row-actions">
          <button
            type="button"
            class="fluent-control fluent-control--accent"
            @click="saveSelected"
          >
            {{ t("ai.agents.save") }}
          </button>
          <button
            v-if="selected.kind === 'custom'"
            type="button"
            class="fluent-control"
            @click="removeSelected"
          >
            {{ t("common.delete") }}
          </button>
        </div>
      </div>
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

.agents-toolbar-actions {
  display: flex;
  gap: var(--fluent-space-sm);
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
  grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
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
  max-width: 48rem;
}

.agents-detail,
.agents-add {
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

.agents-row-actions {
  display: flex;
  gap: var(--fluent-space-sm);
  margin-top: var(--fluent-space-xs);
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
