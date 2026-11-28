# 快捷键引导：按住修饰键的原地徽标 + settings 总开关

Status: **Accepted — v1 + v2 landed** — v1: pure core (`src/shortcuts/guideCore.ts`) + hold-reveal controller in AppShell, Ctrl tab badges (cover the close icon), Alt 500ms → work-group menu badges, master switch `power.shortcutGuideEnabled` (settings v21, Shortcuts panel top). v2 highlight state: toolbar anchors (back/forward/up, address crumbs, folder filter, add-tab) show key-name chips resolved per held modifier via `guideHighlightForActionIds`. Gate `test:shortcut-guide` wired into the `npm test` chain; `vue-tsc` + `cargo test settings::` + i18n parity green.

## 背景

快捷键已全量实现且可重映射（`src/shortcuts/registry.ts` + `shortcut-overrides.json`），但用户无法从 UI 上发现"某个键指向哪个目标"。参考资源管理器类软件的修饰键引导（按住 Ctrl 标签显数字、按住 Alt 分组菜单标号）。

## 决策

- **D1 形态 = 原地徽标**，不做独立速查浮层（速查已有 Ctrl+Shift+P 面板承担）。引导的价值是"把键映射到眼前的目标"。
- **D2 第一期范围 = 两个数字家族**：Ctrl+1…9 标签徽标 + Alt+`/0…9 工作组徽标（按住 Alt 自动展开工作组菜单，各组件叠编号，500ms 防误触延迟）。徽标放标签**右侧**，可覆盖关闭图标（工作组菜单项覆盖其快捷键图标位）。高亮态框架（无序号目标只标键名）一次搭好，地址栏/后退/标签操作等第二期填入。选中项目标类不可引导。
- **D3 徽标一律由 effectiveChords 实时推导**，不写死数字：实际生效组合键末位非纯数字 → 隐藏徽标（避免与动态重映射冲突误导）。
- **D4 总开关存 settings.json**：新键 `power.shortcutGuideEnabled`（默认 `true`），schema v20→v21 纯加性迁移；不放进 shortcut-overrides.json（该文件语义是键位覆盖，不混 UI 偏好——与 ADR 0033 把动态路径数据排除出 settings 的理由一致，但此处是单键布尔，无动态 key 问题，留在 settings 正确）。
- **D5 引导不拦截按键**：引导期间按数字照常执行动作；编辑框聚焦时不触发。

## 取舍

- **原地徽标 vs 浮层**：浮层实现简单但只是速查表；徽标需在标签条、工作组菜单两处渲染叠加，且工作组菜单需"按住即展开"的新交互——成本换体验，接受。
- **自动展开菜单 vs 按钮键帽提示**：展开即引导（用户看到编号可直接按）；按钮提示多一步点击。Alt+Tab 松开误触风险由 500ms 延迟 + 松开收起 + 数字即执行兜底。

## Consequences

- 徽标渲染层需订阅 registry 变化（重映射后徽标即时更新/隐藏）。
- "按住修饰键展开菜单"是新的 UI 状态机（hold → delay → open → keyup close → number executes），需独立于既有点击展开逻辑，避免互相污染。
- settings v21 迁移 + 6 locale i18n parity（`test:i18n` 键数×6）+ `settingsFields/settingsUi/glyphs` 三处登记（AGENTS.md gotcha，同 ADR 0033）。
