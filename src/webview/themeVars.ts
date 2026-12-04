// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0037 — 采集 `--fluent-*` 设计变量的当前取值，下发给扩展页面。
 *
 * 扩展页面是独立 document，宿主样式表不生效。把变量值抄过去，页面里的
 * `var(--fluent-color-text-primary)` 才能和宿主同观感（含深浅色主题）。
 * 变量名从样式表规则里收集（而不是硬编码清单），新增 token 不需要同步这里。
 */
const PREFIX = "--fluent-";

function collectNames(rules: CSSRuleList, into: Set<string>): void {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      const { style } = rule;
      for (let i = 0; i < style.length; i += 1) {
        const name = style.item(i);
        if (name.startsWith(PREFIX)) into.add(name);
      }
      continue;
    }
    // @media / @supports / @layer 等分组规则里也可能定义变量。
    const nested = (rule as CSSGroupingRule).cssRules;
    if (nested) collectNames(nested, into);
  }
}

/** 当前生效的 `--fluent-*` 变量表（值取自 computed style，已解析主题）。 */
export function collectFluentVars(): Record<string, string> {
  const names = new Set<string>();
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      collectNames(sheet.cssRules, names);
    } catch {
      // 跨源样式表读不到规则；宿主样式都是同源，跳过即可。
    }
  }
  const computed = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = computed.getPropertyValue(name).trim();
    if (value) out[name] = value;
  }
  return out;
}

/** 当前实际呈现的深浅色（`system` 时看媒体查询）。 */
export function currentTheme(): "light" | "dark" {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
