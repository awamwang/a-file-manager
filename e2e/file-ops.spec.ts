// SPDX-License-Identifier: GPL-3.0-or-later
// User-approved E2E coverage (ADR 0025 revision 2026-12-18) for the UI chains
// the offline layers cannot execute — run via `npm run e2e`, never `npm test`:
//   - LC-006/007/008 per-item transfer failure dialog (Retry / Skip / Abort)
//   - R8 consecutive Ctrl+Z over a mixed copy → rename → move sequence
//   - paste self/conflict decision branch (Keep both / Skip / Replace)
// The harness runs the real Vue app against webdemo mocks + an in-memory vfs;
// one-shot backend outcomes are injected through `window.__AFM_E2E_FAULTS__`
// (see webdemo/mocks/vfs.ts).
import type { Page } from "@playwright/test";
import { test, expect, openDemo } from "./fixtures";

const ROW = ".fluent-list-row[data-entry-path]";
const SRC = "C:\\Users\\demo\\Documents\\收件箱";
const DEST_2025 = "C:\\Users\\demo\\Documents\\归档\\2025";
const DEST_2024 = "C:\\Users\\demo\\Documents\\归档\\2024";

type Fault = { cmd: string; skip?: number; result?: unknown; throws?: unknown };

async function openEnglishDemo(page: Page, faults: Fault[] = []) {
  await page.addInitScript((seeded) => {
    (window as unknown as { __AFM_E2E_FAULTS__?: unknown[] }).__AFM_E2E_FAULTS__ = seeded;
  }, faults);
  await openDemo(page, "/demo/?lang=en");
  await expect(page.locator(ROW).first()).toBeVisible();
}

/** Exact row by full path (avoids same-named entries elsewhere in the chrome). */
function pathRow(page: Page, path: string) {
  return page.locator(`${ROW}[data-entry-path=${JSON.stringify(path)}]`);
}

/** Navigate through the shell address bar (Ctrl+L → edit mode → submit). */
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

const inUseFailure = () => ({
  ok: false,
  paths: [],
  error: "file in use",
  errorCode: null,
  errorClass: "in-use",
});

test("per-item failure · Retry retries the failed copy and completes", async ({ page }) => {
  await openEnglishDemo(page, [{ cmd: "file_ops_copy", result: inUseFailure() }]);
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await selectPath(page, `${SRC}\\发票.pdf`);
  await page.keyboard.press("Control+c");
  await gotoDir(page, DEST_2025, `${DEST_2025}\\复盘.md`);
  await page.keyboard.press("Control+v");

  const dialog = page.locator(".transfer-error-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".transfer-error-message")).toContainText("发票.pdf");
  await page.locator("#afm-transfer-error-retry").click();
  await expect(dialog).toBeHidden();
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toBeVisible();
});

test("per-item failure · Skip leaves the failed item and copies the rest", async ({ page }) => {
  await openEnglishDemo(page, [{ cmd: "file_ops_copy", result: inUseFailure() }]);
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await selectPath(page, `${SRC}\\发票.pdf`);
  await pathRow(page, `${SRC}\\说明.md`).click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+c");
  await gotoDir(page, DEST_2025, `${DEST_2025}\\复盘.md`);
  await page.keyboard.press("Control+v");

  const dialog = page.locator(".transfer-error-dialog");
  await expect(dialog).toBeVisible();
  const message = (await dialog.locator(".transfer-error-message").innerText()).trim();
  const skipped = /["“]([^"”]+)["”]/.exec(message)?.[1] ?? "";
  expect(skipped, `failed item name in dialog message: ${message}`).toBeTruthy();

  await dialog.getByRole("button", { name: "Skip" }).click();
  await expect(dialog).toBeHidden();
  const other = skipped === "发票.pdf" ? "说明.md" : "发票.pdf";
  await expect(pathRow(page, `${DEST_2025}\\${other}`)).toBeVisible();
  await expect(pathRow(page, `${DEST_2025}\\${skipped}`)).toHaveCount(0);
});

test("per-item failure · Abort rolls back completed copies and stays out of undo", async ({ page }) => {
  // Let the first copy succeed, fail the second one.
  await openEnglishDemo(page, [{ cmd: "file_ops_copy", skip: 1, result: inUseFailure() }]);
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await selectPath(page, `${SRC}\\发票.pdf`);
  await pathRow(page, `${SRC}\\说明.md`).click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+c");
  await gotoDir(page, DEST_2025, `${DEST_2025}\\复盘.md`);
  await page.keyboard.press("Control+v");

  const dialog = page.locator(".transfer-error-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Abort" }).click();
  await expect(dialog).toBeHidden();

  // Refresh from the mock backend: LC-005 rollback removed the first copy too.
  await page.keyboard.press("F5");
  await expect(pathRow(page, `${DEST_2025}\\复盘.md`)).toBeVisible();
  await expect(pathRow(page, `${DEST_2025}\\说明.md`)).toHaveCount(0);
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toHaveCount(0);

  // UN-009: abort rollback removed the copies, so Ctrl+Z has nothing left from this batch.
  await page.keyboard.press("Control+z");
  await page.keyboard.press("F5");
  await expect(pathRow(page, `${DEST_2025}\\复盘.md`)).toBeVisible();
  await expect(pathRow(page, `${DEST_2025}\\说明.md`)).toHaveCount(0);
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toHaveCount(0);
});

