import { expect, test, type Page } from "@playwright/test";
import { createAccount, createEssay, essay, openEssay, savedMarkdown, signIn } from "./support";

const FILLER = "Plain paragraph about nothing much.\n\n".repeat(25);
const LONG_NOTE = "    A paragraph in a long note that goes on for a while.\n\n".repeat(14);
const ESSAY = `Intro with a **bold cat** and a [linked cat](https://example.com/x) here.[^1]

${FILLER}The end of the essay.[^2]

[^1]: The *quick* zebra sleeps, see [the site](https://example.com/giraffe).
[^2]:
${LONG_NOTE}    Finally the *old* walrus lives here.
`;

async function open(page: Page, footnoteDisplay: string) {
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.addInitScript(
    (prefs) => localStorage.setItem("blogide.editorPrefs", JSON.stringify(prefs)),
    { sidenotes: true, footnoteDisplay, endnotesExpanded: true, outlineOpen: false }
  );
  const writer = await createAccount("Writer");
  const id = await createEssay(writer, "animals.md", ESSAY);
  await signIn(page, writer);
  await openEssay(page, "animals.md");
  await expect(essay(page).getByText("Intro with")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  const bar = page.getByRole("dialog", { name: "Find and replace" });
  return {
    writer,
    id,
    bar,
    find: bar.getByRole("searchbox", { name: "Find" }),
    replace: bar.getByRole("textbox", { name: "Replace" }),
    count: bar.locator(".blogide-find-replace-count"),
  };
}

const current = "mark.is-current, .blogide-find-match.is-current";

test("a match in a footnote shows in the popup, the sidebar and the notes list", async ({ page }) => {
  const { find, count, bar } = await open(page, "both");
  await find.fill("old walrus");
  await expect(count).toHaveText("1/1");
  const card = page.getByRole("dialog", { name: "Footnote 2" });
  // At the bottom of a long note: the card has to scroll to it.
  await expect(card.locator(current).first()).toBeInViewport();
  const rail = page.locator(".sidenote-rail");
  await expect(rail.locator(current)).toHaveText(["old", " walrus"]);
  await expect(rail.locator(current).first()).toBeInViewport();
  await expect(page.locator(".endnotes").locator(current)).toHaveText(["old", " walrus"]);
  await expect(find).toBeFocused();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/find-note.png` });

  // An address has to be asked for, and then says where it is.
  await find.fill("giraffe");
  await expect(count).toHaveText("0");
  await bar.getByRole("button", { name: "Link URLs" }).click();
  await expect(count).toHaveText("1/1");
  await expect(bar.getByText("https://example.com/giraffe")).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Footnote 1" }).locator(current)
  ).toHaveText("the site");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/find-link.png` });

  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(page.locator(current)).toHaveCount(0);
});

test("replacing keeps formatting and reaches the server", async ({ page }) => {
  const { writer, id, bar, find, replace, count } = await open(page, "rail");
  await find.fill("cat");
  await expect(count).toHaveText("1/2");
  await replace.fill("catfish");
  await replace.press("Enter");
  await expect(count).toHaveText("2/2");
  await replace.press("Enter");
  await expect(essay(page).locator("strong")).toHaveText("bold catfish");
  await expect(essay(page).locator("a").first()).toHaveText("linked catfish");

  await find.fill("quick zebra");
  await replace.fill("slow lion");
  await bar.getByRole("button", { name: "All", exact: true }).click();
  await expect(bar.getByRole("status")).toHaveText("Replaced 1 match.");

  // An empty replacement deletes.
  await find.fill("Plain ");
  await replace.fill("");
  await bar.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(count).toHaveText("1/24");

  await expect
    .poll(() => savedMarkdown(writer, id), { timeout: 15_000 })
    .toMatch(/\*\*bold catfish\*\* and a \[linked catfish\]\(https:\/\/example\.com\/x\)[^]*\nparagraph about[^]*\[\^1\]: The \*slow lion\* sleeps/);
});

test("closing and reopening Find searches the whole essay again", async ({ page }) => {
  const { bar, find, count } = await open(page, "rail");
  await find.fill("nothing");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("2/25");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(find).toHaveValue("nothing");
  await expect(count).toHaveText("2/25");

  await bar.getByLabel("Regex").check();
  await find.fill("(");
  await expect(bar.getByText(/invalid regular expression/i)).toBeVisible();
  await bar.getByLabel("Regex").uncheck();
});
