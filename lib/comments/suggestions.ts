import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import {
  ANCHOR_CONTEXT_CHARS,
  projectText,
  rangeForOffsets,
  resolveAnchorOffsets,
  type AnchorRange,
  type CommentAnchor,
  type TextProjection,
} from "@/lib/comments/anchors";
import { wordDiff } from "@/lib/markdown/wordDiff";

/**
 * Suggested edits. A suggestion is a comment thread whose anchor quotes the
 * words to change, plus the words to put there instead. Nothing is written
 * to the essay until the owner accepts, and accepting is an ordinary edit
 * in the owner's editor (so it syncs, and undo works).
 */

/** Longest stretch one suggestion may replace (the server caps 2000). */
export const SUGGESTION_MAX_QUOTE = 1500;
export const SUGGESTION_MAX_INSERT = 5000;

/** Replace text offsets [start, end) with `insert`. */
export type TextEdit = { start: number; end: number; insert: string };

/** The word-level edits that turn `quote` into `insert`. */
export function suggestionEdits(quote: string, insert: string): TextEdit[] {
  const edits: TextEdit[] = [];
  let at = 0;
  let open: TextEdit | null = null;
  for (const segment of wordDiff(quote, insert)) {
    if (segment.type === "same") {
      at += segment.text.length;
      open = null;
      continue;
    }
    if (!open) {
      open = { start: at, end: at, insert: "" };
      edits.push(open);
    }
    if (segment.type === "remove") {
      at += segment.text.length;
      open.end = at;
    } else {
      open.insert += segment.text;
    }
  }
  return edits.map((edit) => trimSharedPunctuation(quote, edit));
}

/** "spring." → "autumn." is a change of word, not of the full stop. */
function trimSharedPunctuation(quote: string, edit: TextEdit): TextEdit {
  let { start, end, insert } = edit;
  const shared = (a: string | undefined, b: string | undefined) =>
    a !== undefined && a === b && /[^\p{L}\p{N}\s]/u.test(a);
  while (end > start && shared(quote[end - 1], insert[insert.length - 1])) {
    end -= 1;
    insert = insert.slice(0, -1);
  }
  while (end > start && shared(quote[start], insert[0])) {
    start += 1;
    insert = insert.slice(1);
  }
  return { start, end, insert };
}

export type SuggestionSummary = {
  kind: "add" | "delete" | "replace";
  removed: string;
  added: string;
};

/** "Replace x with y" for the card: the changed words only. */
export function summarizeSuggestion(quote: string, insert: string): SuggestionSummary {
  const edits = suggestionEdits(quote, insert);
  const start = edits[0]?.start ?? 0;
  const end = edits[edits.length - 1]?.end ?? 0;
  const removed = quote.slice(start, end).trim();
  const added = insert.slice(start, insert.length - (quote.length - end)).trim();
  return {
    kind: !removed ? "add" : !added ? "delete" : "replace",
    removed,
    added,
  };
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /\S/.test(char);
}

export type NewSuggestion = { anchor: CommentAnchor; insert: string };

/**
 * A suggestion for replacing text offsets [start, end) with `inserted`,
 * widened to whole words so the quote can be found again. An insertion
 * between words quotes its neighbour, because an anchor needs some text.
 * Null when it changes nothing, crosses a line, or is too long.
 */
export function suggestionFromEdit(
  text: string,
  edit: TextEdit
): NewSuggestion | null {
  const inserted = edit.insert.replace(/\s*[\r\n]+\s*/g, " ");
  let { start, end } = edit;
  if (text.slice(start, end).includes("\n")) return null;
  if (text.slice(start, end) === inserted) return null;
  while (isWordChar(text[start - 1])) start -= 1;
  while (isWordChar(text[end])) end += 1;
  const blank = (value: string) => value.trim() === "";
  const sameLine = (char: string | undefined) => char !== undefined && char !== "\n";
  if (blank(text.slice(start, end))) {
    while (sameLine(text[start - 1]) && !isWordChar(text[start - 1])) start -= 1;
    while (isWordChar(text[start - 1])) start -= 1;
  }
  if (blank(text.slice(start, end))) {
    while (sameLine(text[end]) && !isWordChar(text[end])) end += 1;
    while (isWordChar(text[end])) end += 1;
  }
  const quote = text.slice(start, end);
  if (blank(quote) || quote.length > SUGGESTION_MAX_QUOTE) return null;
  const insert = text.slice(start, edit.start) + inserted + text.slice(edit.end, end);
  if (insert === quote || insert.length > SUGGESTION_MAX_INSERT) return null;
  return {
    anchor: {
      scope: "body",
      quote,
      prefix: text.slice(Math.max(0, start - ANCHOR_CONTEXT_CHARS), start),
      suffix: text.slice(end, end + ANCHOR_CONTEXT_CHARS),
      hint: start,
    },
    insert,
  };
}

/** Characters of stored context that must still sit beside the quote. */
const CONTEXT_PROOF = 8;

/**
 * Where the quoted words still stand unchanged, or null. Stricter than a
 * comment's anchor: painting a comment on the wrong "the" is a nuisance,
 * replacing the wrong "the" is damage. So the text must match exactly and
 * the words on at least one side must be the ones that were there.
 */
