import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase/requireUser";
import {
  ANTHROPIC_MODELS,
  defaultModelForProvider,
  EFFORT_CHOICES,
  resolveModel,
} from "@/lib/ai/models";
import type { AiProvider } from "@/lib/ai/keys";

export const runtime = "nodejs";

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; source: "url"; url: string }
  | { type: "image"; source: "base64"; mediaType: string; data: string }
  | { type: "document"; source: "url"; url: string; title: string }
  | { type: "document"; source: "base64"; mediaType: "application/pdf"; data: string; title: string };

type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: string | ContentPart[];
};

/**
 * Room for a full-essay rewrite without cutting off mid-document. Claude's
 * thinking counts toward the limit too. Requests that don't stream stay lower
 * so they finish before HTTP timeouts.
 */
const MAX_OUTPUT_TOKENS = 16000;
const MAX_STREAM_OUTPUT_TOKENS = 64000;
const REFUSAL_ERROR =
  "Claude's safety filter declined this request. Try rewording it or picking another model.";
const MAX_IMAGES_PER_REQUEST = 20;
const IMAGE_MEDIA = /^image\/(png|jpeg|gif|webp)$/;
/** Library PDFs @-mentioned in the chat (see lib/ai/pdfs.ts). */
const MAX_DOCUMENTS_PER_REQUEST = 4;
/** About 3.4 MB of PDF once decoded; larger ones go by URL. */
const MAX_DOCUMENT_BASE64_CHARS = 4_600_000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

type PartBudget = { images: number; documents: number };

function newBudget(): PartBudget {
  return { images: MAX_IMAGES_PER_REQUEST, documents: MAX_DOCUMENTS_PER_REQUEST };
}

function documentTitle(value: unknown): string {
  const title = typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").trim() : "";
  return (title || "document.pdf").slice(0, 200);
}

/** Keep well-formed parts only; cap images and PDFs so a request can't balloon. */
function sanitizeParts(content: ChatMessage["content"], budget: PartBudget): ContentPart[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const parts: ContentPart[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "document") {
      if (budget.documents <= 0) continue;
      const title = documentTitle(part.title);
      if (part.source === "url" && typeof part.url === "string" && /^https:\/\//i.test(part.url)) {
        parts.push({ type: "document", source: "url", url: part.url, title });
        budget.documents -= 1;
      } else if (
        part.source === "base64" &&
        part.mediaType === "application/pdf" &&
        typeof part.data === "string" &&
        part.data.length <= MAX_DOCUMENT_BASE64_CHARS &&
        BASE64_RE.test(part.data)
      ) {
        parts.push({ type: "document", source: "base64", mediaType: "application/pdf", data: part.data, title });
        budget.documents -= 1;
      }
      continue;
    }
    if (part.type !== "image" || budget.images <= 0) continue;
    if (part.source === "url" && typeof part.url === "string" && /^https:\/\//i.test(part.url)) {
      parts.push({ type: "image", source: "url", url: part.url });
      budget.images -= 1;
    } else if (
      part.source === "base64" &&
      typeof part.data === "string" &&
      typeof part.mediaType === "string" &&
      IMAGE_MEDIA.test(part.mediaType)
    ) {
      parts.push({ type: "image", source: "base64", mediaType: part.mediaType, data: part.data });
      budget.images -= 1;
    }
  }
  return parts;
}

function textOf(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function anthropicMessages(body: Body) {
  const budget = newBudget();
  return body.messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      if (typeof m.content === "string" || m.role === "assistant") {
        return { role: m.role, content: textOf(m.content) };
      }
      return {
        role: m.role,
        content: sanitizeParts(m.content, budget).map((part) => {
          if (part.type === "text") return { type: "text", text: part.text };
          if (part.type === "document") {
            return {
              type: "document",
              title: part.title,
              source:
                part.source === "url"
                  ? { type: "url", url: part.url }
                  : { type: "base64", media_type: part.mediaType, data: part.data },
            };
          }
          return part.source === "url"
            ? { type: "image", source: { type: "url", url: part.url } }
            : {
                type: "image",
                source: { type: "base64", media_type: part.mediaType, data: part.data },
              };
        }),
      };
    });
}

