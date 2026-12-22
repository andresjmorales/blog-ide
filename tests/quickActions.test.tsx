import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act, useState } from "react";
import { AiSidebar } from "@/components/AiSidebar";
import { EditorPrefsProvider } from "@/components/EditorPrefsContext";
import { MAX_CUSTOM_ACTIONS, normalizeCustomActions } from "@/lib/ai/customActions";
import { mergePrefs, type EditorPrefs } from "@/lib/settings";

const FACT_CHECK = { id: "a", label: "Fact-check", prompt: "List claims that need a source." };

describe("saved quick actions", () => {
  it("drops unusable entries and trims the rest", () => {
    expect(
      mergePrefs({
        aiActions: [
          { ...FACT_CHECK, label: "  Fact-check " },
          { ...FACT_CHECK, prompt: "Same id" },
          { id: "b", label: "No prompt", prompt: "  " },
          null,
          "junk",
        ] as unknown as EditorPrefs["aiActions"],
      }).aiActions
    ).toEqual([FACT_CHECK]);
    expect(normalizeCustomActions("junk")).toEqual([]);
    expect(
      normalizeCustomActions(
        Array.from({ length: 20 }, (_, i) => ({ ...FACT_CHECK, id: `${i}` }))
      )
    ).toHaveLength(MAX_CUSTOM_ACTIONS);
  });
});

describe("quick actions in the sidebar", () => {
  let host: HTMLDivElement;
  let root: Root;
  let selection: { text: string } | null;
  const bodies: Array<{ system: string; messages: Array<{ content: string }> }> = [];

  function App({ initial }: { initial: EditorPrefs }) {
    const [prefs, setPrefs] = useState(initial);
    return (
      <EditorPrefsProvider
        prefs={mergePrefs(prefs)}
        updatePrefs={(patch) => setPrefs((p) => ({ ...p, ...patch }))}
      >
        <AiSidebar
          essayAvailable
          essayKey="a"
          getDocumentMarkdown={() => "# My essay\n"}
          getSelection={() => selection as never}
        />
      </EditorPrefsProvider>
    );
  }

  beforeEach(() => {
    selection = null;
    bodies.length = 0;
    sessionStorage.clear();
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ anthropic: "sk-ant-test" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response('data: {"text":"Done."}\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
      })
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
    );
  const click = async (name: string) => {
    await act(async () => button(name)!.click());
    await act(async () => {});
  };
  async function type(selector: string, value: string) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
    await act(async () => {
      setter.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("sends the saved prompt with the essay, showing only the name", async () => {
    await act(async () => root.render(<App initial={{ aiActions: [FACT_CHECK] }} />));
    await click("Fact-check");
    expect(bodies[0].messages.at(-1)!.content).toBe(FACT_CHECK.prompt);
    expect(bodies[0].system).toContain("# My essay");
    expect(host.textContent).toContain("Done.");
    expect(host.textContent).not.toContain(FACT_CHECK.prompt);

    await click("Retry");
    expect(bodies[1].messages).toEqual(bodies[0].messages);
    expect(host.textContent).not.toContain(FACT_CHECK.prompt);
  });

  it("works on the selected passage when there is one", async () => {
    selection = { text: "A chosen passage." };
    await act(async () => root.render(<App initial={{ aiActions: [FACT_CHECK] }} />));
    await click("Fact-check");
    expect(bodies[0].system).toContain("Selected passage:\n---\nA chosen passage.");
  });

  it("adds, edits and deletes actions", async () => {
    await act(async () => root.render(<App initial={{}} />));
    await click("Add or edit your own quick actions");
    expect((button("Add action") as HTMLButtonElement).disabled).toBe(true);
    await type('[role="dialog"] input', "Hooks");
    await type('[role="dialog"] textarea', "Suggest three opening lines.");
    await click("Add action");

    await click("Edit Hooks");
    await type('[role="dialog"] input', "Openers");
    await click("Save changes");
    await click("Close");
    await click("Openers");
    expect(bodies[0].messages[0].content).toBe("Suggest three opening lines.");

    await click("Add or edit your own quick actions");
    const confirm = vi.fn().mockReturnValueOnce(false);
    vi.stubGlobal("confirm", confirm);
    await click("Delete Openers");
    expect(button("Edit Openers")).toBeDefined();
    confirm.mockReturnValueOnce(true);
    await click("Delete Openers");
    await click("Close");
    expect(button("Openers")).toBeUndefined();
  });
});
