import { expect, test } from "@playwright/test";
import { createAccount, createEssay, essay, rpc, signIn } from "./support";

test("deleting an account removes it, its essays and the local copies", async ({ page }) => {
  const writer = await createAccount("Writer");
  const friend = await createAccount("Friend");
  const mine = await createEssay(writer, "mine.md", "My essay.\n");
  const theirs = await createEssay(friend, "theirs.md", "Their essay.\n");
  await rpc(writer, "share_document", { p_node_id: mine, p_email: friend.email, p_role: "commenter" });
  const invite = await rpc(friend, "share_document", {
    p_node_id: theirs,
    p_email: writer.email,
    p_role: "suggester",
  });
  await rpc(writer, "open_shared_document", { p_token: invite.token });
  const added = await rpc(writer, "add_document_suggestion", {
    p_node_id: theirs,
    p_anchor: { scope: "body", quote: "essay", prefix: "Their ", suffix: ".", hint: 6 },
    p_insert: "draft",
    p_note: "",
  });
  expect(added).toEqual(expect.objectContaining({ ok: true }));

  await signIn(page, writer);
  await expect(essay(page)).toBeVisible();
  await page.locator('button[aria-haspopup="menu"]').filter({ hasText: "WR" }).click();
  await page.getByRole("menuitem", { name: /settings|account/i }).first().click();
  await page.getByRole("button", { name: "Delete account…" }).click();
  const password = page.getByLabel("Your password, to confirm");
  await password.fill("wrong password");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByText("That password is not right.")).toBeVisible();
  await password.fill(writer.password);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/delete.png` });
  await page.getByRole("button", { name: "Delete everything" }).click();

  await expect(page.getByText("Your account and everything in it was deleted.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  const left = await page.evaluate(async () => {
    const open = indexedDB.open("blogide");
    await new Promise((done) => (open.onsuccess = done));
    const all = open.result.transaction("docs").objectStore("docs").count();
    await new Promise((done) => (all.onsuccess = done));
    return {
      docs: all.result,
      keys: Object.keys(localStorage).filter((key) => key.startsWith("blogide")),
    };
  });
  expect(left.docs).toBe(0);
  expect(left.keys).toEqual([]);

  await page.getByLabel("Email").fill(writer.email);
  await page.getByLabel("Password").fill(writer.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Invalid email or password.")).toBeVisible();
  const comments = await rpc(friend, "list_document_comments", { p_node_id: theirs });
  expect(comments).toMatchObject({ ok: true, comments: [] });
});
