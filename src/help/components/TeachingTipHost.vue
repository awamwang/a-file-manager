<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Single host for one-time operation teaching tips; mounted once in AppShell.
 * Non-interactive by design: pointer-events none, no focus steal, any press
 * dismisses it. Positioning never covers the pointer or the just-used target.
 */
import { onMounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  activeTeachingTip,
  getLastTeachingTipPointer,
  getTipMessageKey,
  installTeachingTips,
  noteTeachingTipRouteChange,
  registerTeachingTipPresenter,
} from "../tips/index.ts";
import { positionTip, type TipPlacementPreference, type TipRect } from "../tips/engine.ts";

const { t } = useI18n();
const route = useRoute();

const ANCHORS: Record<string, string> = {
  tabstrip: '[data-tip-anchor="tabstrip"]',
  workgroups: '[data-tip-anchor="wg-live-tabs"]',
  list: '[data-tip-anchor="master-list"]',
  navigator: '[data-tip-anchor="navigator-list"]',
};

function visibleRect(selector: string): { el: HTMLElement; rect: TipRect } | null {
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  for (const el of nodes) {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) continue;
    if (box.bottom < 0 || box.top > window.innerHeight) continue;
    if (box.right < 0 || box.left > window.innerWidth) continue;
    return {
      el,
      rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
    };
  }
  return null;
}

function presenter(id: Parameters<typeof getTipMessageKey>[0]): { left: number; top: number } | null {
  const region = id === "tabstrip.wheel" ? "tabstrip" : id.split(".")[0] === "tab"
    ? "tabstrip"
    : id.startsWith("wg.")
      ? "workgroups"
      : id.startsWith("list.")
        ? "list"
        : "navigator";
  const anchor = visibleRect(ANCHORS[region] ?? "");
  if (!anchor) return null;

  let prefer: TipPlacementPreference = "inside-auto";
  if (id === "tabstrip.wheel") {
    const strip = anchor.el;
    const canRight = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
    const canLeft = strip.scrollLeft > 1;
    prefer = canRight || !canLeft ? "below-end" : "below-start";
  }

  const message = t(getTipMessageKey(id));
  const width = Math.min(340, Math.max(120, message.length * 14 + 32));
  const height = 40;
  return positionTip(
    anchor.rect,
    { width, height },
    { width: window.innerWidth, height: window.innerHeight },
    getLastTeachingTipPointer(),
    prefer,
  );
}

onMounted(() => {
  installTeachingTips();
  registerTeachingTipPresenter(presenter);
});

watch(
  () => route.fullPath,
  () => {
    noteTeachingTipRouteChange();
  },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="activeTeachingTip"
      class="teaching-tip fluent-surface"
      role="status"
      aria-live="polite"
      :style="{
        left: `${activeTeachingTip.left}px`,
        top: `${activeTeachingTip.top}px`,
      }"
    >
      {{ t(getTipMessageKey(activeTeachingTip.id)) }}
    </div>
  </Teleport>
</template>

<style scoped>
.teaching-tip {
  position: fixed;
  z-index: 1350;
  max-width: min(21rem, calc(100vw - 16px));
  padding: var(--fluent-space-sm) var(--fluent-space-md);
  border: var(--fluent-stroke-width) solid var(--fluent-color-stroke-divider);
  border-radius: var(--fluent-radius-md);
  background: var(--fluent-color-fill-control);
  box-shadow: var(--fluent-shadow-flyout);
  color: var(--fluent-color-text-primary);
  font-size: var(--fluent-font-size-body);
  line-height: 1.4;
  pointer-events: none;
  animation: teaching-tip-in 0.1s ease-out;
}

@keyframes teaching-tip-in {
  from {
    opacity: 0;
    transform: translateY(2px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .teaching-tip {
    animation: none;
  }
}
</style>
