import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listWorkspaceNodes = vi.fn();
const listAllDocumentBodies = vi.fn();
vi.mock("@/lib/workspace/api", () => ({
  listWorkspaceNodes: () => listWorkspaceNodes(),
  listAllDocumentBodies: () => listAllDocumentBodies(),
  listDocumentRevisions: vi.fn(async () => []),
}));
vi.mock("@/lib/github/settings", () => ({
  loadGithubSettings: async () => ({ repo: "o/r", branch: "main", path: "essays", maps: [] }),
}));

import {
  backupDue,
  getAutoBackup,
  LONGEST_WAIT_MS,
  QUIET_MS,
  runAutoBackup,
  setAutoBackupEnabled,
  SHORTEST_GAP_MS,
} from "@/lib/github/autoBackup";
import { gitBlobSha } from "@/lib/github/blobSha";
import { recordGithubSyncBases } from "@/lib/github/syncBase";
import { saveGithubToken } from "@/lib/github/token";
import { saveGithubIncludeVault } from "@/lib/vault/prefs";
import type { WorkspaceNode } from "@/lib/workspace/types";

const doc = (id: string, extra: Partial<WorkspaceNode> = {}) =>
  ({ id, kind: "document", name: `${id}.md`, parent_id: null, system_key: null, updated_at: "", ...extra }) as WorkspaceNode;

/** `atPush` is what the branch holds by the time the push reads it again. */
async function github(files: Record<string, string>, atPush = files) {
  const tree = (from: Record<string, string>) =>
    Promise.all(
      Object.entries(from).map(async ([path, content]) => ({
        path,
        type: "blob",
        sha: await gitBlobSha(content),
      }))
    );
  const [first, second] = [await tree(files), await tree(atPush)];
  let reads = 0;
  const pushed: Record<string, unknown>[] = [];
  let status = 200;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.replace("https://api.github.com/repos/o/r", "");
    const json = (body: unknown) => new Response(JSON.stringify(body), { status });
    if (status !== 200) return json({ message: "Bad credentials" });
    if (init.method === "POST" && path === "/git/blobs") {
      pushed.push(JSON.parse(init.body as string));
      return json({ sha: "blob" });
    }
    if (path.startsWith("/git/ref/heads/")) return json({ object: { sha: "tip" } });
    if (path === "/git/commits/tip") return json({ sha: "tip", tree: { sha: "base" } });
    if (path.startsWith("/git/trees/base")) return json({ sha: "base", tree: reads++ ? second : first });
    if (path === "/git/trees") return json({ sha: "next" });
    if (path === "/git/commits") return json({ sha: "commit", tree: { sha: "next" } });
    return json({ default_branch: "main" });
  });
  return { pushed: () => pushed.map((blob) => blob.content), fail: () => (status = 401) };
}

beforeEach(() => {
  localStorage.clear();
  saveGithubToken("token");
  setAutoBackupEnabled(true);
  listWorkspaceNodes.mockResolvedValue([doc("a"), doc("b")]);
  listAllDocumentBodies.mockResolvedValue(new Map([["a", "A mine\n"], ["b", "B mine\n"]]));
});
afterEach(() => vi.unstubAllGlobals());

const syncedAt = async (nodeId: string, content: string) =>
  recordGithubSyncBases([
    { nodeId, repo: "o/r", branch: "main", path: `essays/${nodeId}.md`, blobSha: await gitBlobSha(content) },
  ]);

describe("runAutoBackup", () => {
  it("pushes new and edited essays, but never over commits that weren't pulled", async () => {
    await syncedAt("a", "A before\n");
    await syncedAt("b", "B before\n");
    const remote = await github({
      "essays/a.md": "A before\n",
      "essays/b.md": "B, edited on GitHub\n",
    });
    const outcome = await runAutoBackup();
    expect(remote.pushed()).toEqual(["A mine\n"]);
    expect(outcome).toMatchObject({
      ok: true,
      changed: 1,
      newlySkipped: true,
      skipped: [{ nodeId: "b", reason: "changed" }],
    });
    expect(getAutoBackup()).toMatchObject({ error: null, skipped: [{ nodeId: "b" }] });
    await github({ "essays/a.md": "A mine\n", "essays/b.md": "B, edited on GitHub\n" });
    expect(await runAutoBackup()).toMatchObject({ changed: 0, newlySkipped: false });
  });

  it("leaves alone a file that changed between the check and the push", async () => {
    await syncedAt("a", "A before\n");
    const remote = await github(
      { "essays/a.md": "A before\n" },
      { "essays/a.md": "A, edited just now\n" }
    );
    await runAutoBackup();
    expect(remote.pushed()).toEqual(["B mine\n"]);
  });

  it("asks nobody: a file that seems to have moved is skipped", async () => {
    const remote = await github({ "posts/a.md": "A before\n" });
    expect(await runAutoBackup()).toMatchObject({ skipped: [{ nodeId: "a", reason: "moved" }] });
    expect(remote.pushed()).toEqual(["B mine\n"]);
  });

  it("never pushes an essay it couldn't read as empty", async () => {
    listAllDocumentBodies.mockResolvedValue(new Map([["a", "A mine\n"]]));
    const remote = await github({ "essays/b.md": "B\n" });
    await runAutoBackup();
    expect(remote.pushed()).toEqual(["A mine\n"]);
  });

  it("leaves a locked vault out instead of failing", async () => {
    saveGithubIncludeVault(true);
    listWorkspaceNodes.mockResolvedValue([
      doc("a"),
      doc("vault", { kind: "folder", system_key: "vault" }),
      doc("b", { parent_id: "vault" }),
    ]);
    const remote = await github({});
    expect(await runAutoBackup()).toMatchObject({ ok: true });
    expect(remote.pushed()).toEqual(["A mine\n"]);
  });

  it("reports a failure once, and clears it after a success", async () => {
    const remote = await github({});
    remote.fail();
    expect(await runAutoBackup()).toMatchObject({ ok: false, repeated: false });
    expect(await runAutoBackup()).toMatchObject({ ok: false, repeated: true });
    expect(getAutoBackup().error).toMatch(/token/i);
    await github({});
    await runAutoBackup();
    expect(getAutoBackup().error).toBeNull();
  });
});

describe("backupDue", () => {
  const now = 100 * 60_000;
  it("waits for a pause, but not forever, and never runs back to back", () => {
    const busy = { now, savedAt: now - 1000, waitingSince: now - 5000, triedAt: 0 };
    expect(backupDue(busy)).toBe(false);
    expect(backupDue({ ...busy, savedAt: now - QUIET_MS })).toBe(true);
    expect(backupDue({ ...busy, waitingSince: now - LONGEST_WAIT_MS })).toBe(true);
    expect(backupDue({ ...busy, savedAt: now - QUIET_MS, triedAt: now - SHORTEST_GAP_MS + 1 })).toBe(false);
    expect(backupDue({ ...busy, savedAt: null })).toBe(false);
  });
});
