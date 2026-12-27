import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { AiSidebar } from "@/components/AiSidebar";
import { parseBody, serializeBody } from "@/lib/markdown/pipeline";

const REPLY = `Adds the paragraph:
<<<SEARCH
Opening.
===
Opening, longer.[^3]
>>>REPLACE
Adds the source:
<<<SEARCH
[^2]: Catechism.
===
[^2]: Catechism.
[^3]: Foster.
>>>REPLACE
Replaces the placeholder:
<<<SEARCH
Placeholder.[^2]
===
Ambrose wrote.[^2]
>>>REPLACE`;

const ESSAY =
  "Opening.\n\nMiddle.[^1]\n\nPlaceholder.[^2]\n\n[^1]: Note one.\n[^2]: Catechism.";

describe("applying a reply that adds a footnote", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("applies every edit one by one, and again after Undo", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: REPLY })));
    let essay = ESSAY;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar
          essayAvailable
          essayKey="a"
          getDocumentMarkdown={() => essay}
          onApplyMarkdown={(next) => {
            // The editor renumbers footnotes by first appearance.
            essay = serializeBody(parseBody(next));
          }}
        />
      )
    );
    const button = (label: string) =>
      [...host!.querySelectorAll("button")].find((b) => b.textContent === label)!;
    await act(async () => button("Critique").click());
    await act(async () => {});

    const applyAllInTurn = async () => {
      for (let i = 0; i < 3; i += 1) await act(async () => button("Apply").click());
      expect(host!.textContent).not.toContain("Not found in essay");
      expect(essay).toBe(
        "Opening, longer.[^1]\n\nMiddle.[^2]\n\nAmbrose wrote.[^3]\n\n" +
          "[^1]: Foster.\n[^2]: Note one.\n[^3]: Catechism."
      );
    };
    await applyAllInTurn();
    await act(async () => button("Undo").click());
    expect(essay).toBe(ESSAY);
    await applyAllInTurn();
  });
});
