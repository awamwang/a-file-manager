# 快捷键全局（系统级）注册能力：调研与设计

Status: **Draft v4 — 已确认（决策见 §9 + 本文末尾 v4 修订）**
Scope: 系统级全局快捷键（应用失焦/最小化/隐藏到托盘时仍能触发）。不改动现有应用内快捷键模型，只在其上叠加"一条绑定可注册为全局"。
变更记录:
- v1 初稿（调研 14 项技术能力 + 架构）
- v2 按评审：默认不注册任何全局快捷键；设置时冲突落盘前拦截；macOS 实机验证（§7）；Wayland 降级说明（§6.1）
- v3 按评审：**只有搜索面板（`discovery.globalSearch`）允许设为全局**；触发时先做**前台检查**，不在前台先激活；macOS 采用**按一下测试**作为设置时校验环节（§5.2）；明确 `CopySymbolicHotKeys` 的兼容策略（§5.3）；触发链路与命令契约随之收敛（§4）
- v4（2026-12-18 实施后修订）：**全局能力白名单改为「切换搜索面板」（`commandPanel.toggle`）**，不再是 `discovery.globalSearch`；设置 UI 收敛为**该条目行内的「设置全局快捷键」按钮 + 录制弹窗**，移除顶部独立的全局快捷键区块；全局热键触发改为 `toggleCommandPanel`（不再补做 Discovery 搜索聚焦）；删去"应用需保持运行"的说明文案。机制（默认空、事务提交、macOS 按一下验证、Wayland 降级、保留表/冲突拦截、命令契约）全部不变，下文出现 `discovery.globalSearch` / "搜索面板" 处凡指全局能力白名单与触发目标，均以本条 v4 为准。

## 0. 现状核对（基于 master 代码）

当前 `master` **没有任何 OS 级全局热键实现**：`src-tauri/Cargo.toml` 无 `tauri-plugin-global-shortcut`，Rust 侧无 `RegisterHotKey` / Carbon / XGrabKey；`src-tauri/src/shortcuts/mod.rs` 只负责 `shortcut-overrides.json` 的读写。

现有的"全局"是**应用内作用域**：

- `ShortcutScope = "global" | "navigator"`（`src/shortcuts/types.ts`）：`global` 指"任意页面可触发"，不是"系统级"；当前 `BUILTIN_SHORTCUTS` 里绝大多数动作都是 `scope: "global"`。
- 搜索动作 `discovery.globalSearch`（默认 Ctrl+Shift+F / macOS ⌘⇧F）通过 `src/shortcuts/registry.ts` 注册、`AppShell.vue`（`registerShortcutHandler("discovery.globalSearch", …)`，约 L1429）注册处理器，可在 Settings → Shortcuts 重映射；`src/state/globalSearch.ts` 里还留了一份直接读 `BUILTIN_SHORTCUTS` 的旧路径。
- 目前能"跨页面触发"的只有 `discovery.globalSearch` 这类处理器挂在 AppShell 上的动作；`src/views/NavigatorView.vue` 另有 22 个页面内处理器，离开 Navigator 路由即失效。

本设计目标：**把"全局"升级为操作系统级热键注册，只对搜索面板开放、以单条绑定为单位、默认关闭（无任何默认全局快捷键）、用户显式设置后生效、设置时冲突即拦截提示；触发时先判断应用是否在前台，不在前台先激活再打开搜索面板**。搜索快捷键保持应用内默认绑定不变，只是可以被用户手动设为全局。

## 1. 调研：全局快捷键需要哪些技术能力

