import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/requireUser", () => ({ requireUser: async () => null }));

import { POST } from "@/app/api/ai/chat/route";
import { ANTHROPIC_MODELS, modelLabel } from "@/lib/ai/models";
import {
  chatCompletion,
  chatCompletionStream,
  UnusableReplyError,
} from "@/lib/ai/client";

type Sent = {
  headers: Record<string, string>;
  body: {
    model: string;
    max_tokens?: number;
    output_config?: { effort: string };
    fallbacks?: string;
    reasoning_effort?: string;
    stream_options?: { include_usage: boolean };
    system?: Array<{ text: string; cache_control?: unknown }>;
    messages: Array<{ role: string; content: unknown }>;
  };
};

let sent: Sent[] = [];
let upstream: () => Response;

/** Calls the route directly without streaming, as nothing in the app does now. */
async function postWhole() {
  return POST(
    new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "x-api-key": "sk-ant-test" },
      body: JSON.stringify({ provider: "anthropic", messages }),
    })
  );
}

/** Browser → our route → fake provider, all through the real code. */
beforeEach(() => {
  sent = [];
  localStorage.setItem("blogide.aiKeys", JSON.stringify({ anthropic: "sk-ant-test" }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/ai/chat") {
      return POST(
        new Request("http://localhost/api/ai/chat", {
          method: "POST",
          headers: init.headers,
          body: init.body,
        })
      );
    }
    sent.push({
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    return upstream();
  });
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

const json = (payload: unknown) => () => new Response(JSON.stringify(payload));
const sse = (...events: Array<{ type?: string } & Record<string, unknown>>) => () =>
  new Response(
    events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("")
  );
const textDelta = (text: string) => ({
  type: "content_block_delta",
  delta: { type: "text_delta", text },
});
const stop = (stop_reason: string) => ({ type: "message_delta", delta: { stop_reason } });
const messages = [{ role: "user" as const, content: "hi" }];

describe("Anthropic requests", () => {
  it.each(ANTHROPIC_MODELS)("sends $id with its own settings", async (model) => {
    upstream = sse(textDelta("ok"), stop("end_turn"));
    await chatCompletion({ messages, model: model.id });
    const { body, headers } = sent[0];
    expect(body.model).toBe(model.id);
    expect(body.max_tokens).toBe(64000);
    expect(body.output_config).toEqual({ effort: model.effort });
    expect(body.fallbacks).toBe(model.refusalFallback ? "default" : undefined);
    expect(headers["anthropic-beta"]).toBe(
      model.refusalFallback ? "server-side-fallback-2026-07-01" : undefined
    );
  });

  it("offers no fallback for Haiku, which has none", () => {
    const haiku = ANTHROPIC_MODELS.filter((m) => m.id.includes("haiku"));
    expect(haiku.map((m) => m.refusalFallback)).toEqual([false]);
  });

  it("uses the saved thinking level instead of the model's own", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test", anthropicEffort: "low" })
    );
    upstream = sse(textDelta("ok"), stop("end_turn"));
    await chatCompletion({ messages, model: "claude-fable-5-2" });
    expect(sent[0].body.output_config).toEqual({ effort: "low" });

    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ anthropic: "sk-ant-test", anthropicEffort: "bogus" })
    );
    await chatCompletion({ messages, model: "claude-fable-5-2" });
    expect(sent[1].body.output_config).toEqual({ effort: "high" });
  });

  it("streams and caches only the essay prompt", async () => {
    upstream = sse(
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "" } },
      textDelta("Hel"),
      textDelta("lo"),
      stop("end_turn")
    );
    const reply = await chatCompletionStream({
      messages,
      system: "ESSAY",
      systemAddon: "ACTION",
      onDelta: () => {},
    });
    expect(reply).toBe("Hello");
    expect(sent[0].body.max_tokens).toBe(64000);
    expect(sent[0].body.system).toEqual([
      { type: "text", text: "ESSAY", cache_control: { type: "ephemeral" } },
      { type: "text", text: "ACTION" },
    ]);
  });
});

