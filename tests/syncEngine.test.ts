import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getLocalDoc,
  listSyncQueue,
  putLocalDoc,
  settleConflictDoc,
  stageLocalEdit,
} from "@/lib/db/indexed";
import {
  fastForwardDocument,
  getSyncStatus,
  isAuthError,
  openDocument,
  saveLocal,
  setSyncFocus,
  SIGNED_OUT_MESSAGE,
  syncDocument,
} from "@/lib/sync/engine";
import {
  createDocumentConflictCopy,
  fetchDocumentRevision,
  fetchRemoteDocument,
  saveDocumentRemote,
} from "@/lib/workspace/api";
import { refreshOwnedAssetUrls } from "@/lib/assets/signedUrls";

vi.mock("@/lib/workspace/api", () => ({
  fetchRemoteDocument: vi.fn(),
  saveDocumentRemote: vi.fn(),
  createDocumentConflictCopy: vi.fn(),
  fetchDocumentRevision: vi.fn(),
  createWorkspaceNode: vi.fn(),
  getWorkspaceNode: vi.fn(),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u" } } } }),
    },
  }),
}));

vi.mock("@/lib/assets/signedUrls", () => ({
  refreshOwnedAssetUrls: vi.fn(async (markdown: string) => markdown),
}));

const mockRefreshUrls = vi.mocked(refreshOwnedAssetUrls);
const mockFetchRemote = vi.mocked(fetchRemoteDocument);
const mockSaveRemote = vi.mocked(saveDocumentRemote);
const mockCreateConflict = vi.mocked(createDocumentConflictCopy);
const mockFetchRevision = vi.mocked(fetchDocumentRevision);

let seq = 0;
function freshNodeId(): string {
  seq += 1;
  return `00000000-0000-0000-0000-${String(seq).padStart(12, "0")}`;
}

const remoteDoc = (nodeId: string, version: number, markdown: string) => ({
  node_id: nodeId,
  user_id: "u",
  markdown,
  status: null,
  version,
  size_bytes: markdown.length,
  updated_at: new Date().toISOString(),
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("openDocument", () => {
  it("falls back to the local copy when the remote fetch hangs", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "# Local essay\n",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 3,
    });
    mockFetchRemote.mockReturnValue(new Promise(() => {}));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = openDocument(nodeId);
    await vi.advanceTimersByTimeAsync(8_000);
    const opened = await pending;
    expect(opened.markdown).toBe("# Local essay\n");
    expect(opened.baseVersion).toBe(3);
  });

  it("falls back to the local copy when the remote fetch fails (offline)", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "# Local essay\n",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 3,
    });
    mockFetchRemote.mockRejectedValue(new Error("Failed to fetch"));

    const opened = await openDocument(nodeId);
    expect(opened.markdown).toBe("# Local essay\n");
    expect(opened.baseVersion).toBe(3);
    expect(opened.dirty).toBe(false);
  });

  it("returns a dirty local draft without touching the network", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "unsynced edits",
      updatedAt: new Date().toISOString(),
      dirty: true,
      baseVersion: 5,
    });

    const opened = await openDocument(nodeId);
    expect(opened.markdown).toBe("unsynced edits");
    expect(opened.dirty).toBe(true);
    expect(mockFetchRemote).not.toHaveBeenCalled();
  });

  it("saves re-signed image links so the cloud copy and GitHub get them", async () => {
    const nodeId = freshNodeId();
    const stale = "![a](https://x.supabase.co/storage/v1/object/sign/assets/u/a.webp?token=old)\n";
    const fresh = "![a](https://x.supabase.co/storage/v1/object/sign/assets/u/a.webp?token=new)\n";
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 4, stale));
    mockRefreshUrls.mockResolvedValueOnce(fresh);
    mockSaveRemote.mockResolvedValue({ version: 5, updated_at: new Date().toISOString() } as never);

    const opened = await openDocument(nodeId);
    expect(opened.markdown).toBe(fresh);
    expect(opened.dirty).toBe(true);
    await vi.waitFor(() => expect(mockSaveRemote).toHaveBeenCalled());
    expect(mockSaveRemote.mock.calls[0]).toContain(fresh);
  });

  it("opens clean when no image link needed re-signing", async () => {
    const nodeId = freshNodeId();
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 2, "# Fine\n"));
    const opened = await openDocument(nodeId);
    expect(opened.dirty).toBe(false);
    expect((await getLocalDoc(nodeId))?.dirty).toBe(false);
    expect(await listSyncQueue()).not.toContainEqual(
      expect.objectContaining({ nodeId })
    );
  });

  it("still rejects when there is no local copy and no remote", async () => {
    const nodeId = freshNodeId();
    mockFetchRemote.mockResolvedValue(null);
    await expect(openDocument(nodeId)).rejects.toThrow("Document not found");
  });
});

