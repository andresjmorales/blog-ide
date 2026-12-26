import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { AiSidebar } from "@/components/AiSidebar";
import { EditorPrefsProvider } from "@/components/EditorPrefsContext";
import { actionUserPrompt } from "@/lib/ai/actions";
import { mergePrefs } from "@/lib/settings";

describe("AI sidebar per-essay chats", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("keeps each essay's chat and restores it when you switch back", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ text: "Reply for A" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (key: string, label: string) =>
      root!.render(
        <AiSidebar
          essayAvailable
          essayKey={key}
          essayLabel={label}
          getDocumentMarkdown={() => `# ${label}\n\nBody.\n`}
        />
      );
    await act(async () => render("a", "Essay A"));
    expect(host.textContent).toContain("Essay A");

    const textarea = host.querySelector("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!;
      setter.call(textarea, "Question about A");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host!.querySelector("form")!.requestSubmit();
    });
    await act(async () => {});
    expect(host.textContent).toContain("Reply for A");

    await act(async () => render("b", "Essay B"));
    expect(host.textContent).not.toContain("Reply for A");
    expect(host.textContent).toContain("Essay B");

    await act(async () => render("a", "Essay A"));
    expect(host.textContent).toContain("Question about A");
    expect(host.textContent).toContain("Reply for A");
  });
});

describe("proofread preset", () => {
  it("asks for one patch per fix and no style changes", () => {
    const prompt = actionUserPrompt("proofread", "selection");
    expect(prompt).toContain("SEARCH/REPLACE");
    expect(prompt).toMatch(/Do not change style/);
  });
});

describe("follow-ups after applying edits", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("tells the model which suggested edits were applied", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    const replies = [
      "Typo:\n<<<SEARCH\nteh cat\n===\nthe cat\n>>>REPLACE\nTypo:\n<<<SEARCH\nteh dog\n===\nthe dog\n>>>REPLACE",
      "Looks clean now.",
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ text: replies.shift() }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    let essay = "# T\n\nteh cat and teh dog.\n";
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
            essay = next;
          }}
        />
      )
    );
    const type = async (text: string) => {
      const textarea = host!.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
          .set!.call(textarea, text);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => host!.querySelector("form")!.requestSubmit());
      await act(async () => {});
    };
    await type("Proofread please");
    const apply = [...host.querySelectorAll(".ai-patch button")].find(
      (b) => b.textContent === "Apply"
    ) as HTMLButtonElement;
    await act(async () => apply.click());
    expect(essay).toContain("the cat");
    await type("Anything else?");
    const last = bodies.at(-1)!.messages.at(-1)!;
    expect(last.content).toContain("the writer applied 1 of your 2 suggested edits");
    expect(last.content).toContain("Anything else?");
  });
});

describe("AI chat across a reload", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([
    ["closes quietly by default", false],
    ["asks before closing when Settings says to", true],
  ])("restores this tab's chat after remounting and %s", async (_, asks) => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    let reply = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            reply = () => resolve(Response.json({ text: "Remembered reply" }));
          })
      )
    );
    const asksToLeave = () => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      return unload.defaultPrevented;
    };
    const mount = async () => {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () =>
        root!.render(
          <EditorPrefsProvider
            prefs={mergePrefs({ confirmCloseAiChats: asks })}
            updatePrefs={() => {}}
          >
            <AiSidebar essayAvailable essayKey="a" getDocumentMarkdown={() => "# A\n"} />
          </EditorPrefsProvider>
        )
      );
    };
    await mount();
    const textarea = host!.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(textarea, "First question");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(asksToLeave()).toBe(false);
    await act(async () => host!.querySelector("form")!.requestSubmit());
    // Leaving now would cut the reply off, whatever the setting.
    expect(asksToLeave()).toBe(true);
    await act(async () => reply());
    expect(host!.textContent).toContain("Remembered reply");

    expect(asksToLeave()).toBe(asks);

    act(() => root?.unmount());
    host?.remove();
    await mount();
    expect(host!.textContent).toContain("First question");
    expect(host!.textContent).toContain("Remembered reply");
  });
});

describe("replies with no usable text", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("shows a refusal, drops the partial reply, and doesn't resend it", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    const bodies: Array<{ messages: Array<{ role: string }> }> = [];
    const replies = [
      () =>
        new Response(
          'data: {"text":"Half an ans"}\n\ndata: {"error":"Declined.","refused":true}\n\n',
          { headers: { "content-type": "text/event-stream" } }
        ),
      () => Response.json({ text: "Fine now." }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return replies.shift()!();
      })
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar
          essayAvailable
          essayKey="a"
          getDocumentMarkdown={() => "# A\n\n![x](https://e.example/x.png)\n"}
        />
      )
    );
    const images = [...host.querySelectorAll("label")]
      .find((label) => label.textContent === "Images")!
      .querySelector("input")!;
    await act(async () => images.click());
    const type = async (text: string) => {
      const textarea = host!.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
          .set!.call(textarea, text);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => host!.querySelector("form")!.requestSubmit());
      await act(async () => {});
    };
    await type("First");
    // A refusal isn't an image download failure, so it isn't retried.
    expect(bodies).toHaveLength(1);
    expect(host.textContent).toContain("Declined.");
    expect(host.textContent).not.toContain("Half an ans");
    expect(host.querySelector(".ai-thinking")).toBeNull();

    await type("Second");
    expect(host.textContent).toContain("Fine now.");
    expect(bodies[1].messages.map((m) => m.role)).toEqual(["user", "user"]);
  });

  it("says when another model answered, and what the reply used", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const usage = {
          model: "claude-sonnet-5-5",
          inputTokens: 1330,
          cachedTokens: 1300,
          outputTokens: 42,
        };
        return new Response(
          `data: {"text":"Notes."}\n\ndata: ${JSON.stringify({ usage })}\n\n`,
          { headers: { "content-type": "text/event-stream" } }
        );
      })
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar essayAvailable essayKey="a" getDocumentMarkdown={() => "# A\n"} />
      )
    );
    const critique = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Critique"
    )!;
    await act(async () => critique.click());
    await act(async () => {});
    expect(host.textContent).toContain(
      "Sonnet 5.6's safety filter declined this, so Sonnet 5.5 answered."
    );
    expect(host.textContent).toContain("1,330 tokens in (1,300 cached) · 42 out");
  });

  it("sends action guidance apart from the essay prompt", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    const bodies: Array<{ system: string; systemAddon?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ text: "Notes." });
      })
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar essayAvailable essayKey="a" getDocumentMarkdown={() => "# A\n\nBody.\n"} />
      )
    );
    for (const label of ["Proofread", "Critique"]) {
      const chip = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === label
      )!;
      await act(async () => chip.click());
      await act(async () => {});
    }
    expect(bodies).toHaveLength(2);
    expect(bodies[0].system).toContain("Body.");
    expect(bodies[1].system).toBe(bodies[0].system);
    expect(bodies[0].systemAddon).toContain("proofread request");
    expect(bodies[1].systemAddon).toContain("critique request");
  });
});