| # | 能力 | 说明与坑 |
| --- | --- | --- |
| 1 | **OS 注册 API 与事件通道** | Windows：`RegisterHotKey` / `WM_HOTKEY`（必须在带消息循环的线程注册；`MOD_NOREPEAT` 防长按重复）；macOS：Carbon `RegisterEventHotKey` + `InstallEventHandler(kEventHotKeyPressed)`（要求进程有 NSApplication/Carbon 主事件循环；实测裸 CLI 只跑 `CFRunLoopRunInMode` 收不到热键事件，Cocoa 事件循环下正常）；Linux X11：`XGrabKey`（须同时 grab NumLock/CapsLock 组合状态，`BadAccess` 异步返回）。Tauri 2 官方插件 `tauri-plugin-global-shortcut`（底层 `global-hotkey` crate 0.8）封装了 Win/macOS/X11 三套实现。 |
| 2 | **权限模型** | Windows / macOS Carbon / X11 都**不需要**辅助功能（Accessibility）权限；macOS 不要用 `CGEventTap` / `NSEvent.addGlobalMonitorForEvents`（要授权且后者只能监听不能拦截，造成"热键触发 + 前台应用也收到按键"的双收）。例外：macOS 10.14+ 的媒体键需辅助功能授权，v1 直接不支持媒体键。Wayland 走 portal 时用户需在桌面弹窗里确认一次。 |
| 3 | **修饰键语义与平台映射** | 仓库 chord 以 Windows 为先（`ctrl` 是主修饰键），macOS 上用 `effectiveCtrlMeta` 把 `ctrl`/`meta` 对调：`ctrl` 即 ⌘、`meta` 即 Control。全局注册必须复用同一套对调规则，否则 UI 显示 ⌘⇧F、OS 注册的却是 ⌃⇧F。Win/Linux 上 `meta` = Win/Super，绝大多数 Win+X、Super+X 被系统或桌面保留。 |
| 4 | **逻辑键 vs 物理键** | 应用内匹配用 `event.key`（逻辑字符），OS 注册用物理键码（`Code`：`KeyF`、`Digit1`、`F1`…）。AZERTY/Dvorak 下二者不一致。全局绑定须额外保存录制时的 `event.code`，注册以物理码为准；展示沿用录制时用户看到的字符。布局切换后显示可能漂移（v1 接受，记为已知限制；本机实测当前输入源为 ABC）。 |
| 5 | **可用组合限制** | 裸键、`Shift+字母` 类组合不能作为全局（会劫持正常输入）；固定组（Ctrl+1…9 / Alt+` / Alt+1…9）不可配；DOM 专属键（`browserback` / `browserforward` / 媒体键）无 OS 对应码；Windows 上 `Ctrl+Alt+字母` 等于 AltGr（国际布局输入字符用），需警告；`Delete` / `Tab` / `Esc` / 方向键作全局键虽可注册但抢系统行为，仅警示不硬拦。 |
| 6 | **冲突检测（分层，且各平台能力不同）** | **应用内静态**：与另一动作的任何有效绑定（应用内或全局）冲突；全局列表内重复（因仅一条全局绑定，退化为幂等替换）；命中保留裸键/固定组。**系统保留静态/动态**：Win：Win 组合、Alt+Tab、Ctrl+Alt+Del、Ctrl+Shift+Esc；macOS：⌘Tab、⌘Space、⌘Q、⌘H、⌘M、⌥⌘Esc、⌘⇧3-5 等，另可用 `CopySymbolicHotKeys` 枚举系统符号热键（实测 228 条，含 `enabled`/`code`/`modifiers`，⌘Space、⌘⇧3、⌥⌘Esc、⌘Tab 均在列；仅作 best-effort 补充，§5.3）。**跨应用占用**：Windows `RegisterHotKey` 失败 `ERROR_HOTKEY_ALREADY_REGISTERED (1409)`；X11 `BadAccess`；**macOS 实测不会报错**——同一 chord 两个进程都注册成功（`status=0`）且一次按键两边都触发（§7），只有同进程重复注册才返回 `eventHotKeyExistsErr (-9878)`；macOS 也没有第三方已注册热键的公开枚举 API，因此用**按一下测试**兜底（§5.2）。 |
| 7 | **生命周期** | 注册是进程级资源：应用退出/崩溃即失效；**应用没运行热键不会响应**，默认不设全局即可避免强绑定托盘常驻，但用户开启全局后需提示"应用需保持运行（关窗到托盘/开机自启）"。需要覆盖：启动时恢复、配置变更时 diff 重注册、**录制快捷键时临时注销**（否则按到已注册全局键会被 OS 吞掉，WebView 收不到 keydown，录不进去）、休眠唤醒/锁屏恢复后的自愈、单实例（只允许主实例注册）、退出时注销。 |
| 8 | **前台判定、窗口唤起与激活** | 热键触发时应用可能在前台，也可能隐藏/最小化/在别的虚拟桌面或全屏 Space。要求**先检查是否前台**：在后台则必须先激活前台（macOS 仅 `show()`+`set_focus()` 不能保证应用变为 active，需要 `NSApp.unhide` + `activate(ignoringOtherApps:)`；Windows 现有 `system_tray::show_main_window` 已实现 `show/unminimize/set_focus` + `force_main_window_foreground`（AttachThreadInput + SetForegroundWindow + 瞬时 HWND_TOPMOST + 校验降级），可直接复用；X11 受 WM 防抢焦点策略影响，尽力而为）。在前台则**不重复 raise/激活**，避免闪烁与抢焦点。 |
| 9 | **事件去重** | 已注册的全局 chord 在应用聚焦时也走 OS 热键通道，若 DOM `keydown` 仍匹配可能双触发。原则：**生效中的全局 chord 从 DOM dispatch map 中排除，由全局通道独占分发；注册失败/未注册时自动回退回 DOM**。长按重复：Windows 用 `MOD_NOREPEAT`，其余平台 handler 侧按 Pressed 状态 + 时间去抖。**验证态（§5.2）的特殊性**：验证中按下的热键由 handler 捕获为"已验证"，不触发打开搜索。 |
| 10 | **动作分发与作用域** | 全局触发时 WebView 可能在隐藏窗口、当前路由任意。由于 v1 **只允许搜索面板**，目标动作恒为 `discovery.globalSearch`（处理器常驻 `AppShell.vue`，不依赖当前路由/选中项）：后端发事件，前端调既有搜索处理器（`requestGlobalSearchFocus` / `triggerShortcutAction("discovery.globalSearch")`），无需泛化到 22 个页面内动作。`ShortcutAction.globalCapable` 仅此一个动作置 `true`，作为静态门禁与未来扩展的单一事实来源。 |
| 11 | **状态模型与反馈** | "用户想要它全局"（配置）与"OS 真正注册成功"（运行时）必须分开。**新增/修改走事务式提交**：Win/X11 注册成功才落盘；macOS 注册后再经"按一下测试"确认收到按键才落盘（超时/取消回滚），未落盘且界面保持编辑态并提示；状态区分 `active/verifying/conflict/invalid/unsupported/error`；启动恢复时发现被占（如 Windows 被别的程序抢先）逐条标 `conflict` 并可更换/重试。 |
| 12 | **平台矩阵** | Windows：原生支持（v1 主战场）；macOS：原生支持（Carbon，无授权）+ 按一下验证；Linux X11：插件原生支持，随平台验证；**Wayland：插件不支持（X11 only）**，v1 明确降级，portal 留 v2（§6.1，已确认）。 |
| 13 | **安全与最小权限** | 不把 `global-shortcut:allow-register` 暴露给前端/WebView：插件只在 Rust 侧初始化，前端只调自有 Tauri 命令；Rust 落盘 + sanitize，**只接受 `actionId === "discovery.globalSearch"` 的条目**，拒绝其他 actionId / 未知字段；限制键长。 |
| 14 | **部署现实** | macOS 沙箱/商店构建（仓库存在 storeBuild 分支）需在实施阶段实机验证 `RegisterEventHotKey`；应用未启动时热键不可用（需托盘常驻，可提示开启"关闭到托盘/开机自启"）。 |

## 2. 设计目标与不变量

- **只有搜索面板可全局**：`globalCapable` 仅 `discovery.globalSearch` 为 `true`；配置加载/提交时非该 actionId 的条目一律丢弃；设置页不再提供"选择功能"列表，全局区就是"搜索面板"这一项。
- **默认关闭**：首次启动**不注册任何全局快捷键**，`global-shortcuts.json` 不存在时默认文档为空。所有全局条目必须由用户显式添加或给搜索绑定打开"全局"开关。
- **粒度**：全局性是**单条绑定**的属性，不是动作属性。搜索动作可以保留应用内绑定（默认 Ctrl+Shift+F 或用户 override），另配一条不同的全局 chord；也可以把应用内已有 chord 直接打开"全局"开关。**v1 同一动作仅一条全局绑定**（再次添加即替换），schema 仍用数组以便未来扩展。
- **两种配置入口，同一份数据**：
  1. Settings → Shortcuts 新增独立的「全局快捷键」区（初始为空态："未设置"），该项固定为"搜索面板"，可录制/更换/删除/启用/测试；
  2. 搜索动作行的"添加/录制组合键"流程里带「注册为系统全局快捷键」开关（**默认关**），录制成功后一并写入全局配置。其他动作行不出现该开关。
- **设置即拦截**：添加/修改全局绑定前完成静态冲突校验 + 真实注册探测；macOS 额外要求**按一下测试**收到按键才提交。任何失败（含验证超时/取消）都**不落盘**，保留编辑态并弹出提示。
- **先判前台再触发**：全局热键触发时先判断应用是否前台；在前台直接走搜索面板，不再 raise/激活；不在前台则先激活到前台，再打开搜索面板。激活失败（WM 拒绝等）仍打开面板，待窗口获得焦点后聚焦输入框。
- **配置与激活分离**：配置文件是期望值；注册结果/验证态是运行时状态，不污染配置文件；只有启动恢复时才会出现"已落盘但当前注册失败"的冲突状态。
- **失败降级**：未注册成功/被禁用的全局绑定仍由应用内 DOM 分发处理（窗口聚焦时可用）。

### 非目标（v1）

- 不做"应用未运行时由热键拉起应用"（依赖托盘常驻/自启）。
- 不支持媒体键、鼠标键、Wayland portal、按应用条件触发（如仅资源管理器聚焦时）。
- 不做搜索以外任何动作的全局注册（包括 `commandPanel.toggle` 等壳层动作）。
- 不改 `scope: "global"` 的既有语义，不改 `shortcut-overrides.json` 的格式。

## 3. 数据模型与持久化

新文件 `{appConfigDir}/global-shortcuts.json`，与 `shortcut-overrides.json` 同目录、同 sanitize 风格，Rust `src-tauri/src/shortcuts/global.rs` 读写：

```jsonc
{
  "version": 1,
  "bindings": [
    {
      "id": "g:commandPanel.toggle",       // 稳定 id，用于状态回填与 diff（v4）
      "actionId": "commandPanel.toggle",    // 唯一允许值（v4）
      "chord": { "ctrl": true, "shift": true, "key": "p" },
      "code": "KeyP",                      // 录制时的 KeyboardEvent.code（物理键），注册以它为准
      "enabled": true
    }
  ]
}
```

规则：

- **默认文档为空**：`{ version: 1, bindings: [] }`；不种子化任何条目。`discovery.globalSearch` 仍是应用内默认绑定（Ctrl+Shift+F），但**不是**全局快捷键，除非用户在 UI 中设置。
- `MAX_GLOBAL_BINDINGS = 1`（只允许搜索面板一条全局绑定）；`actionId` 只接受 `"discovery.globalSearch"`，其余条目加载/提交时丢弃；`key ≤ 24`、`code` 白名单 `^[A-Z][A-Za-z0-9]{0,24}$`；同一 `chordKey` 在全局列表内只能出现一次（规范化后去重）；`enabled:false` 条目保留但不注册。
- **有效绑定合成**（`globalCore.ts` 纯函数）：
  ```
  effectiveChords(actionId) = inAppChords(actionId)            // 现有 override/默认逻辑，不变
                            ∪ globalChords(actionId)           // 来自 global-shortcuts.json（enabled:false 也展示但不注册）
  ```
  动作行按 `chordKey` 合并展示；来自全局列表的条目带地球徽标/`全局` 标签。若搜索的全局 chord 与自身应用内 chord 相同，合并为一条带全局徽标、只注册一次。
- **删除/重置语义**：动作行删除一条带全局标记的 chord → 同时删两处（若只在全局列表则只删全局）；移除"全局"开关 → 只删全局条目，应用内绑定保留；`恢复默认(搜索)` → 删 override + 删该动作全局条目；`全部恢复` → 清 override + 全局文档重置为空列表。
- **动作元数据**：仅 `discovery.globalSearch` 的 `ShortcutAction` 标 `globalCapable: true`（`registry.ts`）；静态门禁断言有且仅有该动作置位。固定组（`configurable: false`）不可全局。

## 4. 技术选型与架构

**复用 Tauri 官方 `tauri-plugin-global-shortcut`（Rust 侧初始化），不自写 OS 绑定**（符合 `docs/macos-port-research.md` §6.5 的选型门禁）。Win/macOS/X11 由 `global-hotkey` 0.8 覆盖；缺口（macOS 跨应用冲突不可探测→按一下测试、Wayland、媒体键）在设计与 UI 上显式处理。

```text
┌──────────── 前端（Vue / TS） ────────────┐        ┌──────────────── 后端（Rust） ────────────────┐
│ Settings「全局快捷键」/ 搜索动作行开关       │        │ shortcuts/global.rs                          │
│  录制/校验/验证弹层/拦截提示                │ invoke │  ┌──────────────┐   diff   ┌────────────────┐ │
│      │                                   │ ─────► │  │ desired 配置  │ ───────► │ GlobalShortcutMgr│ │
│      ▼                                   │ ◄───── │  │ (json 文件)   │          │ (trait 门面)    │ │
│ shortcuts/globalCore.ts（静态校验/合并）    │ status │  └──────────────┘          └───────┬────────┘ │
│ shortcuts/globalRuntime.ts               │        │                                    │          │
│  ─ 监听 triggered / verification 事件      │        │  触发：前台判定 → (必要时)激活窗口    │          │
│  ─ 收到 triggered → 打开搜索面板           │ ◄───── │        → emit triggered            ▼          │
│  ─ 搜索面板聚焦输入框                       │ event  │  tauri-plugin-global-shortcut (global-hotkey)│
│ shortcuts/runtime.ts 处理器表              │        │  RegisterHotKey / Carbon / XGrabKey          │
│ DOM dispatch（排除 active 全局 chord）      │        └─────────────────────────────────────────────┘
└─────────────────────────────────────────┘
```

关键点：

- `lib.rs` 注册插件：`tauri_plugin_global_shortcut::Builder::new().with_handler(...).build()`；**不给 capabilities 授权 `global-shortcut:allow-*`**（前端不直接调插件）。
- `src-tauri/src/shortcuts/global.rs`：
  - `trait HotkeyBackend { register(binding_id, accelerator) -> Result<(), BackendError>; unregister(binding_id); }`，真实实现 `PluginBackend`（`app.global_shortcut()`，所有调用在应用主线程/`run_on_main_thread` 串行化，保证 macOS 要求的主 runloop 线程与 Windows 的消息循环线程）；测试用 `FakeBackend` 注入。
  - `GlobalShortcutCoordinator`（Tauri managed state）：`document + statuses + suspended + registered: Map<binding_id, Accelerator> + pending_verification: Option<PendingVerification>`。
  - **两套入口**：
    1. `reconcile`（启动/自愈/失败重试）：diff 期望集合与已注册集合，逐个注册；失败只标状态不崩溃。
    2. **事务式提交 `apply_document`**（用户设置时）：先算目标集合的静态校验（Rust 侧再兜一遍 actionId 白名单与 chord 合法性），然后
       - 注销被删除/被替换/被禁用的旧注册；
       - 逐个注册新增/变更的 accelerator；
       - **任一注册失败 → 撤销本次全部注册、恢复提交前的原注册与旧状态、不写文件**，返回 `outcome: "rejected"` 与 `rejected { bindingId, state }`；
       - 平台需要按键验证（macOS）且存在新增/变更 → 保留注册、进入 `pending_verification`，**不写文件**，返回 `outcome: "verificationRequired"` 与 `verification { bindingId, chord, timeoutMs: 15000 }`；期间该热键的 Pressed 事件被 handler 吞为"验证通过"而不触发搜索；收到按键 → 写文件、状态 `active`、清 pending、发 `global-shortcuts://verification { result: "verified" }`；超时或用户取消（`global_shortcuts_cancel_verification`）→ 恢复旧注册与旧文档、不写盘、发 `{ result: "timeout" | "cancelled" }`；
       - 全部成功且无需验证（Windows/X11，或仅删除/禁用）→ 写 `global-shortcuts.json`、更新状态、返回 `outcome: "applied"`。
       - "设置时已有全局冲突就拦截提示"由这个入口 + 验证步骤保证（§5.2）。
  - 错误分类 `classify_backend_error(platform, err)` 纯函数：Windows 1409→`conflict`；X11 `BadAccess`→`conflict`；macOS `eventHotKeyExistsErr`（同进程重复）→`conflict`；加速键解析失败→`invalid`；平台不支持→`unsupported`；其余→`error`。`#[cfg]` 仅出现在必要的常量/平台能力探测处，Wayland 判定放 `platform/` 适配层。
  - 平台能力：`global_shortcut_capabilities() -> { supported, reason? }`；Wayland 返回 `{ supported: false, reason: "wayland" }`；macOS 能力里附 `requiresPressTest: true` 让前端决定是否弹验证层（不靠前端 `isMacPlatform()` 猜后端行为）。