test("consecutive Ctrl+Z unwinds a mixed copy → rename → move sequence in order", async ({ page }) => {
  await openEnglishDemo(page);

  // Seed one copy undo record in 2025.
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await selectPath(page, `${SRC}\\发票.pdf`);
  await page.keyboard.press("Control+c");
  await gotoDir(page, DEST_2025, `${DEST_2025}\\复盘.md`);
  await page.keyboard.press("Control+v");
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toBeVisible();

  // Record a rename undo.
  await selectPath(page, `${DEST_2025}\\发票.pdf`);
  await page.keyboard.press("F2");
  const renameInput = page.locator(".inline-rename");
  await expect(renameInput).toBeVisible();
  await renameInput.fill("发票-改.pdf");
  await renameInput.press("Enter");
  await expect(pathRow(page, `${DEST_2025}\\发票-改.pdf`)).toBeVisible();

  // Record a move undo (cut → paste into 2024).
  await selectPath(page, `${DEST_2025}\\发票-改.pdf`);
  await page.keyboard.press("Control+x");
  await gotoDir(page, DEST_2024, `${DEST_2024}\\年报.pdf`);
  await page.keyboard.press("Control+v");
  await expect(pathRow(page, `${DEST_2024}\\发票-改.pdf`)).toBeVisible();

  // Ctrl+Z #1 undoes the move: the file returns to 2025.
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${DEST_2024}\\发票-改.pdf`)).toHaveCount(0);
  await gotoDir(page, DEST_2025, `${DEST_2025}\\发票-改.pdf`);

  // Ctrl+Z #2 undoes the rename.
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${DEST_2025}\\发票-改.pdf`)).toHaveCount(0);
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toBeVisible();

  // Ctrl+Z #3 undoes the copy: only the created copy is removed.
  await page.keyboard.press("Control+z");
  await expect(pathRow(page, `${DEST_2025}\\发票.pdf`)).toHaveCount(0);
  await expect(pathRow(page, `${DEST_2025}\\复盘.md`)).toBeVisible();

  // Ctrl+Z #4 is a no-op; the original source stayed intact all along.
  await page.keyboard.press("Control+z");
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await expect(pathRow(page, `${SRC}\\发票.pdf`)).toBeVisible();
});

test("paste onto itself asks keep / skip / replace and honours each choice", async ({ page }) => {
  await openEnglishDemo(page);
  await gotoDir(page, SRC, `${SRC}\\发票.pdf`);
  await selectPath(page, `${SRC}\\发票.pdf`);
  await page.keyboard.press("Control+c");

  // Same-folder copy paste still asks (selfPaste) instead of silently duplicating.
  await page.keyboard.press("Control+v");
  const dialog = page.locator(".conflict-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".conflict-message")).toContainText("发票.pdf");

  // Keep both creates a duplicate.
  await dialog.getByRole("button", { name: "Keep both" }).click();
  await expect(dialog).toBeHidden();
  await expect(pathRow(page, `${SRC}\\发票 - 副本.pdf`)).toBeVisible();
  const invoiceRows = page.locator(`${ROW}[data-entry-path*="发票"]`);
  await expect(invoiceRows).toHaveCount(2);

  // Skip leaves the listing unchanged.
  await page.keyboard.press("Control+v");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Skip" }).click();
  await expect(dialog).toBeHidden();
  await expect(pathRow(page, `${SRC}\\发票.pdf`)).toBeVisible();
  await expect(pathRow(page, `${SRC}\\发票 - 副本.pdf`)).toBeVisible();
  await expect(invoiceRows).toHaveCount(2);

  // Replace overwrites in place — still no extra copy.
  await page.keyboard.press("Control+v");
  await expect(dialog).toBeVisible();
  await dialog.locator("#afm-conflict-replace").click();
  await expect(dialog).toBeHidden();
  await expect(invoiceRows).toHaveCount(2);
});
