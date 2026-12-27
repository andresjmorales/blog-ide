import { MarkdownManager } from "@tiptap/markdown";
import type { JSONContent } from "@tiptap/core";
import { createExtensions } from "@/lib/editor/extensions";
import { protectZeroPaddedOrderedMarkers } from "@/lib/editor/orderedList";
import { preserveUnstableEmphasis } from "@/lib/editor/emphasisMarkdown";
import { prepareImageCaptions } from "@/lib/editor/imageCaption";
import { prepareMath } from "@/lib/editor/math";
import {
  decodeFootnoteValue,
  encodeFootnoteValue,
  type OrphanFootnote,
} from "@/lib/editor/footnote";
import {
  appendDeletedFootnotesTrailer,
  parseDeletedFootnotesPayload,
  type DeletedFootnote,
} from "@/lib/markdown/deletedFootnotes";
import {
  appendCitationsTrailer,
  stripBlogideTrailers,
  type EssayCitation,
} from "@/lib/markdown/essayCitations";
import { splitFrontmatter } from "./frontmatter";

/**
 * Headless markdown pipeline built on the same extension set as the editor
 * (spec §5.1). Frontmatter is split off before parsing and re-attached
 * verbatim on serialization (spec §4.1). Used by the round-trip test suite,
 * the source-view toggle's lossiness check, and later the sync engine.
 */

let manager: MarkdownManager | null = null;

function getManager(): MarkdownManager {
  if (!manager) {
    manager = new MarkdownManager({ extensions: createExtensions() });
  }
  return manager;
}

type PreparedFootnotes = {
  markdown: string;
  orphans: OrphanFootnote[];
};

const FOOTNOTE_DEFINITION_RE = /^\[\^([^\]\r\n]+)\]:[ \t]?(.*)$/;
const FOOTNOTE_REFERENCE_RE = /\[\^([^\]\r\n]+)\]/g;
const FOOTNOTE_SENTINEL_RE =
  /\[\[blogide-fn:([A-Za-z0-9._~-]+):([A-Za-z0-9._~-]*)\]\]/g;
/** GFM continuation: at least four spaces or a tab. */
const FOOTNOTE_CONTINUATION_RE = /^(?: {4}|\t)(.*)$/;
const LITERAL_EMPHASIS_ESCAPE_RE = /\\([*_])/g;

/**
 * True when footnote body needs the indented multi-line definition form
 * (lists, quotes, code fences, multiple paragraphs).
 */
