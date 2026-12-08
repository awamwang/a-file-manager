# 扩展名称 / 简介由扩展包声明并本地化，全 UI 同源

扩展（Feature Pack / v2 扩展）的「名称」与「简介」此前散落在三处、互不一致：`pack.json` 的 `name`（带 `awam` 前缀的长名）、宿主 i18n 的 `extensions.cap.*.name/desc`（仪表盘卡片）、以及分区 `labelKey` / Webview `titleKey`（菜单与页面标题，如 `nav.knowledge`、`extensions.sections.resourceGateway`）。同一个扩展在不同界面显示成「awam 资源网关 / 资源网关 / Resource Gateway」等不一致文案。本 ADR 把名称 / 简介的**声明权交回扩展包**，并让所有界面同源。

**Status**: accepted

## Decision

- `pack.json` 新增字段，成为名称 / 简介的唯一声明源：
  - `name`：规范显示名（去掉 `awam` 前缀的短名，如「资源网关」「知识库」「工具运行时」「Ditto」）。
  - `nameI18n`：`{ "zh-CN" | "zh-TW" | "en" | "de" | "fr" | "ja": string }` 本地化名称映射，缺省语言回退 `name`。
  - `summary`：面向用户的简短简介（卡片副标题 / 列表描述）；`description` 保留为技术说明，二者分离。
  - `summaryI18n`：`summary` 的本地化映射。
- `scripts/gen-extension-catalog.mjs` 从四个官方 `pack.json` 生成 `src/components/extensions/officialPacks.ts`（committed 生成物），导出 `officialName(packId, locale)` / `officialSummary(packId, locale)` / `officialOrder(packId)` 与 `OFFICIAL_PACKS`。
- 四个显示面**全部**经该 catalog 按 `packId` 解析名称 / 简介 / 顺序：仪表盘卡片、扩展页左侧分区菜单、Webview 页面标题、扩展包列表行。第三方（未登记）扩展回退到其清单 `name` / 分区 `labelKey` / Webview `titleKey`，机制不变。
- 退役宿主 i18n 的 `extensions.cap.*.name/desc` 键（六语言一并移除），避免「宿主一处、包一处」两套真相。分区 `labelKey` / Webview `titleKey` 字段保留为第三方通用机制，对官方扩展不再是显示来源。

## Why a generated catalog (not runtime manifest lookup)

仪表盘要展示**未安装**的能力（`absent`），运行时「已安装」清单（`%APPDATA%\feature-packs`）此时不存在；`dev:pack-ui` 也只同步 UI bundle、不更新已安装 manifest。故名称 / 顺序不能只靠运行时清单——用**构建期从 `pack.json` 生成的 catalog** 作单一来源，既覆盖未安装态、又对任意已安装版本一致，且与顺序同源（见 ADR-0023）。

## Considered Options

- 名称只声明一个字符串、不做本地化：与仓库六语言 + `check-i18n` 门禁冲突，否决。
- 分区 / Webview 仍各自声明 `labelKey` / `titleKey`、宿主 locale 持有翻译：仍是「宿主一处、包一处」，未真正同源，否决。
- 运行时从已安装清单解析名称：无法覆盖未安装能力、且受已安装版本滞后影响，否决。
- `pack.json` 声明本地化映射 + 构建期生成 catalog + 全 UI 同源：采纳。

## Consequences

- 新增门禁 `scripts/check-extension-catalog.mjs`（生成物新鲜度、四包声明六语言、四面经 catalog 取名、退役键已移除）与更新 `scripts/check-extension-order.mjs`（顺序源改为 catalog），均接入 `npm test` 链。
- 官方扩展改名 / 改简介只改 `pack.json`，重跑 `node scripts/gen-extension-catalog.mjs`；门禁保证不漂移。
- 仪表盘名称 / 简介文案取自原 `extensions.cap.*`，显示无回退；`description`（技术长文）不再出现在卡片上。
