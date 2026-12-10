// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0037 — 扩展页面侧的宿主桥（`afm` API）。
 *
 * 页面跑在 `sandbox="allow-scripts"` 的 iframe 里，没有 Tauri IPC、没有 parent
 * 的 DOM 访问权，唯一通道是 `postMessage`。这里把它包成 Promise 风格：
 *
 * ```ts
 * await afm.init();                       // 等宿主下发 init
 * const s = await afm.invoke("knowledge_service_status");
 * afm.events.on("managed-dependency:health-changed", (p) => ...);
 * afm.toast("success", "已保存");
 * ```
 *
 * 与宿主不一致的调用会被拒绝（命令不在清单 `permissions` 内），错误原样抛回页面。
 */
import {
  WEBVIEW_PROTOCOL_VERSION as V,
  type ConfirmRequest,
  type HostToPage,
  type PageToHost,
  type WebviewInit,
} from "./protocol";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const hostWindow = (): Window => window.parent ?? window;

function post(message: PageToHost): void {
  hostWindow().postMessage(message, "*");
}

/**
 * 结构化克隆安全化。页面常把 Vue 响应式对象（Proxy）当作 `invoke` 的 args 或
 * `confirm` 的 request 传出，而 `postMessage` 的结构化克隆不接受 Proxy →
 * `DataCloneError: #<Object> could not be cloned`，命令永远发不出去（宿主对
 * `init`/`theme` 已做同样的深拷，见 hostBridge `cloneForPostMessage`）。这里在
 * 页面→宿主的唯一出口兜底一次，剥掉 Proxy / 函数等不可克隆成员。克隆失败
 * （如循环引用）时原样返回，让 postMessage 抛出与修复前一致的错误，不掩盖问题。
 */
function cloneForPost<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

class AfmBridge {
  private initPromise: Promise<WebviewInit> | null = null;
  private resolveInit: ((init: WebviewInit) => void) | null = null;
  private nextInvokeId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly confirmPending = new Map<number, (ok: boolean) => void>();
  private readonly pickDirPending = new Map<number, (path: string | null) => void>();
  private readonly pickFilePending = new Map<number, (path: string | null) => void>();
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private subscribed = new Set<string>();
  private started = false;
  private current: WebviewInit | null = null;
  /** 每次收到 `afm:init` 都回调（首帧之外，宿主 hydrate 完成后会重发，用于刷新配置声明）。 */
  private readonly initHandlers = new Set<(init: WebviewInit) => void>();

  /** 当前 init 上下文（`init()` 之后可用）。 */
  get context(): WebviewInit | null {
    return this.current;
  }

  /**
   * 注册 init 回调：立即用当前上下文回调一次（若已有），之后每次 `afm:init` 再回调。
   * 返回取消函数。用于在宿主延迟 hydrate 配置后让页面响应式刷新，而不必重载 iframe。
   */
  onInit(handler: (init: WebviewInit) => void): () => void {
    this.initHandlers.add(handler);
    if (this.current) handler(this.current);
    return () => this.initHandlers.delete(handler);
  }