export function footnoteNeedsBlockForm(content: string): boolean {
  const trimmed = content.replace(/\n+$/, "");
  if (!trimmed) return false;
  if (trimmed.includes("\n")) return true;
  return /^(?:[-*+] |\d+\. |> |```|~~~)/.test(trimmed);
}

/** Collapse tabs / runs of spaces outside inline code spans. */
function tidyInlineWhitespace(line: string): string {
  const indent = line.match(/^[ \t]*/)?.[0] ?? "";
  const rest = line
    .slice(indent.length)
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/[ \t]{2,}|\t/g, " ")))
    .join("");
  return indent + rest;
}

/**
 * Tidy footnote markdown so definitions read cleanly in the source: no
 * leading/trailing whitespace, no stray tabs or doubled spaces, no trailing
 * spaces on lines (hard breaks become a visible `\`), and at most one blank
 * line between paragraphs. Fenced code is left untouched. Applied on both
 * parse and serialize, so existing files don't read as lossy.
 */
export function tidyFootnoteContent(content: string): string {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (fence) {
      out.push(line);
      if (fenceMatch && fenceMatch[1]!.startsWith(fence)) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      out.push(line.replace(/[ \t]+$/, ""));
      continue;
    }
    const next = lines[i + 1];
    const hardBreak =
      /(?: {2,}|\\)$/.test(line) &&
      line.trim() !== "" &&
      next !== undefined &&
      next.trim() !== "";
    let tidy = tidyInlineWhitespace(line).replace(/[ \t]+$/, "");
    if (hardBreak && !tidy.endsWith("\\")) tidy += "\\";
    if (!hardBreak && tidy.endsWith("\\") && !tidy.endsWith("\\\\")) {
      // A dangling break before a blank line / end of note does nothing.
      tidy = tidy.slice(0, -1).replace(/[ \t]+$/, "");
    }
    out.push(tidy.trim() === "" ? "" : tidy);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s+/, "")
    .replace(/\s+$/, "");
}

/** Emit a GFM footnote definition, indenting block content by four spaces. */
export function formatFootnoteDefinition(
  label: string | number,
  content: string
): string {
  const trimmed = tidyFootnoteContent(content);
  if (!trimmed) return `[^${label}]:`;
  if (!footnoteNeedsBlockForm(trimmed)) {
    return `[^${label}]: ${trimmed}`;
  }
  const indented = trimmed
    .split("\n")
    .map((line) => (line.length === 0 ? "" : `    ${line}`))
    .join("\n");
  return `[^${label}]:\n${indented}`;
}

export type FootnoteDefinition = { content: string; raw: string; order: number };

/**
 * Split GFM footnote definitions (with indented continuation lines) out of a
 * body: the remaining lines, and each definition by label.
 */
export function collectFootnoteDefinitions(body: string): {
  bodyLines: string[];
  definitions: Map<string, FootnoteDefinition>;
} {
  const definitions = new Map<string, FootnoteDefinition>();
  const bodyLines: string[] = [];
  const lines = body.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const match = line.match(FOOTNOTE_DEFINITION_RE);
    if (!match) {
      bodyLines.push(line);
      i += 1;
      continue;
    }

    const label = match[1]!;
    const contentParts: string[] = [];
    if (match[2]) contentParts.push(match[2]);
    const rawLines: string[] = [line];
    const order = i;
    i += 1;

    while (i < lines.length) {
      const next = lines[i]!;
      if (/^[ \t]*$/.test(next)) {
        // Keep blank lines only when an indented continuation follows.
        let j = i + 1;
        while (j < lines.length && /^[ \t]*$/.test(lines[j]!)) j += 1;
        const peek = lines[j];
        if (
          peek &&
          FOOTNOTE_CONTINUATION_RE.test(peek) &&
          !FOOTNOTE_DEFINITION_RE.test(peek)
        ) {
          contentParts.push("");
          rawLines.push(next);
          i += 1;
          continue;
        }
        break;
      }
      const cont = next.match(FOOTNOTE_CONTINUATION_RE);
      if (cont && !FOOTNOTE_DEFINITION_RE.test(next)) {
        contentParts.push(cont[1] ?? "");
        rawLines.push(next);
        i += 1;
        continue;
      }
      break;
    }

    definitions.set(label, {
      content: tidyFootnoteContent(contentParts.join("\n")),
      raw: rawLines.join("\n"),
      order,
    });
  }

  return { bodyLines, definitions };
}

/**
 * Definitions live outside the ProseMirror document on disk. Before TipTap
 * parses the body, fold referenced definitions into inline atom sentinels and
 * retain unreferenced definitions on the doc attrs for lossless re-emission.
 *
 * Supports GFM multi-line definitions (continuation lines indented ≥4 spaces).
 */
function prepareFootnotes(body: string): PreparedFootnotes {
  const { bodyLines, definitions } = collectFootnoteDefinitions(body);
  const referencedLabels = new Set<string>();
  let occurrence = 0;
  const markdown = bodyLines
    .join("\n")
    .replace(FOOTNOTE_REFERENCE_RE, (_raw, label: string) => {
      referencedLabels.add(label);
      occurrence += 1;
      const content = definitions.get(label)?.content ?? "";
      const id = `source-${encodeFootnoteValue(label)}-${occurrence}`;
      return `[[blogide-fn:${encodeFootnoteValue(id)}:${encodeFootnoteValue(content)}]]`;
    })
    .replace(/\n+$/, "\n");

  const orphans = [...definitions.entries()]
    .filter(([label]) => !referencedLabels.has(label))
    .sort((a, b) => a[1].order - b[1].order)
    .map(([label, definition]) => ({ label, raw: definition.raw }));

  return { markdown, orphans };
}

/** Parse a markdown body (frontmatter already removed) into TipTap JSON. */
export function parseBody(body: string): JSONContent {
  const stripped = stripBlogideTrailers(body);
  const deleted = parseDeletedFootnotesPayload(stripped.deletedPayload);
  const prepared = prepareFootnotes(stripped.body);
  const withCaptions = prepareImageCaptions(prepared.markdown);
  const withMath = prepareMath(withCaptions);
  const withProtectedLists = protectZeroPaddedOrderedMarkers(withMath);
  const doc = getManager().parse(withProtectedLists);
  // An empty body parses to a doc with NO children. The editor renders that
  // as nothing at all: no paragraph to type in, no placeholder to show, and
  // clicking yields a gap cursor. Guarantee one empty paragraph.
  if (!Array.isArray(doc.content) || doc.content.length === 0) {
    doc.content = [{ type: "paragraph" }];
  }
  doc.attrs = {
    ...doc.attrs,
    orphanFootnotes: prepared.orphans,
    deletedFootnotes: deleted,
    essayCitations: stripped.citations,
  };
  return doc;
}

/**
 * Unreferenced definitions as written, except that one whose label is now a
 * live footnote's number moves to the next free number. Two definitions with
 * one label would give the live footnote the unreferenced note's text.
 */
function orphanDefinitions(orphans: OrphanFootnote[], live: number): string[] {
  const isLive = (label: string) =>
    /^[1-9]\d*$/.test(label) && Number(label) <= live;
  const taken = new Set(orphans.map((orphan) => orphan.label));
  let free = live;
  return orphans.map(({ label, raw }) => {
    if (!isLive(label)) return raw;
    do free += 1;
    while (taken.has(String(free)));
    return `[^${free}]${raw.slice(`[^${label}]`.length)}`;
  });
}

/** Serialize TipTap JSON back to a markdown body. */
export function serializeBody(doc: JSONContent): string {
  let serialized = preserveUnstableEmphasis(
    getManager().serialize(doc),
    doc
  );
  // TipTap table markdown can emit a leading newline before the first pipe
  // row; strip it so round-trips don't accumulate blank lines.
  serialized = serialized.replace(/^\n+(?=\|)/, "");
  const definitions: string[] = [];
  let number = 0;

  const body = serialized.replace(
    FOOTNOTE_SENTINEL_RE,
    (_raw, _encodedId: string, encodedContent: string) => {
      number += 1;
      const content = decodeFootnoteValue(encodedContent);
      definitions.push(formatFootnoteDefinition(number, content));
      return `[^${number}]`;
    }
  );

  const orphans = Array.isArray(doc.attrs?.orphanFootnotes)
    ? (doc.attrs.orphanFootnotes as OrphanFootnote[])
    : [];
  const footer = [...definitions, ...orphanDefinitions(orphans, number)];
  const withFooter =
    footer.length === 0
      ? body
      : `${body.trimEnd()}\n\n${footer.join("\n")}`;

  const deleted = Array.isArray(doc.attrs?.deletedFootnotes)
    ? (doc.attrs.deletedFootnotes as DeletedFootnote[])
    : [];
  const citations = Array.isArray(doc.attrs?.essayCitations)
    ? (doc.attrs.essayCitations as EssayCitation[])
    : [];

  return appendDeletedFootnotesTrailer(
    appendCitationsTrailer(withFooter, citations),
    deleted
  );
}

/**
 * Collapse equivalent display-math fence styles so lossy checks don't fire
 * when `$$\n x \n$$` and `$$x$$` round-trip to the same editor nodes.
 */
function canonicalizeBlockMath(markdown: string): string {
  return markdown.replace(/\$\$([\s\S]+?)\$\$/g, (_raw, latex: string) => {
    const trimmed = String(latex).trim();
    if (!trimmed.includes("\n")) return `$$${trimmed}$$`;
    return `$$\n${trimmed}\n$$`;
  });
}

/** GFM table separator cell: optional alignment colons + one or more dashes. */
const TABLE_SEPARATOR_CELL_RE = /^:?-+:?$/;

/**
 * TipTap re-emits padded cells (`| A   |`) and fixed `---` separators. Treat
 * cosmetic dash/space padding as equivalent so source→rich-text isn't lossy.
 */
function canonicalizeSeparatorCell(cell: string): string {
  const trimmed = cell.trim();
  const left = trimmed.startsWith(":");
  const right = trimmed.endsWith(":");
  return `${left ? ":" : ""}---${right ? ":" : ""}`;
}

function canonicalizeTableLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return line;
  const inner = trimmed.slice(1, -1);
  if (!inner.includes("|") && !inner.trim()) return line;
  const cells = inner.split("|");
  if (cells.length === 0) return line;
  const isSeparator = cells.every((cell) =>
    TABLE_SEPARATOR_CELL_RE.test(cell.trim())
  );
  const next = cells.map((cell) =>
    isSeparator ? canonicalizeSeparatorCell(cell) : cell.trim()
  );
  return `| ${next.join(" | ")} |`;
}

function canonicalizeTables(markdown: string): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^```/.test(line.trimStart())) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return canonicalizeTableLine(line);
    })
    .join("\n");
}