/**
 * System prompt as a cached block: the essay context repeats every turn.
 * The per-action addon follows it uncached, so switching actions still hits.
 */
function anthropicSystem(body: Body) {
  const system =
    body.system ||
    textOf(body.messages.find((m) => m.role === "system")?.content ?? "") ||
    undefined;
  const blocks: Array<{
    type: "text";
    text: string;
    cache_control?: { type: "ephemeral" };
  }> = [];
  if (system) {
    blocks.push({ type: "text", text: system, cache_control: { type: "ephemeral" } });
  }
  if (body.systemAddon) blocks.push({ type: "text", text: body.systemAddon });
  return blocks.length > 0 ? blocks : undefined;
}

/** The writer's thinking level, or undefined for the model's own. */
function chosenEffort(body: Body) {
  return EFFORT_CHOICES.find((choice) => choice.id === body.effort)?.id;
}

function anthropicRequest(
  apiKey: string,
  body: Body,
  model: string,
  signal: AbortSignal
): RequestInit {
  const option = ANTHROPIC_MODELS.find((m) => m.id === model) ?? ANTHROPIC_MODELS[0];
  const effort = chosenEffort(body) ?? option.effort;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  };
  if (option.refusalFallback) {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
  }
  return {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: option.id,
      max_tokens: body.stream ? MAX_STREAM_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS,
      output_config: { effort },
      ...(option.refusalFallback ? { fallbacks: "default" } : {}),
      system: anthropicSystem(body),
      messages: anthropicMessages(body),
      ...(body.stream ? { stream: true } : {}),
    }),
  };
}

function openAiMessages(body: Body) {
  const budget = newBudget();
  const messages: Array<{ role: string; content: unknown }> = body.messages.map((m) => {
    if (typeof m.content === "string" || m.role !== "user") {
      return { role: m.role, content: textOf(m.content) };
    }
    return {
      role: m.role,
      content: sanitizeParts(m.content, budget).map((part) => {
        if (part.type === "text") return { type: "text", text: part.text };
        if (part.type === "document") {
          // Chat Completions takes PDFs inline only; the client sends base64.
          return part.source === "base64"
            ? {
                type: "file",
                file: {
                  filename: part.title,
                  file_data: `data:application/pdf;base64,${part.data}`,
                },
              }
            : {
                type: "text",
                text: `[The PDF “${part.title}” was attached but could not be sent to this provider.]`,
              };
        }
        return {
          type: "image_url",
          image_url: {
            url:
              part.source === "url"
                ? part.url
                : `data:${part.mediaType};base64,${part.data}`,
          },
        };
      }),
    };
  });
  const system = [body.system, body.systemAddon].filter(Boolean).join("\n\n");
  if (system && !messages.some((m) => m.role === "system")) {
    // Current OpenAI models take instructions as `developer`, not `system`.
    messages.unshift({ role: "developer", content: system });
  }
  return messages;
}

type Body = {
  provider: "anthropic" | "openai";
  messages: ChatMessage[];
  /** Optional one-shot system prompt override. */
  system?: string;
  /** Extra guidance that changes per request; kept out of the cached prompt. */
  systemAddon?: string;
  /** Optional model id; validated against the allowlist in lib/ai/models.ts. */
  model?: string;
  /** Optional thinking level; anything unknown uses the model's own. */
  effort?: string;
  /** When true, respond with text/event-stream deltas. */
  stream?: boolean;
};

/**
 * Thin BYOK proxy. The API key arrives on each request and is never stored.
 * Browser SDKs can't call Anthropic/OpenAI directly due to CORS.
 * Hosted cost control: no server-side provider key — users bring their own.
 */
