// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = { getSession: 0, select: 0, upsert: 0 };
let stored: unknown = { ntfy: { since: 5, ingested: ["a"] } };

vi.mock("@/lib/supabase/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        calls.getSession += 1;
        return { data: { session: { user: { id: "u1" } } } };
      },
      getUser: async () => {
        throw new Error("client code must not call getUser");
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            calls.select += 1;
            return { data: { capture_state: stored }, error: null };
          },
        }),
      }),
      upsert: async (row: { capture_state: unknown }) => {
        calls.upsert += 1;
        stored = row.capture_state;
        return { error: null };
      },
    }),
  }),
}));

import {
  loadAccountCaptureState,
  resetCaptureStateCache,
  saveAccountCaptureState,
} from "@/lib/capture/accountState";

describe("account capture state network use", () => {
  beforeEach(() => {
    resetCaptureStateCache();
    calls.getSession = 0;
    calls.select = 0;
    calls.upsert = 0;
    stored = { ntfy: { since: 5, ingested: ["a"] } };
  });

  it("shares one read between concurrent loads", async () => {
    const [a, b] = await Promise.all([
      loadAccountCaptureState(),
      loadAccountCaptureState(),
    ]);
    expect(a).toEqual(b);
    expect(calls.select).toBe(1);
  });

  it("skips the write when the cursor did not move", async () => {
    await loadAccountCaptureState();
    await saveAccountCaptureState({ ntfy: { since: 5, ingested: ["a"] } });
    expect(calls.upsert).toBe(0);
    expect(calls.select).toBe(1);
  });

  it("writes a changed cursor and keeps the other integration's", async () => {
    await saveAccountCaptureState({
      pushbullet: { modifiedAfter: 9, ingested: ["p"] },
    });
    expect(calls.upsert).toBe(1);
    expect(stored).toEqual({
      pushbullet: { modifiedAfter: 9, ingested: ["p"] },
      ntfy: { since: 5, ingested: ["a"] },
    });
    // The next load is served from the cache.
    expect(await loadAccountCaptureState()).toEqual(stored);
    expect(calls.select).toBe(1);
  });

  it("serializes concurrent writes from both integrations", async () => {
    await Promise.all([
      saveAccountCaptureState({
        pushbullet: { modifiedAfter: 9, ingested: ["p"] },
      }),
      saveAccountCaptureState({ ntfy: { since: 7, ingested: ["a", "b"] } }),
    ]);
    expect(stored).toEqual({
      pushbullet: { modifiedAfter: 9, ingested: ["p"] },
      ntfy: { since: 7, ingested: ["a", "b"] },
    });
  });
});

describe("capture runtimes", () => {
  const ingest = vi.fn(async () => ({ ingested: 0, initialized: false }));

  beforeEach(() => {
    vi.useFakeTimers();
    ingest.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.doUnmock("@/lib/ntfy/ingest");
    vi.doUnmock("@/lib/ntfy/settings");
  });

  async function startNtfy() {
    vi.doMock("@/lib/ntfy/ingest", () => ({ ingestNtfyMessages: ingest }));
    vi.doMock("@/lib/ntfy/settings", () => ({
      // A token disables the websocket, so only polling is exercised.
      loadNtfySecrets: () => ({
        server: "https://ntfy.sh",
        token: "t",
        topics: [{ topic: "x", channelId: "c" }],
      }),
      NTFY_SECRETS_EVENT: "ntfy-secrets",
    }));
    const { startNtfyCapture } = await import("@/lib/ntfy/runtime");
    return startNtfyCapture();
  }

  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
  }

  it("does not re-pull on every window focus", async () => {
    setVisibility("visible");
    const session = await startNtfy();
    await vi.advanceTimersByTimeAsync(0);
    expect(ingest).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5_000);
    window.dispatchEvent(new Event("focus"));
    expect(ingest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    window.dispatchEvent(new Event("focus"));
    expect(ingest).toHaveBeenCalledTimes(2);
    session.stop();
  });

  it("does not poll while the tab is hidden", async () => {
    setVisibility("hidden");
    const session = await startNtfy();
    await vi.advanceTimersByTimeAsync(0);
    const initial = ingest.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ingest.mock.calls.length).toBe(initial);
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(ingest.mock.calls.length).toBe(initial + 1);
    session.stop();
  });
});
