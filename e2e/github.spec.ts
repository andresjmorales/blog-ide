import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createAccount, createEssay, essay, openEssay, signIn } from "./support";

const blobSha = (text: string) =>
  createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

/** One repo, one branch, held in memory. */
async function fakeGithub(page: Page, files: Map<string, string>) {
  const blobs = new Map<string, string>();
  let staged: { path: string; sha: string }[] = [];
  let commits = 0;
  await page.route("https://api.github.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/repos/me/essays", "");
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    const json = (body: unknown) => route.fulfill({ json: body, headers });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "") return json({ private: true, default_branch: "main" });
    if (request.method() === "POST" && path === "/git/blobs") {
      const { content } = request.postDataJSON();
      blobs.set(blobSha(content), content);
      return json({ sha: blobSha(content) });
    }
    if (request.method() === "POST" && path === "/git/trees") {
      staged = request.postDataJSON().tree;
      return json({ sha: "staged" });
    }
    if (request.method() === "POST" && path === "/git/commits") return json({ sha: "next", tree: { sha: "staged" } });
    if (request.method() === "PATCH") {
      for (const item of staged) files.set(item.path, blobs.get(item.sha)!);
      commits += 1;
      return json({});
    }
    if (path.startsWith("/git/ref/")) return json({ object: { sha: "tip" } });
    if (path === "/git/commits/tip") return json({ sha: "tip", tree: { sha: "tree" } });
    if (path === "/git/trees/tree") {
      return json({
        sha: "tree",
        tree: [...files].map(([name, text]) => ({ path: name, type: "blob", sha: blobSha(text) })),
      });
    }
    return route.fulfill({ status: 404, json: { message: "Not Found" }, headers });
  });
  return { commits: () => commits };
}

test("automatic backup pushes after a pause, and never over changes made on GitHub", async ({ page }) => {
  const writer = await createAccount("Writer");
  await createEssay(writer, "roses.md", "Roses.\n");
  await createEssay(writer, "tulips.md", "Tulips.\n");
  const files = new Map([["essays/tulips.md", "Tulips, edited on GitHub.\n"]]);
  const github = await fakeGithub(page, files);
  await page.clock.install();
  await signIn(page, writer);
  await openEssay(page, "roses.md");
  await expect(essay(page)).toContainText("Roses.");

  await page.locator('button[aria-haspopup="menu"]').filter({ hasText: "WR" }).click();
  await page.getByRole("menuitem").first().click();
  await page.getByText("Integrations", { exact: true }).click();
  await page.getByPlaceholder(/github_pat/).fill("ghp_test");
  await page.getByRole("button", { name: "Save token" }).first().click();
  await page.getByPlaceholder("owner/personal-site").fill("me/essays");
  await page.getByRole("button", { name: "Save repo settings" }).click();
  await expect(page.getByText("GitHub settings saved.")).toBeVisible();
  await page.getByLabel("Back up automatically").click();
  await expect(page.getByText("me/essays (private)")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("The first backup runs in a few minutes.")).toBeVisible();
  expect(github.commits()).toBe(0);

  await page.clock.fastForward("05:00");
  await expect(page.getByText(/^Last backup: /)).toBeVisible();
  await expect(page.getByText(/not overwritten: tulips\.md/).first()).toBeVisible();
  expect(github.commits()).toBe(1);
  expect(files.get("essays/roses.md")).toContain("Roses.");
  expect(files.get("essays/tulips.md")).toBe("Tulips, edited on GitHub.\n");
});
