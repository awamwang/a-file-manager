// SPDX-License-Identifier: GPL-3.0-or-later
// User-approved E2E coverage (ADR 0025 revision 2026-12-18 / ADR 0046 Quick Tools):
//   - Flatten folder via 快捷工具 panel: confirm preview, conflict "Keep both" =
//     父目录_原名, empty dirs removed, Ctrl+Z restores original levels + names.
//   - Flatten depth limit + 拼原路径 + preview rescan.
//   - Merge files into folders: prefix groups, existing-folder hint + merge-in,
//     strip prefix, new folder, Ctrl+Z restore + created folder removal.
//   - Merge dialog edit: cancel group disables confirm, rename target folder.
//   - Empty prefix state, toolbar disabled without selection, right-click submenu,
//     Command Panel Quick Tools group.
// Runs the real Vue app against webdemo mocks + in-memory vfs (fresh per test).
import type { Page } from "@playwright/test";
import { test, expect, openDemo } from "./fixtures";

const ROW = ".fluent-list-row[data-entry-path]";
const ROOT = "G:\\QuickToolsDemo";
const FLATTEN_DIR = `${ROOT}\\拆解Demo`;
const DEPTH_DIR = `${ROOT}\\深度Demo`;
const MERGE_DIR = `${ROOT}\\合并Demo`;

async function openEnglishDemo(page: Page) {
  await openDemo(page, "/demo/?lang=en");
  await expect(page.locator(ROW).first()).toBeVisible();
}

function pathRow(page: Page, path: string) {
  return page.locator(`${ROW}[data-entry-path=${JSON.stringify(path)}]`);
}

async function gotoDir(page: Page, dir: string, expectedEntryPath: string) {
  await page.keyboard.press("Control+l");
  const input = page.locator("#address-input");
  await input.waitFor({ state: "visible" });
  await input.fill(dir);
  await input.press("Enter");
  await expect(pathRow(page, expectedEntryPath)).toBeVisible();
}

async function selectPath(page: Page, path: string) {
  const row = pathRow(page, path);
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveClass(/row--selected/);
}

async function openQuickTools(page: Page) {
  await page.locator("#navigator-drill-menu .places-trigger").click();
  await expect(page.locator("#quick-tool-flatten")).toBeVisible();
}

test("flatten folder · conflict keep-both uses parent_file name and Ctrl+Z restores the tree", async ({ page, logs }) => {
  await openEnglishDemo(page);
  await gotoDir(page, ROOT, `${ROOT}\\拆解Demo`);
  await selectPath(page, FLATTEN_DIR);
  await openQuickTools(page);
  await expect(page.locator("#quick-tool-flatten")).toBeEnabled();
  await expect(page.locator("#quick-tool-merge")).toBeDisabled();
  await page.locator("#quick-tool-flatten").click();

  const dialog = page.locator("#afm-flatten-dialog");
  await expect(dialog).toBeVisible();
  // 4 candidate files across both subfolders; 第二层 + 第一层 + 另一层 empty out.
  await expect(dialog).toContainText("Will move 4 file(s) and remove 3 empty folder(s)");
  await page.locator("#afm-flatten-dialog-ok").click();

  // 另一层\同名.txt (sorted first) lands as 同名.txt; 第一层\同名.txt collides →
  // 保留两者 = 直接父目录名_原名.
  const conflict = page.locator(".conflict-dialog");
  await expect(conflict).toBeVisible();
  await expect(conflict.locator(".conflict-message")).toContainText("同名.txt");
  await conflict.getByRole("button", { name: "Keep both" }).click();
  await expect(conflict).toBeHidden();

  await gotoDir(page, FLATTEN_DIR, `${FLATTEN_DIR}\\根层说明.txt`);
  await expect(pathRow(page, `${FLATTEN_DIR}\\报告.txt`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\计划.txt`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\同名.txt`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\第一层_同名.txt`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\根层说明.txt`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\第一层`)).toHaveCount(0);
  await expect(pathRow(page, `${FLATTEN_DIR}\\另一层`)).toHaveCount(0);

  // System undo restores from the recorded original paths (levels + names).
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${FLATTEN_DIR}\\报告.txt`)).toHaveCount(0);
  await expect(pathRow(page, `${FLATTEN_DIR}\\第一层_同名.txt`)).toHaveCount(0);
  await expect(pathRow(page, `${FLATTEN_DIR}\\第一层`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\另一层`)).toBeVisible();
  await expect(pathRow(page, `${FLATTEN_DIR}\\根层说明.txt`)).toBeVisible();
  await gotoDir(page, `${FLATTEN_DIR}\\第一层\\第二层`, `${FLATTEN_DIR}\\第一层\\第二层\\计划.txt`);
  await gotoDir(page, `${FLATTEN_DIR}\\另一层`, `${FLATTEN_DIR}\\另一层\\同名.txt`);

  expect(logs.pageErrors, `page errors: ${logs.pageErrors.join("\n")}`).toEqual([]);
});

test("flatten folder · depth limit rescans the preview and 拼原路径 renames moved files", async ({ page }) => {
  await openEnglishDemo(page);
  await gotoDir(page, ROOT, `${ROOT}\\深度Demo`);
  await selectPath(page, DEPTH_DIR);
  await openQuickTools(page);
  await page.locator("#quick-tool-flatten").click();

  const dialog = page.locator("#afm-flatten-dialog");
  await expect(dialog).toContainText("Will move 2 file(s) and remove 2 empty folder(s)");

  // 拼原路径 (persisted preference) + depth limit 1 → only 一层\文件1.txt moves.
  await dialog.locator(".quick-dialog-check input[type=checkbox]").check();
  const depth = page.locator("#afm-flatten-depth");
  await depth.fill("1");
  await expect(dialog).toContainText("Will move 1 file(s) and remove 0 empty folder(s)");

  await page.locator("#afm-flatten-dialog-ok").click();
  await expect(dialog).toBeHidden();
  await gotoDir(page, DEPTH_DIR, `${DEPTH_DIR}\\顶层.txt`);
  await expect(pathRow(page, `${DEPTH_DIR}\\一层_文件1.txt`)).toBeVisible();
  await expect(pathRow(page, `${DEPTH_DIR}\\顶层.txt`)).toBeVisible();
  // 一层 still holds 深层\文件2.txt (out of scope → untouched).
  await expect(pathRow(page, `${DEPTH_DIR}\\一层`)).toBeVisible();
  await gotoDir(page, `${DEPTH_DIR}\\一层\\深层`, `${DEPTH_DIR}\\一层\\深层\\文件2.txt`);

  // Undo puts 文件1.txt back under 一层 with its original name.
  await gotoDir(page, DEPTH_DIR, `${DEPTH_DIR}\\一层_文件1.txt`);
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${DEPTH_DIR}\\一层_文件1.txt`)).toHaveCount(0);
  await gotoDir(page, `${DEPTH_DIR}\\一层`, `${DEPTH_DIR}\\一层\\文件1.txt`);
});

