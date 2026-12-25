// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";

const dataset: Record<string, string | undefined> = {};
const style: { colorScheme?: string } = {};

(globalThis as {
  document: { documentElement: { dataset: typeof dataset; style: typeof style } };
}).document = {
  documentElement: {
    dataset,
    style,
  },
};

const { applyUiChrome, getUiTheme, getListDensity, onListDensityChange } = await import(
  "../src/state/uiChrome.ts"
);

applyUiChrome("light", "standard");
assert.equal(dataset.theme, "light");
assert.equal(style.colorScheme, "light");
assert.equal(dataset.listDensity, undefined);
assert.equal(getUiTheme(), "light");
assert.equal(getListDensity(), "standard");

applyUiChrome("dark", "compact");
assert.equal(dataset.theme, "dark");
assert.equal(style.colorScheme, "dark");
assert.equal(dataset.listDensity, "compact");
assert.equal(getListDensity(), "compact");

applyUiChrome("system", "standard");
assert.equal(dataset.theme, undefined);
assert.equal(style.colorScheme, "");
assert.equal(dataset.listDensity, undefined);
assert.equal(getUiTheme(), "system");

// 密度变化通知：仅 standard ↔ compact 真变化时触发；同值/仅主题变化不触发；
// 注销后不再触发。列表视图据此在 CSS 行高骤缩后重测几何与回读 clamp 后 scrollTop。
{
  let notifications = 0;
  const stop = onListDensityChange(() => {
    notifications += 1;
  });
  applyUiChrome("light", "standard");
  applyUiChrome("dark", "standard");
  assert.equal(notifications, 0, "same density / theme-only change must not notify");
  applyUiChrome("dark", "compact");
  assert.equal(notifications, 1, "density change must notify");
  applyUiChrome("dark", "compact");
  assert.equal(notifications, 1, "re-applying same density must not notify");
  applyUiChrome("system", "standard");
  assert.equal(notifications, 2, "density change back must notify");
  stop();
  applyUiChrome("system", "compact");
  applyUiChrome("system", "standard");
  assert.equal(notifications, 2, "unsubscribed listener must not notify");
}

console.log("uiChrome apply checks OK (theme + listDensity → html dataset).");