/**
 * Stable post-serialize normalize: display-math fence style + one trailing
 * newline. Does **not** rewrite table padding — TipTap’s padded emit must
 * survive byte-for-byte fixture round-trips.
 */
function normalizeSerialized(markdown: string): string {
  return canonicalizeBlockMath(markdown).replace(/\n*$/, "\n");
}

/**
 * Compare normalize: also collapses table cell/separator padding so TipTap’s
 * cosmetic dash/space padding is not treated as lossy.
 */
export function normalize(markdown: string): string {
  return canonicalizeTables(normalizeSerialized(markdown));
}

/** Fold footnote definitions into their (tidied) sentinel form. */
function canonicalizeFootnotes(markdown: string): string {
  const prepared = prepareFootnotes(markdown);
  return [prepared.markdown, ...prepared.orphans.map((o) => o.raw)].join("\n");
}

/** TipTap escapes literal emphasis markers during Markdown serialization. */
function canonicalizeLiteralEmphasisEscapes(markdown: string): string {
  return markdown.replace(LITERAL_EMPHASIS_ESCAPE_RE, "$1");
}

/**
 * Full-document round trip: split frontmatter, parse body, serialize,
 * re-attach frontmatter. `serializeToMarkdown(parseFromMarkdown(md)) === md`
 * must hold for all supported constructs (spec principle #3).
 */