describe("saveLocal", () => {
  it("never regresses baseVersion from a stale hint", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "v5 content",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 5,
    });

    await saveLocal(nodeId, "new keystrokes", 2);

    const doc = await getLocalDoc(nodeId);
    expect(doc?.baseVersion).toBe(5);
    expect(doc?.dirty).toBe(true);
    expect(doc?.markdown).toBe("new keystrokes");
  });

  it("stages the edit and its queue entry together", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "draft", 1);
    const queue = await listSyncQueue();
    expect(queue.some((item) => item.nodeId === nodeId)).toBe(true);
  });
});

describe("syncDocument", () => {
  it("clears dirty and dequeues after a clean push", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "essay body", 1);
    mockSaveRemote.mockResolvedValue({ ok: true, version: 2, sizeBytes: 10 });

    await syncDocument(nodeId);

    const doc = await getLocalDoc(nodeId);
    expect(doc?.dirty).toBe(false);
    expect(doc?.baseVersion).toBe(2);
    const queue = await listSyncQueue();
    expect(queue.some((item) => item.nodeId === nodeId)).toBe(false);
  });

  it("keeps a keystroke that lands mid-push dirty, with the new baseVersion", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "first draft", 1);

    // Hold the RPC open, type during it, then let it land.
    let releasePush: (value: { ok: true; version: number; sizeBytes: number }) => void;
    const gate = new Promise<{ ok: true; version: number; sizeBytes: number }>(
      (resolve) => {
        releasePush = resolve;
      }
    );
    mockSaveRemote.mockReturnValueOnce(gate);
    // The engine re-pushes the newer draft afterwards; let that one succeed.
    mockSaveRemote.mockResolvedValue({ ok: true, version: 3, sizeBytes: 12 });

    const push = syncDocument(nodeId);
    // Only type once the push is actually in flight.
    await vi.waitFor(() => expect(mockSaveRemote).toHaveBeenCalledTimes(1));
    await stageLocalEdit(
      nodeId,
      "first draft plus keystrokes",
      1,
      new Date().toISOString()
    );
    releasePush!({ ok: true, version: 2, sizeBytes: 11 });
    await push;

    const doc = await getLocalDoc(nodeId);
    expect(doc?.markdown).toBe("first draft plus keystrokes");
    // Either still dirty at baseVersion 2 (before the follow-up push fires)
    // or already settled clean at 3 — never clean with lost keystrokes.
    if (doc?.dirty) {
      expect(doc.baseVersion).toBe(2);
    } else {
      expect(doc?.baseVersion).toBe(3);
    }

    // Let the deferred follow-up push settle so it can't leak across tests.
    await vi.waitFor(async () => {
      expect((await getLocalDoc(nodeId))?.dirty).toBe(false);
    });
    const settled = await getLocalDoc(nodeId);
    expect(settled?.markdown).toBe("first draft plus keystrokes");
    expect(settled?.dirty).toBe(false);
    expect(settled?.baseVersion).toBe(3);
  });

  it("shows the signed-out message when the push fails with an auth error", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "draft", 1);
    mockSaveRemote.mockRejectedValue({
      message: "JWT expired",
      code: "PGRST301",
    });

    setSyncFocus(nodeId);
    await syncDocument(nodeId);

    expect(getSyncStatus().error).toBe(SIGNED_OUT_MESSAGE);
    setSyncFocus(null);

    const doc = await getLocalDoc(nodeId);
    expect(doc?.dirty).toBe(true); // draft stays safe locally
  });

  it("quietly catches up when a stale save already matches the cloud", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "same essay", 1);
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 2, "same essay"));
    mockSaveRemote.mockResolvedValue({
      ok: false,
      reason: "conflict",
      remoteVersion: 2,
      remoteMarkdown: "same essay",
    });

    await syncDocument(nodeId);

    expect(mockCreateConflict).not.toHaveBeenCalled();
    expect(await getLocalDoc(nodeId)).toMatchObject({
      markdown: "same essay",
      dirty: false,
      baseVersion: 2,
    });
  });

  it("creates one reviewable copy for divergent local content", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "local essay", 1);
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 2, "cloud essay"));
    mockSaveRemote.mockResolvedValue({
      ok: false,
      reason: "conflict",
      remoteVersion: 2,
      remoteMarkdown: "cloud essay",
    });
    mockCreateConflict.mockResolvedValue({
      ok: true,
      copyId: "conflict-copy",
      created: false,
    });
    setSyncFocus(nodeId);

    await syncDocument(nodeId);

    expect(mockCreateConflict).toHaveBeenCalledOnce();
    expect(mockCreateConflict).toHaveBeenCalledWith(nodeId, 1, "local essay", {
      enc: 0,
    });
    expect(await getLocalDoc(nodeId)).toMatchObject({
      markdown: "cloud essay",
      dirty: false,
      baseVersion: 2,
    });
    expect(getSyncStatus().conflictCopyId).toBe("conflict-copy");
    setSyncFocus(null);
  });
});

