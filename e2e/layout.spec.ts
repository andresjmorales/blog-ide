import { expect, test } from "@playwright/test";
import { createAccount, essay, signIn } from "./support";

test("a laptop window leaves room to write, and a word goal survives a reload", async ({ page }) => {
  const writer = await createAccount("Writer");
  await signIn(page, writer);
  await expect(essay(page)).toBeVisible();
  const box = await essay(page).boundingBox();
  expect(box!.width).toBeGreaterThan(400);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/laptop.png` });

  await page.getByRole("button", { name: "Outline" }).click();
  await page.getByRole("button", { name: "Set a word goal" }).click();
  await page.getByLabel("Word goal").fill("99");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Set a word goal" }).click();
  await page.getByLabel("Word goal").fill("1,500");
  await page.keyboard.press("Enter");
  await expect(page.getByText("to go of 1,500")).toBeVisible();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/goal.png` });

  await page.reload();
  await expect(page.getByText("to go of 1,500")).toBeVisible();
});
