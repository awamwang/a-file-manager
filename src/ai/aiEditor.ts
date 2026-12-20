// SPDX-License-Identifier: GPL-3.0-or-later
import { computed, ref, shallowRef, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import { openConfirmDialog } from "../state/confirmDialog.ts";

export function createAiDraft<T extends Record<string, string>>(initial: T) {
  const baseline = shallowRef({ ...initial });
  const draft = ref({ ...initial }) as Ref<T>;
  const busy = ref(false);
  const dirty = computed(() =>
    Object.keys(baseline.value).some((key) => draft.value[key] !== baseline.value[key]),
  );

  function reset() {
    draft.value = { ...baseline.value };
  }

  function load(fields: T) {
    baseline.value = { ...fields };
    reset();
  }

  async function canLeave(confirm: () => Promise<boolean>) {
    return !busy.value && (!dirty.value || await confirm());
  }

  return { draft, dirty, busy, load, reset, canLeave };
}

export function useAiEditor<T extends Record<string, string>>(initial: T) {
  const { t } = useI18n();
  const editor = createAiDraft(initial);
  const canLeave = () => editor.canLeave(async () => {
    const result = await openConfirmDialog({
      title: t("ai.editor.unsaved"),
      message: t("ai.editor.discardMessage"),
      confirmLabel: t("ai.editor.discard"),
      cancelLabel: t("ai.editor.keepEditing"),
      danger: true,
    });
    return result.confirmed;
  });
  return { ...editor, canLeave };
}

/** 与 Rust 的 Provider、MCP 和自定义 Agent 的自动 ID 规则一致。 */
export function aiEntryId(id: string, name: string, agent = false) {
  if (id.trim()) return id.trim().toLowerCase();
  const slug = name.trim().replace(/[^a-zA-Z0-9]/gu, "-").toLowerCase();
  return agent ? `custom-${slug.split("-").filter(Boolean).join("-")}` : slug;
}

export function matchAiEntry(query: string, row: { id: string; displayName: string }) {
  const q = query.trim().toLowerCase();
  return row.id.toLowerCase().includes(q) || row.displayName.toLowerCase().includes(q);
}