- **Chord → 原生热键映射**（Rust 纯函数带 `platform` 参数）：
  - 修饰键：macOS 镜像 `effectiveCtrlMeta`（`ctrl`→Super/Cmd，`meta`→Control）；Win/Linux 原样（`ctrl`→Control，`meta`→Super）。
  - 键：优先 `binding.code`（W3C `Code` 与 Tauri `Code` 同名直通）；无 `code` 时按 `chord.key` 查静态表兜底；查不到 → `invalid`。
- **去重与回退**：前端 `effectiveShortcutDefinitions` 之后过滤掉 `status === "active"` 的全局 chord 再建 dispatch map；未生效（`conflict/error/invalid/unsupported`、`verifying`、未启用）的全局 chord 继续由 DOM 处理。
- **触发链路（先判前台）**：
  1. 插件 handler 只处理 `ShortcutState::Pressed`（并做 ~300ms 同键去抖）；若 `pending_verification` 对应的 chord 命中 → 记为已验证，**不进入后续步骤**；
  2. 调平台前台适配 `platform::foreground`：
     - `is_app_foreground(app) -> bool`：macOS 为 `NSApp.isActive` 且主窗口可见（`isHidden == false`、窗口未 miniaturize）；Windows 为 `GetForegroundWindow() == main_hwnd && !IsIconic(hwnd)`；X11 通过 EWMH `_NET_ACTIVE_WINDOW` 比对自身窗口（无法读取时返回 `Unknown`，按"需要激活但可降级"处理）；
     - 决策纯函数 `plan_trigger(foreground, window_visible) -> TriggerPlan { Direct, ActivateThenOpen }`：已在前台且可见 → `Direct`（不动窗口、不抢焦点）；否则 → `ActivateThenOpen`；
     - `ActivateThenOpen` 走既有 `system_tray::show_main_window(app)`，并补平台激活：macOS 需 `NSApp.unhide(nil)`（若隐藏）+ `NSApp.activate(ignoringOtherApps: true)`（macOS 14+ 用 `activate()` 亦可；`ignoringOtherApps` 仅在旧系统分支保留），再 `show/unminimize/set_focus`（当前该函数在 macOS 只做 show/unminimize/set_focus，**需在此补 activate**）；Windows 复用 `force_main_window_foreground` 流程；X11 尽力 `set_focus`，WM 拒绝时接受；
     - 激活后做**有界等待**（最多 ~150 ms 或平台"变为前台/active"通知）确认前台再继续；超时未确认也继续（不卡死热键），由前端在窗口获得焦点后补聚焦输入框；
  3. `emit("global-shortcuts://triggered", { bindingId, actionId: "discovery.globalSearch", activated: bool })`；
  4. 前端 `globalRuntime.ts` 收事件 → 打开搜索面板（复用 `AppShell.vue` 的 `discovery.globalSearch` 处理器 / `requestGlobalSearchFocus`）→ `nextTick` + 短延时再聚焦输入框；若 `activated` 为 false 或窗口稍后才 `focus`，监听窗口 focus 补一次聚焦，保证"激活后输入框可用"。