export async function POST(request: Request) {
  const denied = await requireUser();
  if (denied) return denied;

  const apiKey =
    request.headers.get("x-api-key")?.trim() ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();

  if (!apiKey) {
    return NextResponse.json(
      { error: "Missing API key. Add one under Settings." },
      { status: 401 }
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body?.provider || !Array.isArray(body.messages)) {
    return NextResponse.json({ error: "Invalid chat payload." }, { status: 400 });
  }

  const provider = body.provider as AiProvider;
  const model = resolveModel(provider, body.model);
  // The writer pressed Stop or closed the tab: stop the provider as well, or
  // it keeps writing (and billing their key) to the end of the reply.
  const { signal } = request;

  try {
    if (body.stream) {
      if (provider === "anthropic") {
        return await streamAnthropic(apiKey, body, model, signal);
      }
      return await streamOpenAi(apiKey, body, model, signal);
    }
    if (provider === "anthropic") {
      return await chatAnthropic(apiKey, body, model, signal);
    }
    return await chatOpenAi(apiKey, body, model, signal);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "AI request failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

function sseResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

function encodeSse(payload: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function encodeSseDone(): Uint8Array {
  return new TextEncoder().encode("data: [DONE]\n\n");
}

type AnthropicUsage = {
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens?: number | null;
};

async function chatAnthropic(
  apiKey: string,
  body: Body,
  model: string,
  signal: AbortSignal
) {
  const response = await fetch(
    "https://api.anthropic.com/v1/messages",
    anthropicRequest(apiKey, body, model, signal)
  );

  const payload = (await response.json()) as {
    content?: Array<{ type: string; text?: string }>;
    stop_reason?: string;
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(payload.error?.message || `Anthropic HTTP ${response.status}`);
  }

  // A declined request is still HTTP 200, with no text or only part of it.
  if (payload.stop_reason === "refusal") {
    return NextResponse.json({ error: REFUSAL_ERROR, refused: true }, { status: 422 });
  }

  const text = (payload.content ?? [])
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n");

  return NextResponse.json({
    text,
    truncated: payload.stop_reason === "max_tokens",
  });
}

async function streamAnthropic(
  apiKey: string,
  body: Body,
  model: string,
  signal: AbortSignal
) {
  const response = await fetch(
    "https://api.anthropic.com/v1/messages",
    anthropicRequest(apiKey, body, model, signal)
  );

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(
      payload.error?.message || `Anthropic HTTP ${response.status}`
    );
  }

  const upstream = response.body;
  if (!upstream) throw new Error("Anthropic returned no stream.");

  const reader = upstream.getReader();
  let stopped = false;
  const stream = new ReadableStream<Uint8Array>({
    async cancel(reason) {
      stopped = true;
      await reader.cancel(reason).catch(() => {});
    },
    async start(controller) {
      const decoder = new TextDecoder();
      let buffer = "";
      let servedBy = model;
      const usage: AnthropicUsage = {};
      // Counts are cumulative; later events may repeat only some of them.
      const addUsage = (next?: AnthropicUsage) => {
        for (const [key, value] of Object.entries(next ?? {})) {
          if (typeof value === "number") usage[key as keyof AnthropicUsage] = value;
        }
      };
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (stopped) return;
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
              const event = JSON.parse(data) as {
                type?: string;
                message?: { model?: string; usage?: AnthropicUsage };
                content_block?: { type?: string; to?: { model?: string } };
                usage?: AnthropicUsage;
                delta?: { type?: string; text?: string; stop_reason?: string };
                error?: { message?: string };
              };
              if (event.type === "message_start") {
                servedBy = event.message?.model ?? servedBy;
                addUsage(event.message?.usage);
              }
              // Another model took over partway through a declined reply.
              if (event.content_block?.type === "fallback") {
                servedBy = event.content_block.to?.model ?? servedBy;
              }
              if (event.type === "message_delta") addUsage(event.usage);
              if (event.type === "message_stop") {
                const cached = usage.cache_read_input_tokens ?? 0;
                controller.enqueue(
                  encodeSse({
                    usage: {
                      model: servedBy,
                      inputTokens:
                        (usage.input_tokens ?? 0) +
                        (usage.cache_creation_input_tokens ?? 0) +
                        cached,
                      cachedTokens: cached,
                      outputTokens: usage.output_tokens ?? 0,
                    },
                  })
                );
                continue;
              }
              if (
                event.type === "message_delta" &&
                event.delta?.stop_reason === "refusal"
              ) {
                controller.enqueue(
                  encodeSse({ error: REFUSAL_ERROR, refused: true })
                );
                continue;
              }
              if (
                event.type === "message_delta" &&
                event.delta?.stop_reason === "max_tokens"
              ) {
                controller.enqueue(encodeSse({ truncated: true }));
                continue;
              }
              if (event.error?.message) {
                controller.enqueue(
                  encodeSse({ error: event.error.message })
                );
                continue;
              }
              if (
                event.type === "content_block_delta" &&
                event.delta?.type === "text_delta" &&
                event.delta.text
              ) {
                controller.enqueue(encodeSse({ text: event.delta.text }));
              }
            } catch {
              // ignore malformed upstream lines
            }
          }
        }
        if (!stopped) controller.enqueue(encodeSseDone());
      } catch (error) {
        if (stopped || signal.aborted) return;
        const message =
          error instanceof Error ? error.message : "Stream failed.";
        controller.enqueue(encodeSse({ error: message }));
      } finally {
        // A cancelled stream is already closed; closing it again throws.
        if (!stopped) controller.close();
      }
    },
  });

  return sseResponse(stream);
}