describe("reply usage", () => {
  const start = (model: string) => ({
    type: "message_start",
    message: {
      model,
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 300,
        output_tokens: 1,
      },
    },
  });

  it("totals input and reports who answered", async () => {
    upstream = sse(
      start("claude-sonnet-5-6"),
      textDelta("ok"),
      { ...stop("end_turn"), usage: { output_tokens: 42 } },
      { type: "message_stop" }
    );
    const onUsage = vi.fn();
    await chatCompletionStream({ messages, onDelta: () => {}, onUsage });
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      model: "claude-sonnet-5-6",
      inputTokens: 330,
      cachedTokens: 300,
      outputTokens: 42,
    });
  });

  it("names the model that took over partway", async () => {
    upstream = sse(
      start("claude-sonnet-5-6"),
      textDelta("Half, "),
      {
        type: "content_block_start",
        content_block: {
          type: "fallback",
          from: { model: "claude-sonnet-5-6" },
          to: { model: "claude-sonnet-5-5" },
        },
      },
      textDelta("then the rest."),
      stop("end_turn"),
      { type: "message_stop" }
    );
    const onUsage = vi.fn();
    const reply = await chatCompletionStream({ messages, onDelta: () => {}, onUsage });
    expect(reply).toBe("Half, then the rest.");
    expect(onUsage.mock.calls[0][0].model).toBe("claude-sonnet-5-5");
  });
});

describe("OpenAI requests", () => {
  it("joins the action guidance to the system prompt", async () => {
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ openai: "sk-test" }));
    upstream = () =>
      new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    await chatCompletion({ messages, system: "ESSAY", systemAddon: "ACTION" });
    expect(sent[0].body.messages[0]).toEqual({
      role: "developer",
      content: "ESSAY\n\nACTION",
    });
    expect(sent[0].body.model).toBe("gpt-6-luna");
    expect(sent[0].body.fallbacks).toBeUndefined();
    expect(sent[0].body).not.toHaveProperty("reasoning_effort");
  });

  it("sends the saved thinking level and reports usage", async () => {
    localStorage.setItem(
      "blogide.aiKeys",
      JSON.stringify({ openai: "sk-test", openaiEffort: "high", anthropicEffort: "low" })
    );
    const model = "gpt-6-luna-2026-10-14";
    upstream = sse(
      { model, choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage: null },
      {
        model,
        choices: [],
        usage: {
          prompt_tokens: 330,
          completion_tokens: 42,
          prompt_tokens_details: { cached_tokens: 300 },
        },
      }
    );
    const onUsage = vi.fn();
    await chatCompletionStream({ messages, onDelta: () => {}, onUsage });
    expect(sent[0].body.reasoning_effort).toBe("high");
    expect(sent[0].body.stream_options).toEqual({ include_usage: true });
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      model,
      inputTokens: 330,
      cachedTokens: 300,
      outputTokens: 42,
    });
    expect(modelLabel(model)).toBe("GPT-6 Luna");
  });
});

describe("replies that must not pass for a result", () => {
  it("rejects a refusal", async () => {
    upstream = sse(stop("refusal"));
    const reply = chatCompletion({ messages });
    await expect(reply).rejects.toBeInstanceOf(UnusableReplyError);
    await expect(reply).rejects.toThrow(/declined/);
  });

  it("reports a refusal without streaming too", async () => {
    upstream = json({ content: [], stop_reason: "refusal" });
    const response = await postWhole();
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ refused: true });
    expect(sent[0].body.max_tokens).toBe(16000);
  });

  it("rejects a refusal partway through a stream", async () => {
    upstream = sse(textDelta("Half"), stop("refusal"));
    const reply = chatCompletionStream({ messages, onDelta: () => {} });
    await expect(reply).rejects.toBeInstanceOf(UnusableReplyError);
    await expect(reply).rejects.toThrow(/declined/);
  });

  it("rejects empty replies", async () => {
    upstream = sse(stop("end_turn"));
    await expect(chatCompletion({ messages })).rejects.toThrow(/empty reply/);
    upstream = sse(stop("max_tokens"));
    await expect(
      chatCompletionStream({ messages, onDelta: () => {} })
    ).rejects.toThrow(/length limit/);
  });

  it("rejects a cut-off reply unless the caller handles it", async () => {
    upstream = sse(textDelta("Half an essay"), stop("max_tokens"));
    await expect(chatCompletion({ messages })).rejects.toThrow(/cut off/);
    const onTruncated = vi.fn();
    await expect(chatCompletion({ messages, onTruncated })).resolves.toBe("Half an essay");
    expect(onTruncated).toHaveBeenCalledOnce();
  });
});

