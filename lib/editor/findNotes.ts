/**
 * Text that lives as markdown inside another node: a footnote's body and an
 * image's caption. Find reads and edits it as a ProseMirror doc, so a phrase
 * is found across formatting and a replacement never lands in the markup.
 */

import { getSchema } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { createExtensions } from "@/lib/editor/extensions";
import {
  captionDocJson,
  captionMarkdownFromJson,
  createCaptionExtensions,
  normalizeCaptionMarkdown,
} from "@/lib/editor/imageCaption";
import { isLossy, parseBody, serializeBody } from "@/lib/markdown/pipeline";

const MAX_CACHED = 600;

/** Parsing is the slow part of searching notes, and notes rarely change. */
function cached<T>(make: (markdown: string) => T): (markdown: string) => T {
  const cache = new Map<string, T>();
  return (markdown) => {
    if (cache.has(markdown)) return cache.get(markdown)!;
    const value = make(markdown);
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
    cache.set(markdown, value);
    return value;
  };
}

type NoteFormat = {
  /** The attribute of the holding node that stores the markdown. */
  attr: "content" | "caption";
  doc: (markdown: string) => PMNode;
  markdown: (doc: PMNode) => string;
  /** False when going through `doc` would change more than the edit. */
  faithful: (markdown: string) => boolean;
};

let noteSchema: Schema | null = null;
let captionSchema: Schema | null = null;

const FOOTNOTE: NoteFormat = {
  attr: "content",
  // The essay's own pipeline: it round-trips everything a note can hold,
  // while the popup's smaller schema would drop images and headings.
  doc: cached((markdown) => {
    noteSchema ??= getSchema(createExtensions());
    return noteSchema.nodeFromJSON(parseBody(markdown.trim()));
  }),
  markdown: (doc) => serializeBody(doc.toJSON()).trim(),
  faithful: cached((markdown) => {
    try {
      // An image inside a sentence parses to a doc no edit can step through.
      FOOTNOTE.doc(markdown).check();
    } catch {
      return false;
    }
    return !isLossy(markdown.trim());
  }),
};

const CAPTION: NoteFormat = {
  attr: "caption",
  doc: cached((markdown) => {
    captionSchema ??= getSchema(createCaptionExtensions());
    return captionSchema.nodeFromJSON(captionDocJson(markdown));
  }),
  markdown: (doc) => captionMarkdownFromJson(doc.toJSON()),
  faithful: cached(
    (markdown) =>
      captionMarkdownFromJson(captionDocJson(markdown)) ===
      normalizeCaptionMarkdown(markdown)
  ),
};

/** How this node stores text of its own, if it does. */
export function noteFormatOf(node: PMNode): NoteFormat | null {
  if (node.type.name === "footnoteRef") return FOOTNOTE;
  if (node.type.name === "image" && "caption" in node.attrs) return CAPTION;
  return null;
}

export function noteMarkdownOf(node: PMNode): string {
  const format = noteFormatOf(node);
  return format ? String(node.attrs[format.attr] ?? "") : "";
}

/** The note as a doc; null when it is empty or can't be parsed. */
export function noteDocOf(node: PMNode): PMNode | null {
  const markdown = noteMarkdownOf(node);
  if (!markdown.trim()) return null;
  try {
    return noteFormatOf(node)!.doc(markdown);
  } catch {
    return null;
  }
}