- **录制暂停**：`startRecording` 时 `invoke("global_shortcuts_set_suspended", { suspended: true })` → 注销所有已注册热键（若正处于 `pending_verification` 先取消回滚）；结束/取消/卸载时恢复并重新对账。暂停不落盘。
- **自愈**：启动（`setup` 读文件 + reconcile）、每次配置提交、`RunEvent::Resumed`、窗口重获焦点时发现 `registered != desired` 补注册；自愈只重注册已落盘条目，不触发验证。单实例锁保证只有主实例注册。
- **并发/顺序**：reconcile、apply、cancel_verification、暂停恢复在 coordinator 内串行化（Mutex/队列），避免连续改配置或验证超时与取消竞态；超时定时器带 token，取消后旧定时器不得回滚新事务。

### Tauri 契约（FE↔BE 名字必须一致，门禁断言）

| 命令/事件 | 方向 | 入参 → 出参 |
| --- | --- | --- |
| `global_shortcuts_get` | FE→BE | `()` → `GlobalShortcutSnapshot { document, statuses, capabilities }` |
| `global_shortcuts_set` | FE→BE | `(document)` → `GlobalShortcutApplyResult { outcome: "applied" \| "rejected" \| "verificationRequired", snapshot, rejected?, verification? }`；事务式，未提交不落盘 |
| `global_shortcuts_cancel_verification` | FE→BE | `()` → `GlobalShortcutSnapshot`；取消进行中的按一下验证并回滚注册 |
| `global_shortcuts_set_suspended` | FE→BE | `(suspended: boolean)` → `()` |
| `global_shortcuts_retry` | FE→BE | `()` → `GlobalShortcutSnapshot`（先全注销再按当前文档 reconcile） |
| `global_shortcut_system_reserved` | FE→BE | `()` → `SystemReservedResult { chords: GlobalChord[], source: "symbolic" \| "static" }`（macOS 动态枚举成功时 `source: "symbolic"`，失败/非 macOS 退回静态表 `source: "static"`；Wayland/未知为空） |
| `global-shortcuts://triggered` | BE→FE | `{ bindingId, actionId: "discovery.globalSearch", activated: boolean }` |
| `global-shortcuts://status` | BE→FE | `GlobalShortcutSnapshot.statuses`（启动/自愈/重试/暂停导致的状态变化时推送） |
| `global-shortcuts://verification` | BE→FE | `{ bindingId: string, result: "verified" \| "timeout" \| "cancelled" }` |

