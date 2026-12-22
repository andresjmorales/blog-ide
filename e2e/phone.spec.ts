import { expect, test } from "@playwright/test";
import { createAccount, createEssay, essay, rpc, savedMarkdown, signIn } from "./support";

test("suggesting an edit from a text selection on a phone", async ({ page }) => {
  const [author, reader] = [await createAccount("Ana"), await createAccount("Rui")];
  const id = await createEssay(author, "gardens.md", "Roses grow in spring.\n");
  const share = await rpc(author, "share_document", {
    p_node_id: id,
    p_email: reader.email,
    p_role: "suggester",
  });
  await signIn(page, reader, `/s/${share.token}`);
  // Phones start in viewing mode, so a stray tap doesn't open the keyboard.
  await expect(page.getByRole("button", { name: "Viewing" })).toBeVisible();
  await expect(page.getByLabel("Shared essay")).toHaveAttribute("contenteditable", "false");

  await page.getByLabel("Shared essay").evaluate((root) => {
    const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;
    const at = text.textContent!.indexOf("spring");
    getSelection()!.setBaseAndExtent(text, at, text, at + "spring".length);
  });
  await page.getByRole("button", { name: "Suggest edit" }).tap();
  const field = page.getByLabel(/New text/);
  await expect(field).toHaveValue("spring");
  await field.fill("early summer");
  await page.getByLabel(/Note/).fill("Too soon for roses");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/suggest-phone.png` });
  await page.getByRole("button", { name: "Suggest", exact: true }).tap();
  await expect(page.locator(".comment-thread")).toContainText("Replace spring with early summer");
  await expect(page.locator(".comment-text")).toHaveText("Too soon for roses");
  await expect(page.getByLabel("Shared essay").locator("ins")).toHaveText("early summer");
  expect(await savedMarkdown(author, id)).toBe("Roses grow in spring.\n");
  // Nothing sticks out sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("Back returns to the editor from another screen, and a reload stays put", async ({ page }) => {
  const writer = await createAccount("Writer");
  await signIn(page, writer);
  await expect(essay(page)).toBeVisible();
  const screens = page.getByLabel("Screen");
  await screens.getByRole("tab", { name: "Library" }).click();
  await expect(page.getByPlaceholder("Search library, Zotero, or this essay")).toBeVisible();
  await screens.getByRole("tab", { name: /^Notes/ }).click();
  await page.reload();
  await expect(screens.getByRole("tab", { name: /^Notes/ })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(screens.getByRole("tab", { name: "Editor" })).toHaveAttribute("aria-selected", "true");
});
