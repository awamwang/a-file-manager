// SPDX-License-Identifier: GPL-3.0-or-later
/** Ditto 扩展页面入口（ADR 0037）：在沙箱 iframe 内挂载自带视图。 */
import DittoView from "../DittoView.vue";
import { mountPackWebview } from "../../../webview/bootstrap";

void mountPackWebview(DittoView, { props: { embedded: true } });