describe("@-mentioning a Notes channel", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  function type(textarea: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    setter.call(textarea, value);
    textarea.setSelectionRange(value.length, value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("picks a channel with @ and sends its newest notes with the message", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ text: "Folded them in." }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    const loadChannelMarkdown = vi.fn(
      async () => "- [2026-12-24 08:15] tie the ending back to the opening\n"
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar
          essayAvailable
          essayKey="a"
          essayLabel="Essay A"
          getDocumentMarkdown={() => "# Essay A\n\nBody.\n"}
          notesChannels={[
            { id: "g", name: "general" },
            { id: "r", name: "reading" },
          ]}
          loadChannelMarkdown={loadChannelMarkdown}
        />
      )
    );
    expect(host.textContent).toContain("Type @ to add a Notes channel");

    const textarea = host.querySelector("textarea")!;
    await act(async () => type(textarea, "Use my notes in @ge"));
    const options = host.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain("@general");

    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    expect(textarea.value).toBe("Use my notes in @general ");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(host.querySelector('[aria-label="Remove @general"]')).not.toBeNull();

    await act(async () => {
      host!.querySelector("form")!.requestSubmit();
    });
    await act(async () => {});

    expect(loadChannelMarkdown).toHaveBeenCalledWith("g");
    const sent = bodies[0].messages.at(-1)!;
    expect(sent.role).toBe("user");
    expect(String(sent.content)).toContain('<notes channel="general" notes="1">');
    expect(String(sent.content)).toContain("tie the ending back to the opening");
    expect(String(sent.content)).toMatch(/Use my notes in @general\s*$/);
    expect(host.textContent).toContain("@general · 1 note");
    expect(host.textContent).toContain("Folded them in.");
    // Chips clear once the message is sent.
    expect(host.querySelector('[aria-label="Remove @general"]')).toBeNull();
  });
});

describe("@-mentioning a Library PDF", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  function type(textarea: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    setter.call(textarea, value);
    textarea.setSelectionRange(value.length, value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("sends the PDF as a document and again on the follow-up", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test-key-1234" })
    );
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ text: "Read it." }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    const loadPdfPart = vi.fn(async (_id: string, options: { preferUrl: boolean }) => ({
      type: "document" as const,
      source: "url" as const,
      url: `https://store.example/smith.pdf?fresh=${options.preferUrl}`,
      title: "Smith 2020.pdf",
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <AiSidebar
          essayAvailable
          essayKey="a"
          essayLabel="Essay A"
          getDocumentMarkdown={() => "# Essay A\n\nBody.\n"}
          notesChannels={[{ id: "g", name: "general" }]}
          loadChannelMarkdown={async () => ""}
          libraryPdfs={[{ id: "p1", name: "Smith 2020.pdf" }]}
          loadPdfPart={loadPdfPart}
        />
      )
    );
    const textarea = host.querySelector("textarea")!;
    await act(async () => type(textarea, "What does @smi"));
    const option = host.querySelector('[role="option"]')!;
    expect(option.textContent).toContain("@Smith-2020");
    expect(option.textContent).toContain("Library PDF");
    await act(async () => {
      option.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => type(textarea, `${textarea.value}say?`));
    await act(async () => {
      host!.querySelector("form")!.requestSubmit();
    });
    await act(async () => {});

    expect(loadPdfPart).toHaveBeenCalledWith("p1", { preferUrl: true });
    const first = bodies[0].messages.at(-1)!.content as Array<{ type: string; text?: string }>;
    expect(first[0]).toMatchObject({ type: "document", title: "Smith 2020.pdf" });
    expect(first.at(-1)!.text).toContain("“Smith 2020.pdf”");
    expect(first.at(-1)!.text).toContain("What does @Smith-2020 say?");
    expect(host.textContent).toContain("@Smith-2020 · PDF");

    await act(async () => type(textarea, "And the conclusion?"));
    await act(async () => {
      host!.querySelector("form")!.requestSubmit();
    });
    await act(async () => {});
    const resent = bodies[1].messages[0].content as Array<{ type: string }>;
    expect(resent[0]).toMatchObject({ type: "document" });
    expect(typeof bodies[1].messages.at(-1)!.content).toBe("string");
    expect(loadPdfPart).toHaveBeenCalledTimes(2);
  });
});