describe("stopping a reply", () => {
  it.each(["anthropic", "openai"])("stops %s too, so it stops billing", async (provider) => {
    let chunks = 0;
    const cancelled = vi.fn();
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      signal = init.signal;
      return new Response(
        new ReadableStream({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 2));
            chunks += 1;
            const event =
              provider === "anthropic"
                ? textDelta("word ")
                : { choices: [{ delta: { content: "word " } }] };
            controller.enqueue(
              new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
            );
          },
          cancel: cancelled,
        })
      );
    });
    const abort = new AbortController();
    const response = await POST(
      new Request("http://localhost/api/ai/chat", {
        method: "POST",
        headers: { "x-api-key": "k" },
        signal: abort.signal,
        body: JSON.stringify({ provider, messages, stream: true }),
      })
    );
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    const atStop = chunks;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(cancelled).toHaveBeenCalledOnce();
    expect(chunks).toBeLessThanOrEqual(atStop + 1);
    abort.abort();
    expect(signal?.aborted).toBe(true);
  });
});

describe("Library PDFs in a message", () => {
  const pdfBase64 = btoa("%PDF-1.7 tiny");
  const withPdfs = (parts: unknown[]) => [
    { role: "user" as const, content: [...parts, { type: "text", text: "Summarize it" }] },
  ] as Parameters<typeof chatCompletion>[0]["messages"];

  it("passes a PDF link and an inline PDF to Anthropic as documents", async () => {
    upstream = sse(textDelta("ok"), stop("end_turn"));
    await chatCompletion({
      messages: withPdfs([
        { type: "document", source: "url", url: "https://store.example/a.pdf?token=x", title: "A.pdf" },
        { type: "document", source: "base64", mediaType: "application/pdf", data: pdfBase64, title: "B.pdf" },
      ]),
    });
    expect(sent[0].body.messages[0].content).toEqual([
      { type: "document", title: "A.pdf", source: { type: "url", url: "https://store.example/a.pdf?token=x" } },
      {
        type: "document",
        title: "B.pdf",
        source: { type: "base64", media_type: "application/pdf", data: pdfBase64 },
      },
      { type: "text", text: "Summarize it" },
    ]);
  });

  it("drops malformed PDFs and caps them per request", async () => {
    upstream = sse(textDelta("ok"), stop("end_turn"));
    const good = { type: "document", source: "base64", mediaType: "application/pdf", data: pdfBase64, title: "ok.pdf" };
    await chatCompletion({
      messages: withPdfs([
        { type: "document", source: "url", url: "http://insecure.example/a.pdf", title: "x" },
        { type: "document", source: "base64", mediaType: "text/html", data: pdfBase64, title: "x" },
        { type: "document", source: "base64", mediaType: "application/pdf", data: "not base64!", title: "x" },
        good,
        good,
        good,
        good,
        good,
      ]),
    });
    const content = sent[0].body.messages[0].content as Array<{ type: string }>;
    expect(content.filter((part) => part.type === "document")).toHaveLength(4);
  });

  it("sends inline PDFs to OpenAI as files and notes links it can't take", async () => {
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ openai: "sk-test" }));
    upstream = () =>
      new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    await chatCompletion({
      messages: withPdfs([
        { type: "document", source: "base64", mediaType: "application/pdf", data: pdfBase64, title: "B.pdf" },
        { type: "document", source: "url", url: "https://store.example/a.pdf", title: "A.pdf" },
      ]),
    });
    expect(sent[0].body.messages[0].content).toEqual([
      {
        type: "file",
        file: { filename: "B.pdf", file_data: `data:application/pdf;base64,${pdfBase64}` },
      },
      { type: "text", text: "[The PDF “A.pdf” was attached but could not be sent to this provider.]" },
      { type: "text", text: "Summarize it" },
    ]);
  });
});
