// SPDX-License-Identifier: GPL-3.0-or-later

import { createApp } from "vue";
import App from "./App.vue";
import router from "./router/index.ts";
import { applyAppLocaleFromValues, applyPlatformTerms, i18n } from "./i18n/index.ts";
import { applySessionSettingsFromValues } from "./state/applySessionSettings.ts";
import { revealMainWindowAfterReady } from "./state/revealMainWindow.ts";
import { hydrateFeaturePackContributions } from "./state/featurePack/contributions.ts";
import { hydrateSettings } from "./state/settingsHydrate.ts";
import { startupMark } from "./state/startupTiming.ts";
import { applyUiChromeFromValues } from "./state/uiChrome.ts";
import { hydratePlatform } from "./config/platform.ts";
import { runPerfBaselineIfEnabled } from "./state/perfBaseline.ts";
import { vActionTip } from "./shortcuts/actionTip.ts";
import { hydrateShortcutOverridesFromBackend } from "./shortcuts/config.ts";
import "./styles/fluent-tokens.css";
import "./styles/base.css";
import "./styles/path-cards.css";
import "./styles/inline-name.css";

/**
 * AIA-130: suppress WebView2/Chromium native context menu globally
 * (Back / Reload / Save as / Inspect…). AFM menus still receive the event;
 * they call preventDefault themselves where they open custom UI.
 */
document.addEventListener(
  "contextmenu",
  (event) => {
    // Allow the native Cut/Copy/Paste/Select-All menu inside editable fields
    // (address bar, search, inline rename, filter); AFM custom menus still
    // call preventDefault themselves where they open their own UI.
    const el = event.target as HTMLElement | null;
    if (
      el &&
      (el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
  },
  true,
);

/**
 * AIA-265: hydrate settings and apply locale/chrome *before* first Vue paint.
 * Otherwise createI18n defaults to `en` and the shell flashes English→zh-CN
 * (or whatever `core.language` is) after App.vue's async onMounted.
 * Session refs (showHidden / viewMode / closeBehavior) apply sync here so
 * OpenState bootstrap need not await another settings round-trip.
 */
async function bootstrap(): Promise<void> {
  startupMark("bootstrap:start");
  // Warm the platform capability contract in parallel with settings hydration:
  // shortcut matching and capability-gated settings read it synchronously.
  // Fire-and-forget is safe (UA fallback covers the first few keystrokes);
  // the resolved answer then re-merges macOS copy into every locale catalog.
  void hydratePlatform().then(applyPlatformTerms);
  // 快捷键覆盖落盘 shortcut-overrides.json，与设置并行拉取。
  const overridesReady = hydrateShortcutOverridesFromBackend().catch(() => undefined);
  let values: Record<string, unknown> = {};
  try {
    const doc = await hydrateSettings();
    values = doc.values ?? {};
    startupMark("bootstrap:settings_hydrated");
  } catch {
    // IPC unavailable (vite-only): keep schema defaults via empty values.
  }
  applyUiChromeFromValues(values);
  applyAppLocaleFromValues(values);
  applySessionSettingsFromValues(values);
  // 挂载前等快捷键覆盖就绪，dispatch map / Settings 页首帧即为持久化状态。
  await overridesReady;

  try {
    await hydrateFeaturePackContributions();
  } catch {
    // IPC unavailable (vite-only): keep built-in side nav / routes / commands.
  }

  createApp(App).use(router).use(i18n).directive("action-tip", vActionTip).mount("#app");
  startupMark("bootstrap:mounted");
  // --afm-perf-baseline / AFM_PERF_BASELINE=1：自驱 S1/S5 基线，结果打回启动终端。
  void runPerfBaselineIfEnabled();
  // AIA-272: show after first paint (window starts visible:false; no black/maximize flash).
  void revealMainWindowAfterReady();
}

void bootstrap();
