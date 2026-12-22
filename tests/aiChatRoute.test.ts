import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/requireUser", () => ({ requireUser: async () => null }));

import { POST } from "@/app/api/ai/chat/route";
import { ANTHROPIC_MODELS } from "@/lib/ai/models";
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
    system?: Array<{ text: string; cache_control?: unknown }>;
    messages: Array<{ role: string; content: unknown }>;
  };
};

let sent: Sent[] = [];
let upstream: () => Response;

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
const sse = (...events: Array<{ type: string } & Record<string, unknown>>) => () =>
  new Response(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")
  );
const textDelta = (text: string) => ({
  type: "content_block_delta",
  delta: { type: "text_delta", text },
});
const stop = (stop_reason: string) => ({ type: "message_delta", delta: { stop_reason } });
const messages = [{ role: "user" as const, content: "hi" }];

describe("Anthropic requests", () => {
  it.each(ANTHROPIC_MODELS)("sends $id with its own settings", async (model) => {
    upstream = json({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
    await chatCompletion({ messages, model: model.id });
    const { body, headers } = sent[0];
    expect(body.model).toBe(model.id);
    expect(body.max_tokens).toBe(16000);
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

  it("streams with more room and caches only the essay prompt", async () => {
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

describe("OpenAI requests", () => {
  it("joins the action guidance to the system prompt", async () => {
    localStorage.setItem("blogide.aiKeys", JSON.stringify({ openai: "sk-test" }));
    upstream = json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    await chatCompletion({ messages, system: "ESSAY", systemAddon: "ACTION" });
    expect(sent[0].body.messages[0]).toEqual({
      role: "system",
      content: "ESSAY\n\nACTION",
    });
    expect(sent[0].body.fallbacks).toBeUndefined();
  });
});

describe("replies that must not pass for a result", () => {
  it("rejects a refusal", async () => {
    upstream = json({ content: [], stop_reason: "refusal" });
    const reply = chatCompletion({ messages });
    await expect(reply).rejects.toBeInstanceOf(UnusableReplyError);
    await expect(reply).rejects.toThrow(/declined/);
  });

  it("rejects a refusal partway through a stream", async () => {
    upstream = sse(textDelta("Half"), stop("refusal"));
    const reply = chatCompletionStream({ messages, onDelta: () => {} });
    await expect(reply).rejects.toBeInstanceOf(UnusableReplyError);
    await expect(reply).rejects.toThrow(/declined/);
  });

  it("rejects empty replies", async () => {
    upstream = json({ content: [], stop_reason: "end_turn" });
    await expect(chatCompletion({ messages })).rejects.toThrow(/empty reply/);
    upstream = sse(stop("max_tokens"));
    await expect(
      chatCompletionStream({ messages, onDelta: () => {} })
    ).rejects.toThrow(/length limit/);
  });

  it("rejects a cut-off reply unless the caller handles it", async () => {
    upstream = json({
      content: [{ type: "text", text: "Half an essay" }],
      stop_reason: "max_tokens",
    });
    await expect(chatCompletion({ messages })).rejects.toThrow(/cut off/);
    const onTruncated = vi.fn();
    await expect(chatCompletion({ messages, onTruncated })).resolves.toBe("Half an essay");
    expect(onTruncated).toHaveBeenCalledOnce();
  });
});
