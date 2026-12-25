# 可移动卷的生命周期支持

AFM 已能枚举并浏览可移动卷（`platform::volumes()` / `GetDriveTypeW` / `VolumeKind::Removable`、`usbDrive` 图标、`safe_io` 卷根保护与无回收站删除），但缺少设备级生命周期：无热插拔感知、无安全弹出、无设备/卷信息，且 macOS 侧把所有卷硬编码为 `VolumeKind::Fixed`。本 ADR 确立可移动卷的生命周期口径与边界，术语见 [核心概念词汇表](../glossary-core-concepts.md)。

**Status**: accepted

## Context

- 卷枚举与安全删除已在主程序 `platform::` 与 `file_ops/safe_io.rs` 落地，卷集合目前只在启动/首次展开时同步拉取一次。
- `Platform` trait 支持带默认实现的方法（先例 `network_computers`），全局自由函数按 `#[cfg]` 派发；Tauri v2 的 `app.emit` / `listen` 事件机制已在仓内多处使用；已有 `openConfirmDialog` 与 `toast` 组件。
- 领域词汇表此前无设备/卷/驱动器词条，代码混用 `Drive`（盘符展示）、`Volume`（平台中性存储单元）与物理设备。

## Decision

1. **范围**：只做「可移动/外接存储卷」这一族——闪存盘、移动硬盘/SSD、存储卡与读卡器、光驱。MTP 手机/相机、非存储 USB 外设（键鼠/打印机）单列为未来独立议题；网络共享与 rclone 虚拟盘已由 ADR 0026 / 现有机制覆盖，不并入本议题。
2. **核心目标**：补完设备级生命周期——热插拔实时刷新、安全弹出、卷级信息；不把「在导航里可见」当作本次目标（已具备）。
3. **架构落点**：能力放进主程序 `platform::` trait（新增带默认实现的方法 + 自由函数派发），**不**走 Feature Pack / ExtensionHost。理由：它是 Core 文件管理的基础能力，与卷根保护、回收站回退、目录监听强耦合，走扩展会引入跨进程安全边界；主线版与精简版本就共用 Core。
4. **平台范围**：双平台纳入同一 `platform::` 契约，分阶段落地——Windows 先行（`WM_DEVICECHANGE` + `CM_Request_Device_Eject`），macOS 在同一契约下对齐（kqueue 监听 `/Volumes` 挂载点变化 + `diskutil eject`），并修正 macOS 将所有卷硬编码为 `Fixed` 的问题。
5. **热插拔事件模型**：后端注册原生插入/移除监听，卷集合变化时发 `navigator:volumes-changed` 事件；前端 `listen` 后失效 `drivesList` 单飞缓存并重新 `loadDrives()`。不做定时轮询，前端只刷新卷列表，不打断当前浏览或工作组。
6. **弹出的占用与失败语义**：以系统 API 结果为准，被占用或拒绝时把系统错误原因反馈给用户；不主动枚举占用进程、不做强制卸载；AFM 自身打开着该卷的标签/工作组时也不自动关闭。主动占用检测与强制弹出留待二期。
7. **信息展示深度**：只展示卷级信息（卷标、容量/可用空间、文件系统、可移动类型、是否支持回收站）；**不采集** VID/PID/序列号等硬件身份信息，以规避隐私与跨平台复杂度。
8. **UI 入口与确认**：在 `NavigatorGuide` 可移动卷卡片与 `FolderTree` 盘符右键菜单提供「安全弹出」；点击后经 `openConfirmDialog` 二次确认（弹出失败有数据丢失风险），成功后 `toast` 并刷新列表。
9. **术语**：Device（设备）/ Volume（卷）/ 可移动卷 / Drive（驱动器）四个规范词已写入核心概念词汇表；MTP 与纯外设不借用这些词。

## Considered Options

- **走 Feature Pack / ExtensionHost**：否决——基础文件安全能力不应跨进程，且与 `safe_io` 的卷保护割裂。
- **定时轮询 `volumes()` 做 diff**：否决——不如原生事件及时，且引入后台开销；原生监听失败时的降级另行处理，不默认轮询。
- **主动检测占用进程 / 强制弹出 / 自动关闭 AFM 内标签**：否决——一期以系统 API 为准，避免误判与强制卸载带来的数据风险，留待二期。
- **采集 VID/PID/序列号等硬件身份**：否决——一期只需卷级信息，硬件身份涉及隐私与跨 OS 复杂度。

## Consequences

- `Platform` trait 新增弹出/信息相关方法（带默认实现，不破坏既有适配器）；Windows 需启用 `Win32_Devices_*` / SetupAPI 相关 feature 以调用 `CM_Request_Device_Eject`，macOS 通过 kqueue 监听 `/Volumes` 并用 `diskutil eject` 弹出。
- macOS 的 `VolumeKind` 判定从全 `Fixed` 改为区分可移动卷，会影响该平台上依赖卷类型的回收站回退与文案。
- 新增用户可见行为与 Tauri 命令须按 ADR 0025 在本次改动内配套回归基线（后端纯逻辑/可注入 seam 的 cargo 测试 + 静态门禁钉住 FE↔BE 命令名 parity 与事件名）；原生热插拔与真机弹出属实机探针，不进确定性 `npm test`。
- 二期候选：主动占用检测与提示、强制弹出、MTP 设备、硬件身份信息。
