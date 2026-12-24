# macOS 0.6.0 / 0.6.1 启动崩溃复盘

> 一句话结论：启动时 macOS 发出的 `RunEvent::Reopen` 调用了 `macos_activate_app()`，向 `NSApplication` 发送了**不存在的无参 selector `unhide`**（正确为 `unhide:`），触发 Objective-C `unrecognized selector` 异常跨越 `extern "C"` 边界，导致 `panic in a function that cannot unwind` → `SIGABRT`。0.6.2 修复。

## 影响范围与触发条件

| | 说明 |
|---|---|
| 受影响版本 | 0.6.0、0.6.1（macOS x64 与 arm64 均受影响） |
| 不受影响 | 0.5.0（`macos_activate_app` 于 0.6.0 引入） |
| 触发路径 | 正常启动（Finder 双击 / `open -a`）即可必现；主窗 `visible: false`，macOS 在启动激活时发 `Reopen` → `show_main_window()` |
| 崩溃表现 | `EXC_CRASH / SIGABRT`、`abort() called`、`thread caused non-unwinding panic. aborting.`；无崩溃对话框，进程直接退出 |

## 根因证据

0.6.1 带内嵌符号（`strip = false` + `debug = 1`）的发布包给出的完整栈关键帧：

```
11: core::panicking::panic_cannot_unwind
12: a_file_manager_lib::system_tray::show_main_window
13: a_file_manager_lib::run::{closure#3}::{closure#227}   // RunEvent::Reopen 分支
15: tauri::webview::Webview::on_message
19: wry::wkwebview::class::url_scheme_handler::start_task
44: a_file_manager_lib::run
```

调用链源头在 `src-tauri/src/lib.rs:686`：`RunEvent::Reopen` → `system_tray::show_main_window` → `macos_activate_app()`（`src-tauri/src/shortcuts/global/platform.rs`）。原实现用原始 `msg_send!`：

```rust
let _: () = objc2::msg_send![&*app, unhide];   // ❌ 发送无参 selector `unhide`
```

而 `objc2-app-kit` 生成的 `NSApplication` 绑定是 `#[unsafe(method(unhide:))] pub fn unhide(&self, sender: Option<&AnyObject>)` —— selector 带冒号、需要一个 sender 参数。发错 selector 后 ObjC 抛异常，跨 Rust `extern "C"` 边界无法 unwind，直接 abort。`activateIgnoringOtherApps: true` 本身签名正确。

## 修复

`src-tauri/src/shortcuts/global/platform.rs`（commit `6903bb8`）：改用生成的类型安全绑定，不再手写 `msg_send!`：

```rust
app.unhide(None);
app.activateIgnoringOtherApps(true);
```

`scripts/check-ci-macos.mjs` 新增 7c 门禁断言：必须调用 `app.unhide(None)` 且不得再出现无参 `msg_send![..., unhide]`。

**验证**：本地 `cargo build --release` 后替换进 .app 副本，走 `open -a` 启动（与用户真实路径一致）——进程稳定存活、无崩溃报告；此前同路径对 0.6.1 必崩。`npm run test:ci-macos` 通过。

## 为什么排查绕了弯路（留给下次的线索）

1. **直接执行二进制不复现**：`./A File Manager.app/Contents/MacOS/a-file-manager` 不会走 LaunchServices 的激活路径，不触发 `Reopen`；必须在真实包上用 `open -a` 复现。0.6.0/0.6.1 的失败复现曾误导向「fat LTO / CI rustc 1.100.1 漂移」，两者实为无关变量。
2. **0.6.0 发布包 strip 且无 dSYM**：只能靠字节指纹把裸地址映射回带符号本地构建的函数名；0.6.1 保留 `strip = false` + `debug = 1` 后才拿到 `RUST_BACKTRACE=full` 精确帧，一举定位。

## 同期落地发布链路加固

| 提交 | 改动 | 目的 |
|---|---|---|
| `dc64745` | README/Release notes 补 `brew tap` 前置与 `brew update` 排障；补门禁 | 修正 Homebrew 安装文档 |
| `50e16d6` | `[profile.release]`：`lto = "thin"`、`strip = false`、`debug = 1`；`rust-toolchain.toml` 钉 `1.100.1` | 消除 CI 编译器漂移，保留崩溃符号 |
| `5061de6` | workflow 全部 `dtolnay/rust-toolchain` 显式 `toolchain: 1.100.1` + 门禁 | 修复跨 arch 构建报 `Target x86_64-apple-darwin is not installed` |
| `a75931f` | `build-app-macos` 按 arch 分流 Intel/arm runner；`publish-homebrew-tap` 移 `ubuntu-latest` + 门禁 | 缓解 `macos-latest` 排队超时取消 |
| `6903bb8` | 修正 `unhide:` selector + 门禁 | 本次启动崩溃的真正修复 |

经验：`#[unsafe(method(sel:))]` 生成的绑定优先于手写 `msg_send!`；任何新增 ObjC 消息发送都应走生成方法，避免 selector 拼写/参数个数错误在运行时才以不可 unwind 异常暴露。