test("merge files into folders · prefix groups, existing-folder hint, strip prefix and Ctrl+Z", async ({ page, logs }) => {
  await openEnglishDemo(page);
  await gotoDir(page, MERGE_DIR, `${MERGE_DIR}\\readme.md`);

  await selectPath(page, `${MERGE_DIR}\\项目A_需求.docx`);
  await pathRow(page, `${MERGE_DIR}\\项目A_设计.pptx`).click({ modifiers: ["Control"] });
  await pathRow(page, `${MERGE_DIR}\\项目B_报价.xlsx`).click({ modifiers: ["Control"] });
  await pathRow(page, `${MERGE_DIR}\\项目B_合同.pdf`).click({ modifiers: ["Control"] });
  await openQuickTools(page);
  await expect(page.locator("#quick-tool-merge")).toBeEnabled();
  await page.locator("#quick-tool-merge").click();

  const dialog = page.locator("#afm-merge-dialog");
  await expect(dialog).toBeVisible();
  const groups = dialog.locator(".merge-group");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).locator(".merge-group-input")).toHaveValue("项目A");
  await expect(groups.nth(1).locator(".merge-group-input")).toHaveValue("项目B");
  // Existing folder 项目A → hint; 项目B is new.
  await expect(groups.nth(0)).toContainText("Will merge into existing folder “项目A”");
  await expect(groups.nth(1)).not.toContainText("Will merge into existing folder");
  // Strip prefix preview: 项目A_需求.docx → 需求.docx
  await expect(groups.nth(0)).toContainText("项目A_需求.docx → 需求.docx");
  await expect(page.locator("#afm-merge-strip-prefix")).toBeChecked();

  await page.locator("#afm-merge-dialog-ok").click();
  await expect(dialog).toBeHidden();

  await expect(pathRow(page, `${MERGE_DIR}\\项目A_需求.docx`)).toHaveCount(0);
  await expect(pathRow(page, `${MERGE_DIR}\\项目B_报价.xlsx`)).toHaveCount(0);
  await expect(pathRow(page, `${MERGE_DIR}\\readme.md`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目A`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目B`)).toBeVisible();

  await gotoDir(page, `${MERGE_DIR}\\项目A`, `${MERGE_DIR}\\项目A\\需求.docx`);
  await expect(pathRow(page, `${MERGE_DIR}\\项目A\\设计.pptx`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目A\\已有文件.txt`)).toBeVisible();
  await gotoDir(page, `${MERGE_DIR}\\项目B`, `${MERGE_DIR}\\项目B\\报价.xlsx`);
  await expect(pathRow(page, `${MERGE_DIR}\\项目B\\合同.pdf`)).toBeVisible();

  // Undo the whole merge: originals back with prefix names, created 项目B removed,
  // pre-existing 项目A (and its 已有文件.txt) kept.
  await gotoDir(page, MERGE_DIR, `${MERGE_DIR}\\readme.md`);
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${MERGE_DIR}\\项目B`)).toHaveCount(0);
  await expect(pathRow(page, `${MERGE_DIR}\\项目A`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目A_需求.docx`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目A_设计.pptx`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目B_报价.xlsx`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目B_合同.pdf`)).toBeVisible();
  await gotoDir(page, `${MERGE_DIR}\\项目A`, `${MERGE_DIR}\\项目A\\已有文件.txt`);
  await expect(pathRow(page, `${MERGE_DIR}\\项目A\\需求.docx`)).toHaveCount(0);

  expect(logs.pageErrors, `page errors: ${logs.pageErrors.join("\n")}`).toEqual([]);
});

