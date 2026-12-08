import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

/**
 * ADR 0037 — 扩展页面（pack 自带 UI）的独立构建。
 *
 * 与宿主构建分开：这里把 `src/packs/<id>/webview/main.ts` 打成**单文件 IIFE**
 * （不是 ES module），因为页面跑在 `sandbox="allow-scripts"` 的 opaque origin
 * iframe 里，跨源加载 module script 需要 CORS，IIFE + 普通 `<script>` 更稳，
 * 也让 pack 里的产物只依赖一个 js + 一个 css。
 *
 * 宿主能力通过 shim 换掉：页面里 `@tauri-apps/api/core`、`vue-router`、
 * `state/toast` 等全部经 `afm` 桥回到宿主（见 `src/webview/`）。
 */
const packId = process.env.AFM_PACK_ID;

if (!packId) {
  throw new Error("AFM_PACK_ID is required (e.g. AFM_PACK_ID=tool-runtime vite build)");
}

const fromRoot = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * 相对路径 import 的替换（`../../state/toast` → shim）。
 *
 * 不能用 `resolve.alias`：alias 把相对 specifier 换成绝对路径后，rollup 仍按
 * 「相对」处理，拼出 `../../G:\...` 这种不存在的路径。这里在 resolveId 阶段
 * 直接返回绝对路径，交给 Vite 正常解析。
 */
const RELATIVE_SHIMS: Array<[suffix: string, target: string]> = [
  ["state/toast", fromRoot("./src/webview/shims/toast.ts")],
  ["state/confirmDialog", fromRoot("./src/webview/shims/confirm.ts")],
  ["state/navigatorSelection", fromRoot("./src/webview/shims/selection.ts")],
  // 宿主 extensionConfig 会拉进 contributions → builtinEntries → 所有内置视图；
  // 换成 shim（本地 configExtras），存盘/diff 仍与宿主共用 extensionConfigCore/Persist。
  ["state/extensionConfig", fromRoot("./src/webview/shims/extensionConfig.ts")],
  ["state/markdownDocument", fromRoot("./src/webview/shims/markdownDocument.ts")],
];

function relativeShimPlugin(): Plugin {
  return {
    name: "afm-webview-relative-shims",
    enforce: "pre",
    resolveId(source) {
      if (!source.startsWith(".")) return null;
      for (const [suffix, target] of RELATIVE_SHIMS) {
        if (source === `./${suffix}` || source.endsWith(`/${suffix}`)) return target;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [relativeShimPlugin(), vue()],
  // lib 构建不会自动替换 process.env.NODE_ENV；沙箱 iframe 没有 process 全局，
  // 残留的 process.env.NODE_ENV 会在 IIFE 顶层抛 ReferenceError → 页面永不挂载（白屏）。
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  resolve: {
    alias: [
      { find: "@tauri-apps/api/core", replacement: fromRoot("./src/webview/shims/tauriCore.ts") },
      { find: "@tauri-apps/api/event", replacement: fromRoot("./src/webview/shims/tauriEvent.ts") },
      { find: "vue-router", replacement: fromRoot("./src/webview/shims/vueRouter.ts") },
      {
        find: "@tauri-apps/plugin-dialog",
        replacement: fromRoot("./src/webview/shims/pluginDialog.ts"),
      },
    ],
  },
  // 页面只需要自己被打包的那几个文件，不复制 public/ 里的应用图标等。
  publicDir: false,
  build: {
    outDir: `packs/${packId}/ui/assets`,
    emptyOutDir: true,
    target: "es2020",
    // 页面场景不需要 sourcemap；pack 体积越小越好。
    sourcemap: false,
    cssCodeSplit: false,
    lib: {
      entry: fromRoot(`./src/packs/${packId}/webview/main.ts`),
      formats: ["iife"],
      name: "AfmPackWebview",
      fileName: () => "main.js",
      // 固定成 style.css：pack 里的 index.html 只依赖这一个样式表。
      cssFileName: "style",
    },
    rollupOptions: {
      output: {
        assetFileNames: "[name][extname]",
      },
    },
  },
});
