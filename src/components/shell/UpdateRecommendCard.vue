<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/** 发布流程标记的「推荐升级」：检测到新版时立即在右下角弹出，非模态、可取消。 */
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ABOUT_LINKS } from "../../config/about.ts";
import { installUpdate, updateResult } from "../../state/appUpdate.ts";
import {
  readDismissedVersion,
  resolveRecommendNotes,
  shouldShowRecommend,
  writeDismissedVersion,
} from "../../state/updateRecommend.ts";

const { t } = useI18n();
const dismissedVersion = ref(readDismissedVersion());

const visible = computed(() => shouldShowRecommend(updateResult.value, dismissedVersion.value));
const targetVersion = computed(() => updateResult.value?.version ?? "");
const installSupported = computed(() => updateResult.value?.installSupported ?? true);
const noteText = computed(() =>
  resolveRecommendNotes(
    updateResult.value?.recommendedNotes ?? "",
    targetVersion.value,
    (version) => t("update.recommendDefault", { version }),
  ),
);

/** 「暂不升级」或右上角关闭：记住版本，之后该版本不再弹框。 */
function dismiss(): void {
  const version = targetVersion.value;
  if (!version) return;
  dismissedVersion.value = version;
  writeDismissedVersion(version);
}

async function onUpgrade(): Promise<void> {
  if (!installSupported.value) {
    void openUrl(updateResult.value?.notesUrl || ABOUT_LINKS.releases).catch(() => undefined);
    return;
  }
  await installUpdate({
    confirmTitle: t("update.confirmTitle", { version: targetVersion.value }),
    confirmIntro: t("update.confirmIntro"),
    confirmApp: t("update.confirmApp"),
    sidecarName: (id: string) => t("update.sidecarName", { id }),
    confirmFootNote: t("update.confirmFootNote"),
    confirmOk: t("update.confirmOk"),
    cancelLabel: t("common.cancel"),
  });
}
</script>

<template>
  <aside
    v-if="visible"
    class="update-recommend fluent-surface"
    role="dialog"
    :aria-label="t('update.recommendTitle')"
  >
    <div class="update-recommend-head">
      <span class="update-recommend-title">{{ t("update.recommendTitle") }}</span>
      <button
        type="button"
        class="update-recommend-close"
        :aria-label="t('common.dismiss')"
        @click="dismiss"
      >
        ×
      </button>
    </div>
    <p class="update-recommend-version">
      {{ t("update.recommendVersion", { version: targetVersion }) }}
    </p>
    <p class="update-recommend-note fluent-text-selectable">{{ noteText }}</p>
    <div class="update-recommend-actions">
      <button type="button" class="fluent-control" @click="dismiss">
        {{ t("update.recommendDismiss") }}
      </button>
      <button type="button" class="fluent-control fluent-control--accent" @click="onUpgrade">
        {{ installSupported ? t("update.recommendUpgrade") : t("update.downloadPage") }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
/* 与 ToastHost 同一右下角锚点，并让开状态栏与长任务状态条。 */
.update-recommend {
  position: fixed;
  right: var(--fluent-space-lg);
  bottom: calc(
    var(--fluent-statusbar-height, 2rem) + var(--fluent-space-md) +
      var(--fluent-taskbar-inset, 0px)
  );
  z-index: 95;
  width: min(22rem, calc(100vw - 2rem));
  display: flex;
  flex-direction: column;
  gap: var(--fluent-space-sm);
  padding: var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-accent-soft);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-control);
  color: var(--fluent-color-text-primary);
  box-shadow: var(--fluent-shadow-flyout);
}

.update-recommend-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--fluent-space-sm);
}

.update-recommend-title {
  font-size: var(--fluent-font-size-body);
  font-weight: var(--fluent-font-weight-semibold);
}

.update-recommend-close {
  border: 0;
  background: transparent;
  color: var(--fluent-color-text-secondary);
  cursor: pointer;
  font: inherit;
  line-height: 1;
  padding: 0 0.15rem;
}

.update-recommend-version,
.update-recommend-note {
  margin: 0;
  font-size: var(--fluent-font-size-caption);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.update-recommend-version {
  color: var(--fluent-color-text-secondary);
}

.update-recommend-note {
  color: var(--fluent-color-text-primary);
}

.update-recommend-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--fluent-space-sm);
}
</style>
