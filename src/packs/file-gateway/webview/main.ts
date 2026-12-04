// SPDX-License-Identifier: GPL-3.0-or-later
/** 文件网关扩展页面入口（ADR 0037）。 */
import FileGatewayView from "../FileGatewayView.vue";
import { mountPackWebview } from "../../../webview/bootstrap";

void mountPackWebview(FileGatewayView, { props: { embedded: true } });