  /** 开始监听并告知宿主「页面就绪」；重复调用返回同一个 Promise。 */
  init(): Promise<WebviewInit> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = new Promise<WebviewInit>((resolve) => {
      this.resolveInit = resolve;
    });
    if (!this.started) {
      this.started = true;
      window.addEventListener("message", this.onMessage);
      // 先挂监听再喊 ready，避免宿主回得太快。
      post({ type: "afm:ready", v: V });
    }
    return this.initPromise;
  }

  /** 调宿主命令（命令必须在清单 `permissions` 内）。 */
  async invoke<T = unknown>(command: string, args: unknown = null): Promise<T> {
    const init = this.current ?? (await this.init());
    if (!init.permissions.includes(command)) {
      throw new Error(
        `command '${command}' is not declared in this webview's permissions`,
      );
    }
    const id = this.nextInvokeId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      post({ type: "afm:invoke", v: V, id, command, args: cloneForPost(args) });
    });
  }

  /** 宿主弹 toast。 */
  toast(kind: "info" | "success" | "error", message: string): void {
    post({ type: "afm:toast", v: V, kind, message });
  }

  /** 宿主弹确认框（页面内不需要自己实现模态）。 */
  async confirm(request: ConfirmRequest): Promise<boolean> {
    const id = this.nextInvokeId++;
    return new Promise<boolean>((resolve) => {
      this.confirmPending.set(id, resolve);
      post({ type: "afm:confirm", v: V, id, request: cloneForPost(request) });
    });
  }

  /** 让宿主路由跳到某个页面（如「服务配置」）。 */
  navigate(path: string): void {
    post({ type: "afm:navigate", v: V, path });
  }

  /** 让宿主打开某扩展的包内操作手册（AppShell Markdown 弹窗）。 */
  openPackUsageHandbook(packId: string): void {
    const id = packId.trim();
    if (!id) return;
    post({ type: "afm:open-pack-usage-handbook", v: V, packId: id });
  }

  /** 宿主弹出原生目录选择框。 */
  async pickDirectory(title?: string): Promise<string | null> {
    const id = this.nextInvokeId++;
    return new Promise<string | null>((resolve) => {
      this.pickDirPending.set(id, resolve);
      post(
        title
          ? { type: "afm:pick-directory", v: V, id, title }
          : { type: "afm:pick-directory", v: V, id },
      );
    });
  }

  /** 宿主弹出原生文件选择框。 */
  async pickFile(title?: string): Promise<string | null> {
    const id = this.nextInvokeId++;
    return new Promise<string | null>((resolve) => {
      this.pickFilePending.set(id, resolve);
      post(
        title
          ? { type: "afm:pick-file", v: V, id, title }
          : { type: "afm:pick-file", v: V, id },
      );
    });
  }

  /**
   * 告诉宿主页面需要多高（px）。
   *
   * 默认高度由宿主跟随视口给，页面自己内部滚动时**不必**调用；只有当页面高度
   * 完全由内容决定（不想出现内层滚动条）时才上报。
   */
  resize(height: number): void {
    if (!Number.isFinite(height) || height <= 0) return;
    post({ type: "afm:resize", v: V, height: Math.round(height) });
  }

  /** 事件订阅。 */
  readonly events = {
    on: (name: string, handler: (payload: unknown) => void): (() => void) => {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name)!.add(handler);
      if (this.current && !this.subscribed.has(name)) {
        // 清单没声明的事件宿主不会转发；这里也提前挡住，报错比静默无回调好。
        if (!this.current.events.includes(name)) {
          throw new Error(`event '${name}' is not declared in this webview's events`);
        }
        this.subscribed.add(name);
        post({ type: "afm:subscribe", v: V, events: [name] });
      }
      return () => this.listeners.get(name)?.delete(handler);
    },
  };

  private readonly onMessage = (event: MessageEvent<HostToPage>): void => {
    if (event.source !== hostWindow()) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.v !== V) return;
    switch (data.type) {
      case "afm:init":
        this.current = data;
        // 通知所有 init 订阅者（首帧挂载 + 宿主延迟 hydrate 后的重发都会走到这里）。
        for (const handler of this.initHandlers) handler(data);
        // init 之前注册的监听在这里补订阅（清单未声明的不发，避免无效往返）。
        {
          const pendingEvents = [...this.listeners.keys()].filter(
            (name) => !this.subscribed.has(name) && data.events.includes(name),
          );
          if (pendingEvents.length > 0) {
            pendingEvents.forEach((name) => this.subscribed.add(name));
            post({ type: "afm:subscribe", v: V, events: pendingEvents });
          }
        }
        this.resolveInit?.(data);
        this.resolveInit = null;
        break;
      case "afm:invoke-result": {
        const pending = this.pending.get(data.id);
        if (!pending) return;
        this.pending.delete(data.id);
        if (data.ok) pending.resolve(data.value);
        else pending.reject(new Error(data.error));
        break;
      }
      case "afm:event": {
        for (const handler of this.listeners.get(data.name) ?? []) {
          handler(data.payload);
        }
        break;
      }
      case "afm:confirm-result": {
        const resolve = this.confirmPending.get(data.id);
        if (!resolve) return;
        this.confirmPending.delete(data.id);
        resolve(data.confirmed);
        break;
      }
      case "afm:pick-directory-result": {
        const resolve = this.pickDirPending.get(data.id);
        if (!resolve) return;
        this.pickDirPending.delete(data.id);
        resolve(data.path);
        break;
      }
      case "afm:pick-file-result": {
        const resolve = this.pickFilePending.get(data.id);
        if (!resolve) return;
        this.pickFilePending.delete(data.id);
        resolve(data.path);
        break;
      }
      case "afm:theme":
        applyTheme(data.cssVars, data.theme);
        break;
      default:
        break;
    }
  };
}

export const afm = new AfmBridge();

/** 当前是否跑在扩展页面（iframe）里。 */
export function isEmbedded(): boolean {
  return window.parent !== window;
}

/** 把宿主下发的 `--fluent-*` 变量写进页面根节点。 */
export function applyTheme(cssVars: Record<string, string>, theme: "light" | "dark"): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(cssVars)) {
    if (name.startsWith("--") && value) root.style.setProperty(name, value);
  }
  root.dataset.afmTheme = theme;
  root.style.colorScheme = theme;
}