describe("syncDocument against a newer cloud version", () => {
  const BASE = "# Essay\n\nFirst paragraph.\n\nSecond paragraph.\n";
  const CLOUD = "# Essay\n\nFirst paragraph, edited in the cloud.\n\nSecond paragraph.\n";

  function cloudMovedTo(nodeId: string, markdown: string) {
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 2, markdown));
    mockFetchRevision.mockResolvedValue({
      node_id: nodeId,
      version: 1,
      created_at: new Date().toISOString(),
      markdown: BASE,
    });
    mockSaveRemote.mockResolvedValueOnce({
      ok: false,
      reason: "conflict",
      remoteVersion: 2,
      remoteMarkdown: markdown,
    });
  }

  it("adopts the cloud copy when the draft had no edits of its own", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, BASE, 1);
    cloudMovedTo(nodeId, CLOUD);
    setSyncFocus(nodeId);

    await syncDocument(nodeId);

    expect(mockCreateConflict).not.toHaveBeenCalled();
    expect(mockFetchRevision).toHaveBeenCalledWith(nodeId, 1);
    expect(await getLocalDoc(nodeId)).toMatchObject({
      markdown: CLOUD,
      dirty: false,
      baseVersion: 2,
    });
    expect(await listSyncQueue()).not.toContainEqual(
      expect.objectContaining({ nodeId })
    );
    expect(getSyncStatus()).toMatchObject({
      conflictCopyId: null,
      message: null,
    });
    setSyncFocus(null);
  });

  it("merges edits to different paragraphs and pushes the result", async () => {
    const nodeId = freshNodeId();
    const local = "# Essay\n\nFirst paragraph.\n\nSecond paragraph, edited here.\n";
    const merged =
      "# Essay\n\nFirst paragraph, edited in the cloud.\n\nSecond paragraph, edited here.\n";
    await saveLocal(nodeId, local, 1);
    cloudMovedTo(nodeId, CLOUD);
    mockSaveRemote.mockResolvedValueOnce({
      ok: true,
      version: 3,
      updated_at: new Date().toISOString(),
    } as never);

    await syncDocument(nodeId);

    expect(mockCreateConflict).not.toHaveBeenCalled();
    await vi.waitFor(async () =>
      expect(await getLocalDoc(nodeId)).toMatchObject({
        markdown: merged,
        dirty: false,
        baseVersion: 3,
      })
    );
    expect(mockSaveRemote).toHaveBeenLastCalledWith(nodeId, merged, 2, {
      enc: 0,
    });
  });

  it("keeps a conflict copy when both sides edited the same paragraph", async () => {
    const nodeId = freshNodeId();
    const local = "# Essay\n\nFirst paragraph, edited here.\n\nSecond paragraph.\n";
    await saveLocal(nodeId, local, 1);
    cloudMovedTo(nodeId, CLOUD);
    mockCreateConflict.mockResolvedValue({
      ok: true,
      copyId: "conflict-copy",
      created: true,
    });

    await syncDocument(nodeId);

    expect(mockCreateConflict).toHaveBeenCalledWith(nodeId, 1, local, {
      enc: 0,
    });
    expect(await getLocalDoc(nodeId)).toMatchObject({
      markdown: CLOUD,
      dirty: false,
      baseVersion: 2,
    });
  });

  it("keeps a conflict copy when the base version left the history", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, BASE, 1);
    cloudMovedTo(nodeId, CLOUD);
    mockFetchRevision.mockResolvedValue(null);
    mockCreateConflict.mockResolvedValue({
      ok: true,
      copyId: "conflict-copy",
      created: true,
    });

    await syncDocument(nodeId);

    expect(mockCreateConflict).toHaveBeenCalledOnce();
  });
});

describe("settleConflictDoc", () => {
  it("keeps a different cross-tab draft dirty while advancing its base", async () => {
    const nodeId = freshNodeId();
    await saveLocal(nodeId, "newer tab draft", 1);

    const settled = await settleConflictDoc(
      nodeId,
      "preserved conflict",
      "cloud essay",
      4,
      new Date().toISOString()
    );

    expect(settled).toMatchObject({
      markdown: "newer tab draft",
      dirty: true,
      baseVersion: 4,
    });
    expect((await listSyncQueue()).some((item) => item.nodeId === nodeId)).toBe(
      true
    );
  });
});