```ts
// src/shortcuts/types.ts 新增
export type GlobalShortcutBinding = {
  id: string;
  actionId: "discovery.globalSearch";
  chord: ShortcutChord;
  code?: string;
  enabled: boolean;
};
export type GlobalShortcutStatus =
  | { state: "active" }
  | { state: "verifying" }          // macOS 按一下验证进行中（仅在事务内，未落盘）
  | { state: "conflict" }
  | { state: "invalid"; detail: string }
  | { state: "unsupported"; detail: string }
  | { state: "error"; detail: string };
export type GlobalShortcutCapabilities = { supported: boolean; reason?: string; requiresPressTest?: boolean };
export type GlobalShortcutSnapshot = {
  document: GlobalShortcutsDocument;
  statuses: Record<string, GlobalShortcutStatus>;
  capabilities: GlobalShortcutCapabilities;
};
export type GlobalShortcutVerification = { bindingId: string; chord: ShortcutChord; timeoutMs: number };
export type GlobalShortcutApplyResult =
  | { outcome: "applied"; snapshot: GlobalShortcutSnapshot }
  | { outcome: "rejected"; snapshot: GlobalShortcutSnapshot; rejected: { bindingId: string; state: GlobalShortcutStatus } }
  | { outcome: "verificationRequired"; snapshot: GlobalShortcutSnapshot; verification: GlobalShortcutVerification };
export type SystemReservedResult = { chords: GlobalChord[]; source: "symbolic" | "static" };
```

## 5. 冲突检测与拦截规则

### 5.1 静态校验（纯前端 `globalCore.ts`，录制/提交前即时反馈）

| 情形 | 结果 |
| --- | --- |
| 目标动作不是 `discovery.globalSearch` 或 `globalCapable !== true` | 拒绝 `notCapable`（UI 层本就不提供入口） |
| 无任何 Ctrl/Alt/Meta 修饰（仅 Shift 或裸键） | 拒绝 `globalModifierRequired` |
| 固定组 chord、保留裸键（Esc/Enter/Tab/Backspace） | 拒绝 `reserved` |
| 键不在原生映射表（browserback/forward、媒体键、未知键） | 拒绝 `globalKeyUnsupported` |
| 与全局列表现有条目 chord 相同 | 同一动作重复：视为幂等替换/合并（不重复注册）；不同条目重复（schema 允许列表扩展时）：`duplicateGlobal` |
| 与**另一动作**的任何有效绑定（应用内或全局）相同 | 拒绝 `conflict`（带 `ownerId`）；避免全局热键抢占别的动作的应用内快捷键 |
| 与**搜索动作自身**的绑定相同 | 允许（合并展示为一条带全局徽标的绑定，只注册一次） |
| 命中平台保留组合表/系统符号热键 | 拒绝 `systemReserved`，提示换键 |
| Windows 上 Ctrl+Alt+字母/数字（AltGr 冲突） | 允许但显示警告文案 |
| 平台 `capabilities.supported=false` | 入口置灰并显示原因，不进入校验 |

**平台保留组合表**（`src/platform/globalHotkeyReserved.ts`，纯数据 + `isMacPlatform()` 分支）：
- Windows：`Win+*`（除极少数外）、`Alt+Tab`、`Alt+Esc`、`Ctrl+Esc`、`Ctrl+Shift+Esc`、`Ctrl+Alt+Del`、`Win+L` 等；
- macOS：静态表（⌘Tab、⌘⇧Tab、⌘Space、⌥⌘Space、⌘Q、⌘H、⌘M、⌥⌘Esc、⌘⇧3/4/5、⌃↑/↓ 等）**并合并运行时 `CopySymbolicHotKeys` 返回的已启用系统符号热键**（Rust `global_shortcut_system_reserved()`，动态结果为 best-effort 补充、静态表兜底，规则见 §5.3）；
- 注意：静态/符号热键表只覆盖**本机系统保留**，不包含第三方应用（macOS 无从得知，见 §7）。

### 5.2 设置时拦截（含 macOS 按一下测试）

- 前端提交（「全局快捷键」区录制，或搜索动作行录制时勾选"全局"）→ 先跑 5.1 静态校验 → 通过后调用 `global_shortcuts_set` 走**事务式提交**：
  1. Rust 侧再次校验 actionId 白名单并转换 accelerator；
  2. 保留原注册，仅对新增/变更项做真实 `register`（替换会先注销旧 chord 再注册新 chord）；
  3. **任一注册失败（`conflict/invalid/unsupported/error`）→ 回滚本次所有变更、恢复旧注册、不写盘**，返回 `outcome: "rejected"`；
  4. 前端收到 `rejected` 弹出拦截提示（如"⌘⇧F 已被系统或其他应用占用，未保存，请更换组合键"），录制框保持打开、原配置不变；
  5. **macOS 追加"按一下测试"**（`capabilities.requiresPressTest === true` 且本次有新增/变更）：`set` 返回 `outcome: "verificationRequired"`，此时注册已生效但**尚未落盘**、原配置仍在事务里保留以便回滚；UI 弹出验证层："请现在按一次 {组合键} 以确认生效（15 秒）；若同时触发了其他应用或系统功能，说明该组合已被占用，请取消并更换"；
     - 后端 handler 收到该 chord 的 Pressed → 判为验证通过（**不打开搜索面板、不激活窗口**）→ 写盘、状态置 `active` → 推 `global-shortcuts://verification { result: "verified" }`；UI 短暂显示"已验证 ✓"并更新列表；
     - 15 秒内未收到按键（超时）或用户点"取消/更换" → 回滚旧注册、不写盘 → `result: "timeout" | "cancelled"`；UI 提示"未检测到按键：该组合键可能已被系统或其他应用占用，未保存，请更换组合键"（或取消时静默回到编辑态）；
     - 说明：macOS 跨应用共用时双方都会收到事件，所以"收到"只能证明我方热键链路通了，无法证明独占；验证层文案明确要求用户同时观察是否触发了别的功能。但"收不到"是强信号（被系统保留但动态枚举漏掉、被其它独占型热键工具拦截、或注册实际无效），足以拦截。
     - 对已生效条目可在 macOS 上点"测试"复用同一验证机制（不改文档；仅观察是否收到，超时给警告不强制删除）。
  6. **Windows / X11**：无按一下步骤；`register` 成功即 `outcome: "applied"` 并落盘；失败即拦截（1409 / `BadAccess`），保持录制。
