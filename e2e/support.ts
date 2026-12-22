import { expect, type Page } from "@playwright/test";
import { anonKey, BACKEND_URL, serviceKey } from "./backend/keys.mjs";

/** Set up accounts and essays straight on the backend, then drive the UI. */

export type Account = { id: string; email: string; password: string; token: string };

async function api(path: string, body: unknown, token: string) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: {
      apikey: anonKey(),
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

let seq = 0;

export async function createAccount(name: string): Promise<Account> {
  seq += 1;
  const email = `${name.toLowerCase()}-${Date.now()}-${seq}@example.com`;
  const password = "correct horse battery";
  const user = await api(
    "/auth/v1/admin/users",
    { email, password, user_metadata: { full_name: name } },
    serviceKey()
  );
  const session = await api(
    "/auth/v1/token?grant_type=password",
    { email, password },
    anonKey()
  );
  return { id: user.id, email, password, token: session.access_token };
}

export function rpc(account: Account, name: string, args: Record<string, unknown> = {}) {
  return api(`/rest/v1/rpc/${name}`, args, account.token);
}

/** Only the call that seeds a workspace names its essays folder. */
const essayFolders = new Map<string, string>();

/** A new document in the account's essays folder. */
export async function createEssay(
  account: Account,
  name: string,
  markdown: string
): Promise<string> {
  if (!essayFolders.has(account.id)) {
    const ids = await rpc(account, "ensure_default_workspace");
    essayFolders.set(account.id, ids.essaysId);
  }
  return rpc(account, "create_workspace_node", {
    p_kind: "document",
    p_name: name,
    p_parent_id: essayFolders.get(account.id),
    p_markdown: markdown,
    p_url: null,
  });
}

/** What the server has saved. */
export async function savedMarkdown(account: Account, nodeId: string): Promise<string> {
  const response = await fetch(
    `${BACKEND_URL}/rest/v1/documents?node_id=eq.${nodeId}&select=markdown`,
    { headers: { apikey: anonKey(), authorization: `Bearer ${account.token}` } }
  );
  return (await response.json())[0]?.markdown;
}

export async function signIn(page: Page, account: Account, next = "/editor") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === next);
}

export async function openEssay(page: Page, name: string) {
  await page.getByRole("button", { name: name.replace(/\.md$/, ""), exact: true }).click();
  await expect(essay(page)).toBeVisible();
}

export function essay(page: Page) {
  return page.getByLabel("Document editor", { exact: true });
}

/** Double-click a word in the essay. */
export async function pickWord(page: Page, label: string, word: string) {
  const box = await page.getByLabel(label).evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    throw new Error(`"${text}" is not in the essay`);
  }, word);
  await page.mouse.dblclick(box.x, box.y);
}