async function chatOpenAi(
  apiKey: string,
  body: Body,
  model: string,
  signal: AbortSignal
) {
  const messages = openAiMessages(body);

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || defaultModelForProvider("openai"),
      messages,
      reasoning_effort: chosenEffort(body),
    }),
  });

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(payload.error?.message || `OpenAI HTTP ${response.status}`);
  }

  const text = payload.choices?.[0]?.message?.content ?? "";
  return NextResponse.json({
    text,
    truncated: payload.choices?.[0]?.finish_reason === "length",
  });
}

async function streamOpenAi(
  apiKey: string,
  body: Body,
  model: string,
  signal: AbortSignal
) {
  const messages = openAiMessages(body);

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || defaultModelForProvider("openai"),
      messages,
      reasoning_effort: chosenEffort(body),
      stream: true,
      stream_options: { include_usage: true },
    }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(payload.error?.message || `OpenAI HTTP ${response.status}`);
  }

  const upstream = response.body;
  if (!upstream) throw new Error("OpenAI returned no stream.");

  const reader = upstream.getReader();
  let stopped = false;
  const stream = new ReadableStream<Uint8Array>({
    async cancel(reason) {
      stopped = true;
      await reader.cancel(reason).catch(() => {});
    },
    async start(controller) {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (stopped) return;
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
              const event = JSON.parse(data) as {
                model?: string;
                /** Only on the last chunk, which has no choices. */
                usage?: {
                  prompt_tokens?: number;
                  completion_tokens?: number;
                  prompt_tokens_details?: { cached_tokens?: number };
                } | null;
                choices?: Array<{
                  delta?: { content?: string };
                  finish_reason?: string | null;
                }>;
                error?: { message?: string };
              };
              if (event.usage) {
                controller.enqueue(
                  encodeSse({
                    usage: {
                      model: event.model ?? model,
                      inputTokens: event.usage.prompt_tokens ?? 0,
                      cachedTokens:
                        event.usage.prompt_tokens_details?.cached_tokens ?? 0,
                      outputTokens: event.usage.completion_tokens ?? 0,
                    },
                  })
                );
              }
              if (event.choices?.[0]?.finish_reason === "length") {
                controller.enqueue(encodeSse({ truncated: true }));
              }
              if (event.error?.message) {
                controller.enqueue(
                  encodeSse({ error: event.error.message })
                );
                continue;
              }
              const chunk = event.choices?.[0]?.delta?.content;
              if (chunk) controller.enqueue(encodeSse({ text: chunk }));
            } catch {
              // ignore malformed upstream lines
            }
          }
        }
        if (!stopped) controller.enqueue(encodeSseDone());
      } catch (error) {
        if (stopped || signal.aborted) return;
        const message =
          error instanceof Error ? error.message : "Stream failed.";
        controller.enqueue(encodeSse({ error: message }));
      } finally {
        // A cancelled stream is already closed; closing it again throws.
        if (!stopped) controller.close();
      }
    },
  });

  return sseResponse(stream);
}