- 被拦截的典型来源：Windows `RegisterHotKey` 1409、X11 `BadAccess`、键映射非法、命中系统保留表或 macOS `CopySymbolicHotKeys` 枚举到的系统快捷键、macOS 按一下验证超时。
- **macOS 的现实限制**：实测跨应用重复注册不会失败且双方都会被触发（§7），"别的第三方应用已占用"在 macOS 上无法在设置时可靠探测，因此用按一下测试 + UI 说明兜底："macOS 不阻止多个应用共用同一组合键；若按下时同时触发了其他应用，请更换组合键。" 我们仍拦截能确定的所有冲突（应用内、全局列表内、系统保留）。
- **启动恢复时的冲突**：`global_shortcuts_get` 加载已保存配置并 reconcile，若某条现在注册失败（Windows 被其他应用抢先、系统保留表变化等）标 `conflict` 并推送 `global-shortcuts://status`；设置页显示冲突徽标 + "更换组合键 / 删除 / 重试"，顶部横幅提示。加载时即命中静态保留规则的历史条目同样标 `conflict` 且不注册（回退 DOM）。

### 5.3 `CopySymbolicHotKeys` 兼容策略（macOS 动态保留检测）

定位：**只作为可选增强层**，不是唯一拦截依据；静态保留表始终存在且作为主表。允许使用（已确认），但按以下约束实现，任何异常都静默退回静态表：

- **可用性/链接**：`.h` 标注 `AVAILABLE_MAC_OS_X_VERSION_10_3_AND_LATER`，巨量 SDK（macOS 15）头文件中**没有**弃用属性，但属 Carbon/HIToolbox 遗留接口（不适用于 Mac Catalyst/iOS）。封装进独立模块 `platform/macos_symbolic.rs`，`#[cfg(target_os = "macos")]` 编译；调用失败（`OSStatus != noErr`、返回空数组、解析异常）一律返回 `None`，调用方退回静态表，不向用户报错；未来系统若移除该符号，仅需改这一处。
- **调用时机与线程**：头文件注明 Not thread safe、耗时 O(hotkeys)、"不要不必要或在高频代码里调用"。因此只在主线程、设置页打开时、提交校验前、应用回到前台时按需读取，进程内内存缓存并在 app 激活/设置打开时刷新；**不写缓存到磁盘，不在热键 handler / 按键路径调用**。
- **数据形态兼容**（以本机实测与头文件对照）：
  - `kHISymbolicHotKeyEnabled` 头文件写 CFBoolean，实测本机是 CFNumber（读到 1）→ 解析同时接受 CFBoolean true 与 CFNumber 非零；类型不是这两者则跳过该条；
  - `kHISymbolicHotKeyModifiers` 为 CFNumber，含未文档化高位（实测 0x20000 等）→ **只采信 modifier 位完全落在 Carbon 修饰键集合（cmdKey 0x0100 / shiftKey 0x0200 / optionKey 0x0800 / controlKey 0x1000 及其组合）内的条目**，含其他高位的一律忽略，避免把未知语义误判为保留键；
  - `kHISymbolicHotKeyCode` 为虚拟键码（49=Space、48=Tab、20=3 等）→ 经固定 keycode 表映射到我们的 chord/`code`；表外键码忽略；
  - 仅 `enabled == true` 的条目算保留（用户在系统设置里关掉的符号热键不应拦截）；
  - 头文件明确该 API **不包含应用自定义快捷键**（第三方应用占用不在此列，仍靠按一下测试）。
- **测试**：纯解析函数（输入为从本机抓取的 228 条快照 fixture，覆盖 CFBoolean/CFNumber、高位 flag 条目、未知 keycode、禁用条目、空数组/错误码）单测断言过滤结果与静态表兜底；不在单测里调用真实 API。安全网：若未来系统表遗漏了某个保留键，注册后按一下测试会因收不到按键（被系统吞掉）而超时拦截（§5.2）。

## 6. 跨平台差异处理

| 能力 | Windows | macOS | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| 后端 | `RegisterHotKey`（插件） | Carbon `RegisterEventHotKey`（插件） | `XGrabKey`（插件） | 无（v1 `unsupported`；v2 portal） |
| 权限 | 无 | 无（媒体键除外，v1 不支持媒体键） | 无 | portal 用户确认 |
| 主修饰键 | Ctrl | Cmd（由 `ctrl` 映射） | Ctrl | — |
| 跨应用冲突 | 注册失败 1409 → 设置时拦截；启动时标 `conflict` | **不报错、双方都触发**（§7 实测）→ 按一下测试 + 文案提示 | 注册失败 `BadAccess` → 拦截 | 桌面决定/可改键 |
| 系统保留 | 静态表 | 静态表 + `CopySymbolicHotKeys` best-effort 枚举（§5.3） | 取决于 DE/WM | 由 portal |
| 前台判定 | `GetForegroundWindow()==hwnd && !IsIconic` | `NSApp.isActive` 且窗口可见 | EWMH `_NET_ACTIVE_WINDOW` | — |
| 前台激活 | 复用 `show_main_window`（AttachThreadInput + SetForegroundWindow + 瞬时 topmost） | `unhide` + `activate(ignoringOtherApps:)` + `show/unminimize/set_focus` | 尽力 `set_focus`，WM 可拒绝 | — |
| 长按重复 | `MOD_NOREPEAT` | handler 去抖 | handler 去抖 | — |
| 显示 | `Ctrl/Alt/Shift` | `⌘/⌥/⇧/⌃`（`formatChordLabel` 已有） | 同 Win | — |

实现约定：平台差异收口在 ① Rust `accelerator_for(binding, platform)`、② `classify_backend_error`、③ `platform::foreground` 与 `platform/` 能力探测（含系统保留枚举）、④ 前端保留表与 `requiresPressTest` 分支；其余平台无关。UI 复用 `formatChordLabel`。

### 6.1 "Wayland 先只降级、portal 留到 v2"具体指什么

- **v1 做法（降级）**：检测到 Wayland 会话（`WAYLAND_DISPLAY` 存在 / `XDG_SESSION_TYPE=wayland`）时，`global_shortcut_capabilities()` 返回 `{ supported: false, reason: "wayland" }`。前端：
  - Settings → Shortcuts 的「全局快捷键」区显示一条说明："当前 Wayland 会话不支持系统全局快捷键，搜索快捷键仅在应用内生效"；
  - 搜索动作行录制条里的"注册为系统全局快捷键"开关置灰并显示该原因；
  - 已存在的 `global-shortcuts.json` 条目不删除、不尝试注册，状态为 `unsupported`，该 chord 仍作为搜索的有效绑定由应用内 DOM 分发（窗口聚焦时照常工作）。
