import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: (...args: unknown[]) => ({ abortSignal: () => rpc(...args) }),
  }),
}));
const listAllDocumentBodies = vi.fn();
vi.mock("@/lib/workspace/api", () => ({
  listAllDocumentBodies: (...args: unknown[]) => listAllDocumentBodies(...args),
}));

import { deleteLocalDocs, listLocalDocs, putLocalDoc } from "@/lib/db/indexed";
import { excerptAround, nameRank, searchEssayText } from "@/lib/workspace/searchEssays";
import type { WorkspaceNode } from "@/lib/workspace/types";

const node = (id: string, extra: Partial<WorkspaceNode> = {}) =>
  ({ id, kind: "document", name: `${id}.md`, parent_id: null, system_key: null, updated_at: "2026-01-01", ...extra }) as WorkspaceNode;

const nodes = [
  node("a"),
  node("b", { updated_at: "2026-02-01" }),
  node("trash", { kind: "folder", system_key: "trash" }),
  node("gone", { parent_id: "trash" }),
  node("vault", { kind: "folder", system_key: "vault" }),
  node("secret", { parent_id: "vault" }),
];
const vaultIds = new Set(["vault", "secret"]);
const row = (node_id: string, excerpt: string) => ({ node_id, hits: 1, excerpt });
const local = (nodeId: string, markdown: string, dirty: boolean) =>
  putLocalDoc({ nodeId, markdown, dirty, updatedAt: "", baseVersion: 1 });

beforeEach(async () => {
  await deleteLocalDocs((await listLocalDocs()).map((d) => d.nodeId));
  rpc.mockReset().mockResolvedValue({ data: [], error: null });
  listAllDocumentBodies.mockReset().mockResolvedValue(new Map());
});

describe("nameRank", () => {
  it("prefers the start, then a word, then anywhere, then loose letters", () => {
    expect(nameRank("Garden notes", "gar")).toBe(0);
    expect(nameRank("My garden", "gar")).toBe(1);
    expect(nameRank("Begarden", "gar")).toBe(2);
    expect(nameRank("Garden notes", "gdn")).toBe(3);
    expect(nameRank("Garden notes", "xyz")).toBeNull();
  });
});

describe("excerptAround", () => {
  it("shows prose, not markup, and ignores case and curly quotes", () => {
    expect(excerptAround("## A\n\nI **don’t** [link](https://x.org) here.", "DON'T link")).toEqual({
      before: "A I ",
      match: "don’t link",
      after: " here.",
    });
  });

  it("still finds a web address", () => {
    expect(excerptAround("See [this](https://x.org).", "x.org")?.match).toBe("x.org");
  });

  it("trims long text at a word", () => {
    const text = `${"lorem ipsum ".repeat(20)}target ${"dolor sit ".repeat(20)}`;
    const excerpt = excerptAround(text, "target")!;
    expect(excerpt.before).toMatch(/^…(lorem|ipsum) /);
    expect(excerpt.after).toMatch(/…$/);
  });
});

describe("searchEssayText", () => {
  it("leaves out Trash and orders by last edit", async () => {
    rpc.mockResolvedValue({
      data: [row("a", "one rose"), row("gone", "rose"), row("b", "two rose")],
      error: null,
    });
    const { hits, offline } = await searchEssayText("rose", { nodes, vaultIds, vaultUnlocked: false });
    expect(hits.map((h) => h.nodeId)).toEqual(["b", "a"]);
    expect(offline).toBe(false);
    expect(listAllDocumentBodies).not.toHaveBeenCalled();
  });

  it("trusts an unsynced draft over its older cloud copy", async () => {
    rpc.mockResolvedValue({ data: [row("a", "rose")], error: null });
    await local("a", "The flowers were cut.", true);
    await local("b", "A new rose.", true);
    const { hits } = await searchEssayText("rose", { nodes, vaultIds, vaultUnlocked: false });
    expect(hits.map((h) => h.nodeId)).toEqual(["b"]);
  });

  it("searches vault essays only while unlocked", async () => {
    listAllDocumentBodies.mockResolvedValue(new Map([["secret", "a hidden rose"]]));
    await local("secret", "a hidden rose", true);
    const locked = await searchEssayText("rose", { nodes, vaultIds, vaultUnlocked: false });
    expect(locked.hits).toEqual([]);
    const open = await searchEssayText("rose", { nodes, vaultIds, vaultUnlocked: true });
    expect(open.hits.map((h) => h.nodeId)).toEqual(["secret"]);
  });

  it("falls back to this browser's copies when offline", async () => {
    rpc.mockRejectedValue(new TypeError("Failed to fetch"));
    await local("a", "---\ntitle: rose\n---\n\nA red rose, a white rose.", false);
    const { hits, offline } = await searchEssayText("rose", { nodes, vaultIds, vaultUnlocked: false });
    expect(offline).toBe(true);
    expect(hits).toMatchObject([{ nodeId: "a", hits: 2 }]);
  });
});
