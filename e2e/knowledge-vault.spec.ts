// SPDX-License-Identifier: GPL-3.0-or-later
// User-approved E2E coverage (ADR 0025 revision 2026-12-18) for the invoke-coupled
// knowledge vault unlock flow (ADR 0016/0017): search hit → knowledge doc dialog →
// chip reveal → `unlock_required` confirm dialog → unlock → value revealed → hide.
// Runs via `npm run e2e`, never `npm test`. Backend responses come from the
// webdemo knowledge_service_* mocks in webdemo/mocks/vfs.ts.
import { test, expect, openDemo } from "./fixtures";

test("vault chip prompts for unlock, reveals only after confirming, then hides", async ({ page }) => {
  await openDemo(page, "/demo/?lang=en");
  await expect(page.locator(".fluent-list-row[data-entry-path]").first()).toBeVisible();

  // Open the command panel and search the mocked knowledge note.
  await page.keyboard.press("Control+Shift+p");
  const panel = page.locator(".cmd-panel");
  await expect(panel).toBeVisible();
  await page.locator("#command-panel-input").fill("密钥");
  const hit = page
    .locator(".cmd-item")
    .filter({ has: page.locator(".cmd-item-title", { hasText: "密钥笔记" }) });
  await expect(hit).toBeVisible();
  await hit.click();

  // Knowledge doc dialog renders the masked vault chip.
  await expect(page.locator(".knowledge-doc")).toBeVisible();
  const chip = page.locator(".kchip").first();
  await expect(chip).toBeVisible();
  await expect(chip.locator(".kchip-label")).toHaveText("prod-api-key");

  // Reveal → backend says unlock_required → confirm dialog. Cancel keeps it masked.
  await chip.getByRole("button", { name: "Show" }).click();
  const confirm = page.locator("#afm-confirm-dialog");
  await expect(confirm).toBeVisible();
  await expect(confirm.locator(".confirm-dialog-title")).toHaveText("Unlock secret window");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(chip.locator(".kchip-label")).toHaveText("prod-api-key");
  await expect(chip.locator(".kchip-value")).toHaveCount(0);

  // Confirm unlock → reveal retried once → plaintext shown transiently.
  await chip.getByRole("button", { name: "Show" }).click();
  await expect(confirm).toBeVisible();
  await confirm.locator("#afm-confirm-dialog-ok").click();
  await expect(confirm).toBeHidden();
  await expect(chip.locator(".kchip-value")).toHaveText("sk-demo-vault-1234");

  // Hide re-masks immediately.
  await chip.getByRole("button", { name: "Hide" }).click();
  await expect(chip.locator(".kchip-value")).toHaveCount(0);
  await expect(chip.locator(".kchip-label")).toHaveText("prod-api-key");
});