- **为什么先这样**：Wayland 是 Linux 现代显示服务器协议（X11 的继任者，Ubuntu/Fedora 等默认会话；不是硬件/设备），出于安全隔离不让普通应用直接抓全局按键（`XGrabKey` 不可用）；`tauri-plugin-global-shortcut` 底层 `global-hotkey` 只支持 X11。Wayland 的正确路径是 D-Bus `org.freedesktop.portal.GlobalShortcuts`，需要 ① 新增 D-Bus 客户端/portal 调用；② 异步会话流程（创建 Session → 逐个 BindShortcuts 带 preferred_trigger → 桌面弹授权/改键界面 → 返回实际 trigger → 监听 Activated 信号）；③ 适配后端差异（KDE Plasma 5.27+、GNOME 48+、Hyprland；wlroots 系 Sway/river 无 portal 实现只能让用户手动绑定 CLI）；④ 桌面可改键意味着"应用配置的 chord"与"实际生效的 chord"可能不一致，状态模型要加 pending/needs-confirm 并回读真实键位。这是独立一块工作量，且仓库当前发布主线是 Windows + macOS，Linux 非首发目标，所以 v1 不做（已确认：portal 排入 v2）。
- **影响**：
  - Wayland 用户 v1 内**无法使用系统级全局快捷键**（应用失焦时搜索热键不响应）；X11 用户不受影响（走插件，与 Win/macOS 同等能力）。
  - 设置页对 Wayland 不展示全局能力而不是静默失败；配置数据可跨会话保留（从 Wayland 切到 X11 或 Windows 时已有条目直接可用）。
  - 不影响 Windows/macOS/X11 的任何功能与门禁；测试只需断言 capability 分支的降级 UI/不注册逻辑，portal 的 D-Bus 交互不需要在 CI 覆盖。
- **何时提前**：如果 Linux Wayland 进入首发支持范围或收到明确用户需求，再把 portal 拉进 v1 并补"桌面修改键位后的回读"。

## 7. macOS 实机验证（2026-12-18，本机）

环境：macOS 15.8.3 (24H241)，x86_64（MacBookPro15,1），Apple clang 16，Objective-C + Carbon 可用；当前输入源 `com.apple.keylayout.ABC`。方法：在 `/tmp` 写独立 C/ObjC 探针（非仓库代码）调用 `RegisterEventHotKey` / `InstallEventHandler` / `CGEventPost`；用另一个进程模拟"其他应用"。测试进程 `AXIsProcessTrusted=1`（父进程已被授权，因此无法在此环境反向验证"未授权时 Carbon 是否可用"，但 Carbon 不需要辅助功能是已知 API 语义）。

| 验证项 | 实测结果 | 对设计的影响 |
| --- | --- | --- |
| 注册常规全局组合（⌘⇧F、⌃⇧F、⌥⌘Space、⌘⌃F 等） | 全部 `status=0` | 可用；无授权弹窗/无其他依赖 |
| 进程无可见窗口、非前台（NSApplicationActivationPolicyAccessory）时能否收到热键 | 合成 ⌘⇧F 事件后 handler 输出 `FIRED id=1` | 后台/隐藏态可触发，符合全局热键预期；handler 需跑在 NSApplication 事件循环上（Tauri 满足） |
| 裸 CLI 仅 `CFRunLoopRunInMode` 监听 | 未收到 `FIRED`（`CFRunLoopRunInMode` 不派发 Carbon app target 事件） | 实现不依赖独立线程 runloop；用插件在主应用事件循环上注册；写单测时别用裸 runloop 模拟 |
| 同进程重复注册同一组合 | 第一次 `0`，第二次 `-9878`（`eventHotKeyExistsErr`） | 同进程重复可检测，可归类 `conflict` |
| **跨进程**重复注册同一组合（A 进程持有时 B 进程注册） | **B 仍返回 `status=0`，一次按键 A、B 都收到 `FIRED`** | **macOS 无法靠注册返回值发现其他应用占用，也无法独占**；设置时拦截只能是静态规则 + 系统保留枚举 + **按一下测试**（§5.2），UI 必须提示可能与其他应用同触发 |
| 系统保留组合（⌘Space、⌘Tab、⌘⇧3、⌘Q、⌥⌘Esc、⌘H、⌃Space）注册 | **全部返回 `status=0`** | 系统保留组合**不会**被 `RegisterEventHotKey` 拒绝；必须在注册前用静态表/`CopySymbolicHotKeys` 拦截；若都漏掉，按一下测试会因系统吞键收不到事件而超时拦截 |
| `CopySymbolicHotKeys` 枚举系统符号热键 | `status=0`，返回 228 条 `{code, modifiers, enabled}`；命中 ⌘Space(code 49, mods 0x100, en=1)、⌘⇧3(code 20, mods 0x300, en=1)、⌥⌘Esc(code 53, mods 0x900, en=1)、⌘Tab(code 48, mods 0x100, en=1) 等；部分条目含 0x20000 等高位的未文档化 modifier 标志；头文件写 `enabled` 为 CFBoolean 但实测取到 CFNumber | 可作为 macOS 动态系统保留检测来源，按 §5.3 的兼容策略实现（仅作 best-effort 补充 + 静态表兜底；低位 Carbon 修饰键白名单 + CFBoolean/CFNumber 双兼容 + 主线程低频调用） |
| 当前键盘布局 | ABC | 物理键码映射在 US 布局成立；其他布局未做切换验证（不擅自改用户输入法），仍按 §1#4 存 `code` |

结论：macOS 侧可安全采用"插件 + Carbon 热键 + Rust 协调器 + 按一下验证"路径；**原稿"注册失败可检测跨应用冲突"的假设在 macOS 上不成立**，已改为分层规则（§5）与按一下测试（§5.2）。未验证项：真实 Tauri 插件包行为、真实物理按键路径（用 CGEventPost 合成）、未授权 TCC 状态、媒体键（v1 不支持）、macOS 商店沙箱构建、按一下测试在真实 Tauri 事件循环中的端到端路径。

## 8. 设置页 UI 与交互（Settings → Shortcuts）

1. 顶部"快捷键引导"开关下方新增 **「全局快捷键」** 分区（仅一项，无功能选择器）：
   - 说明文案（系统级生效、应用需保持运行/托盘常驻、默认无全局快捷键、macOS 提示可能与其他应用同触发且需按一下验证、Wayland 不支持说明）；
   - 初始空态："未设置全局快捷键" + `录制全局快捷键` 按钮（直接进入录制，目标固定为搜索面板）；
   - 条目：功能名（搜索面板，`t(labelKey)`）+ `kbd` 组合键 + 状态徽标（生效中 / 验证中 / 被占用 / 系统保留 / 不可用 / 平台不支持 / 注册失败）+ 启用开关 + 更换组合键 / 删除 / macOS 上"测试"；
   - 录制/添加流程：录制组合键 → 实时静态校验（冲突立即在录制条内提示，不提交）→ 通过后提交事务 `global_shortcuts_set` → `rejected` 弹出拦截提示且不保存、保持录制；`verificationRequired` 弹出验证层（显示组合键、15 秒倒计时、取消按钮、文案提示观察是否同时触发其他应用）→ `verified` 更新条目并显示生效中；超时提示"未检测到按键，可能已被占用，未保存"并保持录制；`applied` 直接加入并显示状态；
   - 验证层期间快捷键按下被后端吞为验证事件，不会打开搜索面板；取消/关闭验证层调用 `global_shortcuts_cancel_verification`；
   - 存在启动期 `conflict/error` 条目时显示重试（`global_shortcuts_retry`）与更换入口。
