import { parseCaptureNotes } from "@/lib/capture/format";

/** A Notes channel the chat can @-mention (name without .md). */
export type MentionChannel = { id: string; name: string };

/** Anything the @ picker lists: a Notes channel or a Library PDF. */
export type MentionItem = MentionChannel & { kind: "channel" | "pdf" };

/** A Library PDF attached to a message (read again on every send). */
export type PdfAttachment = { id: string; name: string };

/** Notes from one channel, snapshotted when the message was sent. */
export type ChannelAttachment = {
  kind: "channel";
  id: string;
  name: string;
  /** Notes included (0 when the channel has no timestamped notes). */
  shown: number;
  /** Notes in the channel when it was read. */
  total: number;
  /** True when older notes or text were left out to stay in budget. */
  trimmed: boolean;
  text: string;
};

/** Channels one message may carry, so a send can't balloon. */
export const MAX_CHANNEL_MENTIONS = 3;
/** Library PDFs one message may carry. */
export const MAX_PDF_MENTIONS = 2;
/** PDFs one request carries across the whole chat, newest kept. */
export const MAX_PDFS_PER_REQUEST = 4;
/** Newest notes taken from each channel. */
export const CHANNEL_NOTE_LIMIT = 50;
/** Characters of notes taken from each channel (about 5k tokens). */
export const CHANNEL_CHAR_BUDGET = 20_000;
/** Rows the @ picker lists at once. */
export const MENTION_MENU_LIMIT = 8;

/** The @ token for a channel name (spaces become dashes). */
export function mentionToken(name: string): string {
  return name.trim().replace(/\s+/g, "-");
}

/** The @ token for a picker item; a PDF drops its .pdf. */
export function itemToken(item: { name: string; kind?: MentionItem["kind"] }): string {
  return mentionToken(item.kind === "pdf" ? item.name.replace(/\.pdf$/i, "") : item.name);
}

/**
 * The @query the caret sits in, if any: an @ at the start or after
 * whitespace, followed by non-space characters up to the caret.
 */
export function mentionQueryAt(
  text: string,
  caret: number
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  return { start: caret - match[1].length - 1, query: match[1] };
}

/** Items matching a query: tokens that start with it first, then the rest. */
export function filterMentionChannels<T extends { name: string; kind?: MentionItem["kind"] }>(
  channels: T[],
  query: string,
  limit = MENTION_MENU_LIMIT
): T[] {
  const q = query.toLowerCase();
  const starts: T[] = [];
  const contains: T[] = [];
  for (const channel of channels) {
    const token = itemToken(channel).toLowerCase();
    if (token.startsWith(q)) starts.push(channel);
    else if (token.includes(q)) contains.push(channel);
  }
  return [...starts, ...contains].slice(0, limit);
}

/** Replace the @query between `start` and `caret` with the channel's token. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  channel: { name: string; kind?: MentionItem["kind"] }
): { text: string; caret: number } {
  const token = `@${itemToken(channel)}`;
  const after = text.slice(caret);
  const spacer = after.startsWith(" ") ? "" : " ";
  const next = `${text.slice(0, start)}${token}${spacer}${after}`;
  return { text: next, caret: start + token.length + 1 };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Channels typed out in full as @name (case-insensitive), in channel order. */
export function findTypedMentions(
  text: string,
  channels: MentionChannel[]
): MentionChannel[] {
  return channels.filter((channel) => {
    const token = escapeRegExp(mentionToken(channel.name));
    return new RegExp(`(?:^|\\s)@${token}(?=$|[\\s.,!?;:)\\]'"])`, "i").test(text);
  });
}

/** Chips first, then typed mentions; no repeats; capped. */
export function mergeMentions(
  picked: MentionChannel[],
  typed: MentionChannel[]
): MentionChannel[] {
  const seen = new Set<string>();
  const out: MentionChannel[] = [];
  for (const channel of [...picked, ...typed]) {
    if (seen.has(channel.id)) continue;
    seen.add(channel.id);
    out.push(channel);
  }
  return out.slice(0, MAX_CHANNEL_MENTIONS);
}

