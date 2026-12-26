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

test("choosing to stay explains what the browser was asking about", async ({ page }) => {
  const writer = await createAccount("Stayer");
  // Titled already, so opening it saves nothing.
  const id = await createEssay(writer, "roses.md", "---\ntitle: roses\n---\n\nRoses.\n");
  // An earlier chat, as a reload would find it.
  await page.addInitScript((key) => {
    const chat = [
      { role: "user", content: "Is this any good?" },
      { role: "assistant", content: "It is short." },
    ];
    sessionStorage.setItem("blogide.aiChats", JSON.stringify({ [key]: chat }));
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ anthropic: "sk-test" }));
    localStorage.setItem("blogide.editorPrefs", JSON.stringify({ confirmCloseAiChats: true }));
  }, id);
  await signIn(page, writer);
  await openEssay(page, "roses.md");
  await page.getByRole("button", { name: "AI assistant", exact: true }).click();
  await expect(page.getByText("It is short.")).toBeVisible();

  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(page.getByText("Your writing is saved", { exact: true })).toBeVisible();
  await expect(page.getByText(/closing this tab clears your AI chats/)).toBeVisible();
  page.once("dialog", (last) => void last.accept());
});
