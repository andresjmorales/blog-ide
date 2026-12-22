import { expect, test } from "@playwright/test";
import {
  createAccount,
  createEssay,
  essay,
  openEssay,
  pickWord,
  rpc,
  savedMarkdown,
  signIn,
} from "./support";

const ESSAY = "Roses grow in *early* spring. Then summer comes.\n\nTulips also grow.\n";

test("an invited reader suggests edits and the author decides", async ({ browser }) => {
  const [author, reader] = [await createAccount("Ana"), await createAccount("Rui")];
  const id = await createEssay(author, "gardens.md", ESSAY);
  const share = await rpc(author, "share_document", {
    p_node_id: id,
    p_email: reader.email,
    p_role: "suggester",
  });

  const readerPage = await (await browser.newContext()).newPage();
  await signIn(readerPage, reader, `/s/${share.token}`);
  const shared = readerPage.getByLabel("Shared essay");
  await expect(readerPage.getByRole("button", { name: "Suggesting" })).toBeVisible();

  // Type over a word, move on, and type somewhere else.
  await pickWord(readerPage, "Shared essay", "spring");
  await readerPage.keyboard.type("autumn");
  await expect(shared.locator("ins")).toHaveText("autumn");
  await readerPage.keyboard.press("Enter");
  await pickWord(readerPage, "Shared essay", "Tulips");
  await readerPage.keyboard.type("Lilies");
  await readerPage.getByRole("heading").first().click();
  const cards = readerPage.locator(".comment-thread");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Replace spring with autumn");
  // A new paragraph can't be suggested.
  await pickWord(readerPage, "Shared essay", "summer");
  await readerPage.keyboard.press("ArrowRight");
  await readerPage.keyboard.press("Enter");
  await expect(readerPage.getByText("Suggestions can change words inside one paragraph")).toBeVisible();
  await expect(shared.locator("p")).toHaveCount(2);
  if (process.env.E2E_SHOTS) await readerPage.screenshot({ path: `${process.env.E2E_SHOTS}/suggest-reader.png` });

  // Suggesting changes nothing until the author accepts.
  expect(await savedMarkdown(author, id)).toBe(ESSAY);

  const authorPage = await (await browser.newContext()).newPage();
  await signIn(authorPage, author);
  await openEssay(authorPage, "gardens.md");
  await expect(essay(authorPage).locator("ins")).toHaveText(["autumn", "Lilies"]);
  await authorPage.getByRole("button", { name: /Comments: 2 open/ }).click();
  if (process.env.E2E_SHOTS) await authorPage.screenshot({ path: `${process.env.E2E_SHOTS}/suggest-author.png` });
  const autumn = authorPage.locator(".comment-thread", { hasText: "autumn" });
  await autumn.getByRole("button", { name: "Accept" }).click();
  await expect(essay(authorPage)).toContainText("Roses grow in early autumn. Then");
  await expect(essay(authorPage).locator("ins")).toHaveText(["Lilies"]);
  await authorPage
    .locator(".comment-thread", { hasText: "Lilies" })
    .getByRole("button", { name: "Reject" })
    .click();
  await expect(essay(authorPage).locator("ins")).toHaveCount(0);
  await expect
    .poll(() => savedMarkdown(author, id))
    // The app also adds the title on its first save.
    .toMatch(/^(---\n.*\n---\n\n)?Roses grow in \*early\* autumn\. Then summer comes\.\n\nTulips also grow\.\n?$/);

  // The reader sees the outcome and the new text.
  await readerPage.getByRole("button", { name: "Get the latest version" }).click();
  await expect(shared).toContainText("early autumn. Then");
  await readerPage.getByRole("button", { name: /Resolved \(2\)/ }).click();
  await expect(readerPage.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(readerPage.getByText("Rejected", { exact: true })).toBeVisible();
});

test("commenters can comment but not suggest", async ({ page }) => {
  const [author, reader] = [await createAccount("Ana"), await createAccount("Rui")];
  const id = await createEssay(author, "gardens.md", ESSAY);
  const share = await rpc(author, "share_document", {
    p_node_id: id,
    p_email: reader.email,
    p_role: "commenter",
  });
  await signIn(page, reader, `/s/${share.token}`);
  await pickWord(page, "Shared essay", "summer");
  await page.keyboard.type("winter");
  await expect(page.getByLabel("Shared essay")).toContainText("Then summer comes.");
  await expect(page.getByRole("button", { name: "Suggest edit" })).toHaveCount(0);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByPlaceholder("Add a comment").fill("Which summer?");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".comment-text")).toHaveText("Which summer?");
});