export function roundTrip(markdown: string): string {
  const { frontmatter, body } = splitFrontmatter(markdown);
  // Preserve the body's leading blank line(s). The parser drops them, but the
  // blank line we keep between frontmatter and body is cosmetic — re-adding it
  // here keeps a source→rich-text round trip from being flagged as lossy over
  // pure whitespace, and keeps the lossy diff focused on real changes.
  const leadingBlank = body.match(/^\n+/)?.[0] ?? "";
  return (
    frontmatter +
    leadingBlank +
    normalizeSerialized(serializeBody(parseBody(body)))
  );
}

/**
 * True when re-parsing this markdown through the editor schema would not
 * reproduce it — used to warn before switching out of source view (spec §5.1).
 */
export function isLossy(markdown: string): boolean {
  const tripped = roundTrip(markdown);
  if (normalize(tripped) === normalize(markdown)) return false;
  // Footnote definitions are re-emitted tidied; whitespace-only cleanup
  // there is cosmetic, not loss.
  if (
    normalize(canonicalizeFootnotes(tripped)) ===
    normalize(canonicalizeFootnotes(markdown))
  ) {
    return false;
  }
  if (
    canonicalizeLiteralEmphasisEscapes(normalize(tripped)) !==
    canonicalizeLiteralEmphasisEscapes(normalize(markdown))
  ) {
    return true;
  }

  const original = splitFrontmatter(markdown);
  const serialized = splitFrontmatter(tripped);
  // TipTap escapes literal `*` / `_` during serialization. When both source
  // forms parse to the same document, that is cosmetic—not data loss.
  return (
    original.frontmatter !== serialized.frontmatter ||
    JSON.stringify(parseBody(original.body)) !==
      JSON.stringify(parseBody(serialized.body))
  );
}

/** What the editor would emit after a source → rich-text round trip. */
export function previewRoundTrip(markdown: string): string {
  return roundTrip(markdown);
}
