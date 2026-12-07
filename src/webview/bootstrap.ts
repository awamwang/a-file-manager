// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0037 — 扩展页面启动器。
 *
 * 每个 pack 的 `webview/main.ts` 只做一件事：`mountPackWebview(RootView)`。
 * 启动顺序有意固定：先等宿主 `afm:init`（拿到语言词典、主题变量、配置声明、
 * 选中项），再建 i18n 并挂载——否则首帧会用空词典渲染出 key。
 */
import { createApp, type Component } from "vue";
import { createI18n } from "vue-i18n";
import { afm, applyTheme } from "./sdk";
// ADR 0037：pack 页面是独立 document，宿主样式表不自动生效。视图沿用宿主的 Fluent
// 设计系统类（.fluent-page / .fluent-surface / .fluent-control / .fluent-banner /
// .fluent-chip / .fluent-switch …），这些只定义在 fluent-tokens.css；base.css 提供
// reset 与 body 基调。必须在共享入口显式 import，才会被抽进各包唯一样式表 style.css，
// 否则打出的包只有组件 scoped 规则、结构类全缺 → 页面有内容却“没样式”。
import "../styles/fluent-tokens.css";
import "../styles/base.css";
import { configExtras } from "../state/extensionConfig";
import { selectedPaths } from "../state/navigatorSelection";
import { setRouteQuery } from "vue-router";

type MountOptions = {
  /** 传给根组件的 props（如 `embedded: true`）。 */
  props?: Record<string, unknown>;
};

/** 等宿主下发 init → 注入主题/词典/上下文 → 挂载根组件。 */
export async function mountPackWebview(
  root: Component,
  options: MountOptions = {},
): Promise<void> {
  const init = await afm.init();
  applyTheme(init.cssVars, init.theme);
  // 复用宿主同款状态模块：configRowsFor() 在页面里也能工作。
  configExtras.value = init.configRows as typeof configExtras.value;
  selectedPaths.value = init.selection;
  // 深链预选：宿主把打开该页时的 route.query 带进来，视图内 useRoute().query 即可读到。
  setRouteQuery(init.query ?? {});
  // 宿主 hydrate 可能晚于首帧（dev 下 Rust 清单/配置就绪时序）：订阅后续 init，
  // 配置声明一到就刷新 shim configExtras，页内 PackConfigForm 随即出现，无需重载 iframe。
  afm.onInit((next) => {
    configExtras.value = next.configRows as typeof configExtras.value;
  });

  const i18n = createI18n({
    legacy: false,
    locale: init.locale,
    fallbackLocale: "en",
    // 词典是宿主下发的 JSON（嵌套对象）；形状由宿主保证，这里只做边界断言
    // （vue-i18n 的 LocaleMessage 类型不接受任意 JSON，故收敛到 never）。
    messages: { [init.locale]: init.messages } as never,
    missingWarn: false,
    fallbackWarn: false,
  });

  const app = createApp(root, options.props ?? {});
  app.use(i18n);
  app.mount("#app");
}
