// SPDX-License-Identifier: GPL-3.0-or-later
/** Quick Tools → 穿透: toggle drill-through on the active pane (ADR 0046). */

import { activePane, activePath, dualPaneEnabled } from "../dualPane/index.ts";
import {
  clearDrill,
  drillDepth,
  drillPaneState,
  enableDrill,
  resolveDrillPane,
} from "../navigatorDrill.ts";
import { showToast } from "../toast.ts";
import { i18n } from "../../i18n/index.ts";
import { isLocalOsPath } from "./flatten.ts";

export async function toggleDrillThroughActivePane(): Promise<void> {
  const pane = resolveDrillPane(activePane.value, dualPaneEnabled.value);
  const state = drillPaneState(pane);
  if (state.enabled.value && state.depth.value > 0) {
    clearDrill(pane);
    return;
  }
  const root = activePath.value.trim();
  if (!root || !isLocalOsPath(root)) {
    showToast(i18n.global.t("quickTools.drill.localOnly"), "info");
    return;
  }
  await enableDrill(pane, root, drillDepth.value);
}