export function suggestionOffsets(
  text: string,
  anchor: CommentAnchor
): { start: number; end: number } | null {
  const hit = resolveAnchorOffsets(text, anchor);
  if (!hit || hit.kind !== "exact") return null;
  const { start, end } = hit;
  const before = anchor.prefix.slice(-CONTEXT_PROOF);
  const after = anchor.suffix.slice(0, CONTEXT_PROOF);
  const beforeOk = before ? text.slice(0, start).endsWith(before) : start === 0;
  const afterOk = after ? text.startsWith(after, end) : end === text.length;
  if (beforeOk || afterOk) return { start, end };
  // Both neighbours were edited, but a long quote found once is no accident.
  const unique = text.indexOf(anchor.quote) === text.lastIndexOf(anchor.quote);
  return unique && anchor.quote.length >= 24 ? { start, end } : null;
}

/** One painted change: struck words, then the proposed ones. */
export type SuggestionMark = {
  removed: AnchorRange | null;
  /** Where the proposed text goes. */
  at: number;
  insert: string;
};

/**
 * Document position for text going in at `offset`. Text offsets skip inline
 * atoms, so "end.[1]" has two candidate spots: a new sentence (leading
 * space) belongs after the footnote marker, more of the word before it.
 */
function insertPosition(
  doc: PMNode,
  projection: TextProjection,
  offset: number,
  insert: string
): number | null {
  const before = offset > 0 ? rangeForOffsets(projection, offset - 1, offset) : null;
  if (!before || projection.text[offset - 1] === "\n") {
    return rangeForOffsets(projection, offset, offset + 1)?.from ?? null;
  }
  let pos = before.to;
  if (/^\s/.test(insert)) {
    let next = doc.resolve(pos).nodeAfter;
    while (next && next.isAtom && !next.isText && next.type.name !== "hardBreak") {
      pos += next.nodeSize;
      next = doc.resolve(pos).nodeAfter;
    }
  }
  return pos;
}

function marksFor(
  doc: PMNode,
  offsets: { start: number },
  quote: string,
  insert: string
): SuggestionMark[] {
  const projection = projectText(doc);
  const marks: SuggestionMark[] = [];
  for (const edit of suggestionEdits(quote, insert)) {
    const start = offsets.start + edit.start;
    const end = offsets.start + edit.end;
    const removed = end > start ? rangeForOffsets(projection, start, end) : null;
    const at = removed ? removed.to : insertPosition(doc, projection, start, edit.insert);
    if (at == null) continue;
    marks.push({ removed, at, insert: edit.insert });
  }
  return marks;
}

/** Changes to paint for a suggestion, or null when its words are gone. */
export function resolveSuggestionMarks(
  doc: PMNode,
  anchor: CommentAnchor,
  insert: string
): SuggestionMark[] | null {
  const offsets = suggestionOffsets(projectText(doc).text, anchor);
  return offsets ? marksFor(doc, offsets, anchor.quote, insert) : null;
}

/**
 * Apply a suggestion to `tr`. Only the characters that differ are touched,
 * so links, emphasis and footnote markers around them survive, and new
 * text takes the formatting of the words it replaces. False (and `tr`
 * unchanged) when the quoted words are no longer there.
 */
export function applySuggestion(
  tr: Transaction,
  schema: Schema,
  anchor: CommentAnchor,
  insert: string
): boolean {
  const doc = tr.doc;
  const projection = projectText(doc);
  const offsets = suggestionOffsets(projection.text, anchor);
  if (!offsets) return false;
  const edits = suggestionEdits(anchor.quote, insert).map((edit) => {
    // Within a changed word, keep the letters both versions share.
    const old = anchor.quote.slice(edit.start, edit.end);
    let head = 0;
    while (head < old.length && head < edit.insert.length && old[head] === edit.insert[head]) {
      head += 1;
    }
    let tail = 0;
    while (
      tail < old.length - head &&
      tail < edit.insert.length - head &&
      old[old.length - 1 - tail] === edit.insert[edit.insert.length - 1 - tail]
    ) {
      tail += 1;
    }
    return {
      start: offsets.start + edit.start + head,
      end: offsets.start + edit.end - tail,
      insert: edit.insert.slice(head, edit.insert.length - tail),
    };
  });

  // Last edit first, so earlier positions stay valid.
  for (const edit of edits.reverse()) {
    const removed =
      edit.end > edit.start ? rangeForOffsets(projection, edit.start, edit.end) : null;
    const at = removed
      ? removed.from
      : insertPosition(doc, projection, edit.start, edit.insert);
    if (at == null) return false;
    const marks = removed
      ? (doc.nodeAt(removed.from)?.marks ?? [])
      : doc.resolve(at).marks();
    if (removed) {
      // Text runs only: atoms inside the range (footnotes, math) stay.
      const runs: AnchorRange[] = [];
      doc.nodesBetween(removed.from, removed.to, (node, pos) => {
        if (node.isText) {
          runs.push({
            from: Math.max(pos, removed.from),
            to: Math.min(pos + node.nodeSize, removed.to),
          });
        }
      });
      for (const run of runs.reverse()) tr.delete(run.from, run.to);
    }
    if (edit.insert) tr.insert(at, schema.text(edit.insert, marks));
  }
  return true;
}
