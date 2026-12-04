// SPDX-License-Identifier: GPL-3.0-or-later
/** 知识库扩展页面入口（ADR 0037）：在沙箱 iframe 内挂载宿主同款视图。 */
import KnowledgeView from "../KnowledgeView.vue";
import { mountPackWebview } from "../../../webview/bootstrap";

void mountPackWebview(KnowledgeView, { props: { embedded: true } });
