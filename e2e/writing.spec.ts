import { expect, test } from "@playwright/test";
import { createAccount, createEssay, essay, openEssay, savedMarkdown, signIn } from "./support";

test("typing syncs to the server and comes back after a reload", async ({ page }) => {
  const writer = await createAccount("Writer");
  const id = await createEssay(writer, "gardens.md", "Roses grow in spring.\n");
  await signIn(page, writer);
  await openEssay(page, "gardens.md");
  await expect(essay(page)).toContainText("Roses grow in spring.");

  await essay(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Tulips too.");
  await expect.poll(() => savedMarkdown(writer, id)).toContain("spring. Tulips too.");

  await page.reload();
  await expect(essay(page)).toContainText("Roses grow in spring. Tulips too.");
});

test("typing offline is kept and sent once back online", async ({ page, context }) => {
  const writer = await createAccount("Writer");
  const id = await createEssay(writer, "offline.md", "Start.\n");
  await signIn(page, writer);
  await openEssay(page, "offline.md");
  await expect(essay(page)).toContainText("Start.");
  await context.setOffline(true);
  await essay(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Written on a train.");
  await page.waitForTimeout(1500);
  expect(await savedMarkdown(writer, id)).not.toContain("train");
  await context.setOffline(false);
  await expect.poll(() => savedMarkdown(writer, id), { timeout: 20_000 }).toContain("on a train.");
});
