import { expect, test } from "@playwright/test";
import { createAccount, createEssay, essay, signIn } from "./support";

test("Ctrl+P finds words in any essay and opens it at the match", async ({ page }) => {
  const [writer, other] = [await createAccount("Writer"), await createAccount("Other")];
  const filler = "Plain paragraph about nothing much.\n\n".repeat(40);
  await createEssay(writer, "gardens.md", `${filler}She said she *didn’t* mind the 100% humidity.\n`);
  await createEssay(writer, "rivers.md", "Water.\n");
  await createEssay(other, "private.md", "Somebody else and their humidity.\n");
  await signIn(page, writer);
  await expect(essay(page)).toBeVisible();

  await page.keyboard.press("ControlOrMeta+p");
  const dialog = page.getByRole("dialog", { name: "Search essays" });
  await dialog.getByRole("combobox").fill("riv");
  await expect(dialog.getByRole("option").first()).toContainText("rivers");

  // LIKE wildcards and quotes are plain characters.
  await dialog.getByRole("combobox").fill("didn't mind the 100% h");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await expect(dialog.locator("mark")).toHaveText("didn’t mind the 100% h");
  await dialog.getByRole("combobox").fill("humidity");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/search.png` });
  await page.keyboard.press("Enter");

  await expect(dialog).toBeHidden();
  await expect(essay(page).getByText("humidity")).toBeInViewport();
  await expect(page.locator(".blogide-find-match.is-current")).toHaveText("humidity");
});
