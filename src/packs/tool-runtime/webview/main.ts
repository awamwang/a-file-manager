// SPDX-License-Identifier: GPL-3.0-or-later
/** 工具运行时扩展页面入口（ADR 0037）：在沙箱 iframe 内挂载宿主同款视图。 */
import ToolRuntimeView from "../ToolRuntimeView.vue";
import { mountPackWebview } from "../../../webview/bootstrap";

void mountPackWebview(ToolRuntimeView, { props: { embedded: true } });