test("merge dialog · cancelling a group disables confirm, renamed folder receives the files", async ({ page }) => {
  await openEnglishDemo(page);
  await gotoDir(page, MERGE_DIR, `${MERGE_DIR}\\readme.md`);
  await selectPath(page, `${MERGE_DIR}\\项目B_报价.xlsx`);
  await pathRow(page, `${MERGE_DIR}\\项目B_合同.pdf`).click({ modifiers: ["Control"] });
  await openQuickTools(page);
  await page.locator("#quick-tool-merge").click();

  const dialog = page.locator("#afm-merge-dialog");
  const group = dialog.locator(".merge-group");
  await expect(group).toHaveCount(1);
  const confirm = page.locator("#afm-merge-dialog-ok");
  await expect(confirm).toBeEnabled();

  const cancelGroup = group.locator(".quick-dialog-check input[type=checkbox]");
  await expect(page.locator("#afm-merge-strip-prefix")).toBeChecked();
  await cancelGroup.check();
  await expect(confirm).toBeDisabled();
  await cancelGroup.uncheck();
  await expect(confirm).toBeEnabled();
  await expect(page.locator("#afm-merge-strip-prefix")).toBeChecked();

  await group.locator(".merge-group-input").fill("B组");
  await expect(group).toContainText("→ folder “B组”");
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(pathRow(page, `${MERGE_DIR}\\B组`)).toBeVisible();
  await expect(pathRow(page, `${MERGE_DIR}\\项目B_报价.xlsx`)).toHaveCount(0);
  await gotoDir(page, `${MERGE_DIR}\\B组`, `${MERGE_DIR}\\B组\\报价.xlsx`);
  await expect(pathRow(page, `${MERGE_DIR}\\B组\\合同.pdf`)).toBeVisible();
});

test("quick tools entry · empty prefix state, disabled without selection, context submenu and Command Panel group", async ({ page }) => {
  await openEnglishDemo(page);
  await gotoDir(page, ROOT, `${ROOT}\\拆解Demo`);

  // No selection → both sub-tools disabled in the toolbar panel.
  await openQuickTools(page);
  await expect(page.locator("#quick-tool-flatten")).toBeDisabled();
  await expect(page.locator("#quick-tool-merge")).toBeDisabled();
  await page.locator("#navigator-drill-menu .places-trigger").click();

  // Two entries without a shared common prefix → merge dialog opens in the empty state.
  await selectPath(page, `${ROOT}\\拆解Demo`);
  await pathRow(page, `${ROOT}\\合并Demo`).click({ modifiers: ["Control"] });
  await openQuickTools(page);
  await expect(page.locator("#quick-tool-merge")).toBeEnabled();
  await page.locator("#quick-tool-merge").click();
  const dialog = page.locator("#afm-merge-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#afm-merge-empty")).toContainText("No groupable common prefixes found");
  await expect(page.locator("#afm-merge-dialog-ok")).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  // Right-click → Quick Tools submenu.
  await page.locator(`${ROW}[data-entry-path=${JSON.stringify(`${ROOT}\\拆解Demo`)}]`).click({ button: "right" });
  const ctx = page.locator(".ctx");
  await expect(ctx).toBeVisible();
  await ctx.locator(".ctx-item", { hasText: "Quick Tools" }).click();
  await expect(page.locator(".ctx-item", { hasText: "Flatten folder…" })).toBeVisible();
  await expect(page.locator(".ctx-item", { hasText: "Merge files into folders…" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Command Panel lists the Quick Tools group with the two sub-tools.
  await page.keyboard.press("Control+Shift+p");
  const panel = page.locator(".cmd-panel");
  await expect(panel).toBeVisible();
  await page.locator("#command-panel-input").fill("Quick Tools");
  await expect(panel.locator(".cmd-item-title", { hasText: "Quick Tools: Flatten folder…" })).toBeVisible();
  await expect(panel.locator(".cmd-item-title", { hasText: "Quick Tools: Merge files into folders…" })).toBeVisible();
  await page.keyboard.press("Escape");
});
