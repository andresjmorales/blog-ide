import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { ImportCleanupDialog } from "@/components/ImportCleanupDialog";

const BEFORE = "---\ntitle: T\n---\n\nBody text.\n\nSubscribe now\n";
const AFTER = "---\ntitle: T\n---\n\nBody text.\n";

describe("import cleanup dialog", () => {
  let root: Root;
  let host: HTMLDivElement;
  let essay: string;
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal;
  const apply = vi.fn();
  const close = vi.fn();

  beforeEach(async () => {
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ anthropic: "sk-ant-test" }));
    essay = BEFORE;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        signal = init.signal!;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
          { headers: { "content-type": "text/event-stream" } }
        );
      })
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <ImportCleanupDialog
          getMarkdown={() => essay}
          applyMarkdown={apply}
          onClose={close}
        />
      )
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function send(payload: unknown, end = false) {
    await act(async () => {
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
      if (end) stream.close();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  it("shows progress, then changes the essay only once applied", async () => {
    await send({ text: AFTER.slice(0, 25) });
    expect(host.textContent).toContain("words so far");
    await send({ text: AFTER.slice(25) }, true);
    expect(host.querySelector("del")?.textContent).toContain("Subscribe now");
    expect(apply).not.toHaveBeenCalled();
    await act(async () => button("Apply to essay")!.click());
    expect(apply).toHaveBeenCalledExactlyOnceWith(AFTER.trim());
    expect(close).toHaveBeenCalled();
  });

  it("won't overwrite an essay that changed in the meantime", async () => {
    await send({ text: AFTER }, true);
    essay = `${BEFORE}\nSynced from another device.\n`;
    await act(async () => button("Apply to essay")!.click());
    expect(apply).not.toHaveBeenCalled();
    expect(host.textContent).toContain("The essay changed");

    await act(async () => button("Run again")!.click());
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]!.body));
    expect(body.messages[0].content).toContain("Synced from another device.");
  });

  it("offers nothing to apply when the reply was cut off or refused", async () => {
    await send({ text: AFTER.slice(0, 25) });
    await send({ truncated: true }, true);
    expect(host.textContent).toContain("was cut off. Your essay was not changed.");
    expect(button("Apply to essay")).toBeUndefined();
  });

  it("stops the request when closed", async () => {
    expect(button("Stop")).toBeDefined();
    expect(signal.aborted).toBe(false);
    act(() => root.render(null));
    expect(signal.aborted).toBe(true);
  });
});