describe("isAuthError", () => {
  it("classifies auth-shaped failures", () => {
    expect(isAuthError({ code: "PGRST301", message: "JWT expired" })).toBe(true);
    expect(isAuthError({ status: 401, message: "Unauthorized" })).toBe(true);
    expect(isAuthError(new Error("Invalid Refresh Token"))).toBe(true);
    expect(isAuthError(new Error("JWT expired"))).toBe(true);
  });

  it("leaves ordinary failures alone", () => {
    expect(isAuthError(new Error("Failed to fetch"))).toBe(false);
    expect(isAuthError(new Error("Quota exceeded"))).toBe(false);
    expect(isAuthError(null)).toBe(false);
    expect(isAuthError("boom")).toBe(false);
  });
});

describe("fastForwardDocument", () => {
  it("adopts a newer remote version when local is clean", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "old",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 3,
    });
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 5, "newer from phone"));

    const updated = await fastForwardDocument(nodeId);
    expect(updated?.markdown).toBe("newer from phone");
    expect(updated?.baseVersion).toBe(5);

    const local = await getLocalDoc(nodeId);
    expect(local?.markdown).toBe("newer from phone");
    expect(local?.dirty).toBe(false);
  });

  it("never touches a dirty local draft", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "unsynced typing",
      updatedAt: new Date().toISOString(),
      dirty: true,
      baseVersion: 3,
    });

    const updated = await fastForwardDocument(nodeId);
    expect(updated).toBeNull();
    expect(mockFetchRemote).not.toHaveBeenCalled();
    expect((await getLocalDoc(nodeId))?.markdown).toBe("unsynced typing");
  });

  it("is a no-op when remote is not newer", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "same",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 5,
    });
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 5, "same"));

    expect(await fastForwardDocument(nodeId)).toBeNull();
  });

  it("returns null when offline", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "local",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 1,
    });
    mockFetchRemote.mockRejectedValue(new Error("Failed to fetch"));

    expect(await fastForwardDocument(nodeId)).toBeNull();
    expect((await getLocalDoc(nodeId))?.markdown).toBe("local");
  });
});

describe("remote adoption races", () => {
  it("fast-forward keeps a draft staged while the remote was loading", async () => {
    const nodeId = freshNodeId();
    await putLocalDoc({
      nodeId,
      markdown: "old",
      updatedAt: new Date().toISOString(),
      dirty: false,
      baseVersion: 3,
    });
    mockFetchRemote.mockImplementation(async () => {
      // A keystroke lands in IndexedDB mid-fetch.
      await stageLocalEdit(nodeId, "typed during fetch", 3, new Date().toISOString());
      return remoteDoc(nodeId, 5, "newer from phone");
    });

    expect(await fastForwardDocument(nodeId)).toBeNull();
    const local = await getLocalDoc(nodeId);
    expect(local?.markdown).toBe("typed during fetch");
    expect(local?.dirty).toBe(true);
  });

  it("openDocument returns a draft staged while the remote was loading", async () => {
    const nodeId = freshNodeId();
    mockFetchRemote.mockImplementation(async () => {
      await stageLocalEdit(nodeId, "other tab draft", 2, new Date().toISOString());
      return remoteDoc(nodeId, 2, "cloud copy");
    });

    const opened = await openDocument(nodeId);
    expect(opened.markdown).toBe("other tab draft");
    expect(opened.dirty).toBe(true);
    expect((await getLocalDoc(nodeId))?.markdown).toBe("other tab draft");
  });
});

describe("autosave round trips", () => {
  it("does not re-download the essay before saving at a known version", async () => {
    const nodeId = freshNodeId();
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 4, "opened"));
    await openDocument(nodeId);
    mockFetchRemote.mockClear();

    mockSaveRemote.mockResolvedValue({ ok: true, version: 5, sizeBytes: 3 });
    await saveLocal(nodeId, "edit one", 4);
    await syncDocument(nodeId);
    await saveLocal(nodeId, "edit two", 5);
    await syncDocument(nodeId);

    expect(mockFetchRemote).not.toHaveBeenCalled();
    expect(mockSaveRemote).toHaveBeenLastCalledWith(nodeId, "edit two", 5, {
      enc: 0,
    });
  });

  it("asks the server for the storage mode when the base version is unknown", async () => {
    const nodeId = freshNodeId();
    await stageLocalEdit(nodeId, "offline draft", 7, new Date().toISOString());
    mockFetchRemote.mockResolvedValue(remoteDoc(nodeId, 7, "cloud"));
    mockSaveRemote.mockResolvedValue({ ok: true, version: 8, sizeBytes: 3 });

    await syncDocument(nodeId);
    expect(mockFetchRemote).toHaveBeenCalledTimes(1);
    expect((await getLocalDoc(nodeId))?.dirty).toBe(false);
  });
});
