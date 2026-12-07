// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 构建期替换 `vue-router` 的 shim（仅扩展页面构建使用）。
 *
 * 页面是独立应用，没有宿主的路由表；`useRoute().query` 保留为可写对象（宿主可通过
 * `afm:navigate` 换页），`useRouter().push()` 转成宿主路由跳转，避免扩展页面自己
 * 维护一套假路由。
 */
import { reactive } from "vue";
import { afm } from "../sdk";

type Query = Record<string, string | string[]>;

const route = reactive({
  path: "/",
  query: {} as Query,
  params: {} as Record<string, string>,
  hash: "",
  fullPath: "/",
});

const router = {
  push(target: string | { path?: string; query?: Query }): Promise<void> {
    const path = typeof target === "string" ? target : (target.path ?? "/");
    afm.navigate(path);
    return Promise.resolve();
  },
  replace(target: string | { path?: string; query?: Query }): Promise<void> {
    if (typeof target !== "string" && target.query) {
      // 深链参数在页面内没有意义：宿主已经决定打开哪个页面。
      route.query = { ...target.query };
    }
    return Promise.resolve();
  },
  back(): void {
    /* 页面不接管宿主历史栈 */
  },
  forward(): void {
    /* 同上 */
  },
};

export function useRoute(): typeof route {
  return route;
}

export function useRouter(): typeof router {
  return router;
}

/** 宿主在 `afm:init` 下发的路由 query 注入到页面假路由，供深链预选读取。 */
export function setRouteQuery(query: Query): void {
  route.query = { ...query };
}
