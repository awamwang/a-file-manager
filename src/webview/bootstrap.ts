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
import { configExtras } from "./shims/extensionConfig";
import { selectedPaths } from "./shims/selection";
import { setRouteQuery } from "./shims/vueRouter";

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