2. 动作行内（仅 `globalCapable` 的搜索动作行）：
   - 来自全局列表或已开启全局的 chord 在 `kbd` 旁显示地球徽标；
   - 点击「添加」进入录制时显示 `注册为系统全局快捷键` 开关（**默认关**；平台不支持时置灰说明原因，Wayland 显示降级原因）；录制成功后开关为开则走 5.2 提交流程（含 macOS 验证层），被拦截时保持录制并提示，该 chord 不加入任何绑定；
   - 替换已有全局 chord 时同样走事务提交，新 chord 冲突/验证失败则保留旧绑定。
3. 响应式：`globalShortcutsVersion` 驱动设置页/徽标；监听 `global-shortcuts://status` 与 `global-shortcuts://verification` 更新状态。
4. i18n：新增 `shortcuts.global.*`（title/meta/empty/add/addHint/record/paused/globalToggle/statusActive/statusVerifying/statusConflict/statusInvalid/statusUnsupported/statusError/retry/changeChord/remove/enable/globalBadge/verifyTitle/verifyHint/verifyCountdown/verifyCancel/verifySuccess/verifyTimeout/errModifierRequired/errDuplicateGlobal/errConflict/errKeyUnsupported/errSystemReserved/errOccupied/errNotCapable/rejectedNotSaved/warnAltGr/unsupportedPlatform/macosSharedWarning/windowMustStayRunning/test），6 个 locale 同步（`test:i18n`）。

## 9. 已确认决策与遗留项

已确认（v3 落入设计）：

1. **仅搜索面板允许设为全局**（`discovery.globalSearch`），其余动作不开放；v1 同一动作仅一条全局绑定。
2. **触发时先检查前台，不在前台先激活**（§4 触发链路、§6 平台差异）；前台时直接打开搜索面板不重复激活。
3. **macOS 采用按一下测试**作为设置时校验（§5.2）：超时/取消回滚不落盘；对已生效条目提供"测试"。Windows/X11 仍靠注册失败拦截，不增加按键步骤。
4. **允许 `CopySymbolicHotKeys` 但按 §5.3 兼容策略**：best-effort 动态补充、静态表兜底、异常静默回退、主线程低频调用、CFBoolean/CFNumber 双兼容、高位 modifier 过滤、纯解析单测。
5. **Wayland v1 只降级、portal 留 v2**（§6.1，已确认）：Wayland 会话返回 `unsupported`，现有配置保留不注册，搜索仍走应用内；portal 的异步授权/改键流程排入 v2。

仍待实施阶段验证：

1. macOS 商店/沙箱构建（storeBuild）下 `RegisterEventHotKey` 与按一下测试的实机表现，需实施阶段真机验证。
2. 真实 Tauri 插件包与物理按键的端到端表现（本机验证用独立探针 + 合成事件，未跑真实插件）。

## 10. 测试与门禁（按 ADR 0025）

- **FE 纯核心**（`scripts/global-shortcut-checks.ts` + `scripts/check-global-shortcuts.mjs`，`package.json` 加 `test:global-shortcuts` 并接入 `npm test` 链 + 更新 `docs/external-behavior-baseline-coverage.md`）：
  - 三平台修饰键对调/`code` 映射/保留键表/静态冲突矩阵/有效绑定合成与去重/重置语义/默认空文档/只接受 `discovery.globalSearch`；
  - 事务提交前端编排（纯函数）：`rejected` 不更新配置、不关录制、显示拦截提示；`verificationRequired` 进入验证态、不更新已保存配置、`verified` 才更新；`timeout/cancelled` 恢复旧配置并提示；
  - 静态门禁：FE↔BE 命令与事件名一致（`global_shortcuts_get/set/cancel_verification/set_suspended/retry`、`global_shortcut_system_reserved`、`global-shortcuts://triggered`、`global-shortcuts://verification`、`global-shortcuts://status`）；`lib.rs` 注册插件且 capabilities 未授予 `global-shortcut:allow-*`；Settings 页存在全局空态/分区/录制开关/验证层；仅 `discovery.globalSearch` 标 `globalCapable`；录制开始/结束调用 suspend；没有默认全局种子数据；i18n 6 locale 键齐。
- **Rust cargo 测试**（`shortcuts::global::tests`，不依赖真实 OS）：
  - `global-shortcuts.json` sanitize/去重/上限 1/非搜索 actionId 丢弃/**默认空文档**；`reconcile` 与 `apply_document` 用 `FakeBackend` 覆盖：新增成功落盘、新增失败回滚且不写盘、替换失败恢复旧注册、删除/禁用、部分失败、暂停与恢复、重复 reconcile 幂等；
  - 验证状态机用 `FakeBackend` + 可控时钟：`verificationRequired` 不落盘、验证按键命中只提交不触发动作、超时回滚、取消回滚、超时与取消竞态不误回滚新事务、已生效条目的重测不改文档；
  - `plan_trigger(foreground, visible)` 决策表；`accelerator_for` 三平台映射；`classify_backend_error`；前台适配的平台判定只在必要的 `#[cfg]` 边界，逻辑用纯枚举输入测试；
  - `CopySymbolicHotKeys` 数据解析纯函数：228 条快照 fixture，覆盖 CFBoolean/CFNumber enabled、高位 modifier 过滤、未知 keycode 忽略、禁用条目忽略、错误/空结果 → 返回 None 走静态兜底。
- **手动验证清单**（真机，不进门禁）：应用隐藏到托盘/最小化/后台时按全局键 → 激活到前台并打开搜索面板、输入框可输入；应用已在前台时按全局键 → 不闪烁不重复 raise、直接打开搜索面板；Windows 上用另一程序占同一组合键 → 设置时被拦截不保存 / 启动时标冲突；macOS 给新组合按一下验证通过才落盘、不按 15 秒超时回滚、与另一应用共用时双方触发并显示提示文案；录制时按已注册全局键能被录到（暂停生效）；重启恢复；休眠唤醒自愈；Wayland 环境降级 UI 与不注册。
- 不新增未确认的 E2E / 真实网络测试；不依赖裸 runloop 测试 Carbon（§7 已证实不可行）。