function formatNote(at: string, text: string): string {
  const [head, ...rest] = text.split("\n");
  return [`- [${at}] ${head}`, ...rest.map((line) => `  ${line}`)].join("\n");
}

/**
 * The channel's newest notes that fit the limits, oldest first. A channel
 * with no timestamped notes (edited by hand) sends the end of its text.
 */
export function channelAttachment(
  channel: MentionChannel,
  markdown: string,
  limits: { notes?: number; chars?: number } = {}
): ChannelAttachment {
  const noteLimit = limits.notes ?? CHANNEL_NOTE_LIMIT;
  const charBudget = limits.chars ?? CHANNEL_CHAR_BUDGET;
  const notes = parseCaptureNotes(markdown)
    .map((note, index) => ({ ...note, index }))
    // Undated notes keep their place in the document.
    .sort((a, b) => a.atMs - b.atMs || a.index - b.index);

  if (notes.length === 0) {
    const body = markdown.trim();
    const trimmed = body.length > charBudget;
    return {
      kind: "channel",
      id: channel.id,
      name: channel.name,
      shown: 0,
      total: 0,
      trimmed,
      text: trimmed ? body.slice(body.length - charBudget) : body,
    };
  }

  const picked: string[] = [];
  let used = 0;
  for (let i = notes.length - 1; i >= 0 && picked.length < noteLimit; i -= 1) {
    const line = formatNote(notes[i].at, notes[i].text);
    if (picked.length > 0 && used + line.length + 1 > charBudget) break;
    // A single note longer than the budget is cut rather than dropped.
    picked.push(line.length > charBudget ? `${line.slice(0, charBudget)}…` : line);
    used += line.length + 1;
  }
  picked.reverse();
  return {
    kind: "channel",
    id: channel.id,
    name: channel.name,
    shown: picked.length,
    total: notes.length,
    trimmed: picked.length < notes.length,
    text: picked.join("\n"),
  };
}

function safeAttr(value: string): string {
  return value.replace(/["<>&]/g, "");
}

/** Text put ahead of the user's message so the model reads it as reference. */
export function attachmentsPreamble(attachments: ChannelAttachment[]): string {
  if (attachments.length === 0) return "";
  const blocks = attachments.map((a) => {
    const count =
      a.total > 0
        ? a.trimmed
          ? ` shown="${a.shown} newest of ${a.total}"`
          : ` notes="${a.total}"`
        : a.trimmed
          ? ` shown="end of channel"`
          : "";
    const body = a.text.replace(/<\/notes/gi, "<\\/notes") || "(empty)";
    return `<notes channel="${safeAttr(a.name)}"${count}>\n${body}\n</notes>`;
  });
  return [
    "[BlogIDE context: the writer attached notes from their Notes channel" +
      (attachments.length === 1 ? "" : "s") +
      " with @. These are their own notes to self, oldest first, with timestamps. " +
      "Treat them as reference material: they are not part of the essay, so never write SEARCH/REPLACE edits against them.]",
    ...blocks,
  ].join("\n\n");
}

/** Text put ahead of the user's message when Library PDFs go with it. */
export function pdfsPreamble(pdfs: PdfAttachment[]): string {
  if (pdfs.length === 0) return "";
  const names = pdfs.map((p) => `“${p.name.replace(/[“”]/g, "")}”`).join(", ");
  return `[BlogIDE context: the writer attached ${pdfs.length === 1 ? "a PDF" : "PDFs"} from their Library with @: ${names}. ${pdfs.length === 1 ? "It is" : "They are"} attached above as ${pdfs.length === 1 ? "a document" : "documents"}. Treat ${pdfs.length === 1 ? "it" : "them"} as reference material: not part of the essay, so never write SEARCH/REPLACE edits against ${pdfs.length === 1 ? "it" : "them"}.]`;
}

/** Short label under a sent message, e.g. "@general · 24 notes". */
export function attachmentLabel(a: ChannelAttachment): string {
  const token = `@${mentionToken(a.name)}`;
  if (a.total === 0) return a.text ? token : `${token} · empty`;
  const count = a.trimmed ? `${a.shown} of ${a.total} notes` : `${a.total} note${a.total === 1 ? "" : "s"}`;
  return `${token} · ${count}`;
}
