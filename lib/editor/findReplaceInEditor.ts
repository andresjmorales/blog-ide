/**
 * Find, replace and format over the essay: its text, footnotes, captions,
 * link addresses and code.
 *
 * Matching runs per line of a textblock (between hard breaks, footnote
 * numbers and inline math), not per text node, so bold or a link in the
 * middle of a phrase doesn't hide it.
 */

import type { Editor } from "@tiptap/core";
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import {
  ALL_FIND_TARGETS,
  applyReplacement,
  buildMatcher,
  compareMatches,
  execAll,
  findMatchesInText,
  matchHolderPos,
  type FindMatch,
  type FindQuery,
  type FindReplaceOptions,
  type FindTargets,
  type MatchPlace,
} from "@/lib/editor/findReplace";
import { noteDocOf, noteFormatOf, noteMarkdownOf } from "@/lib/editor/findNotes";
import { curlyQuoteFor } from "@/lib/editor/smartQuotes";

export type DocRange = { from: number; to: number };

/* ---------- finding ---------- */

type LinkRun = { from: number; to: number; text: string; mark: Mark };

/** A textblock's searchable parts, as offsets into its content. */
type BlockText = {
  lines: { from: number; text: string }[];
  code: DocRange[];
  links: LinkRun[];
  notes: { pos: number; node: PMNode }[];
};

/** Nodes are immutable, so unchanged paragraphs are indexed once. */
const blockTexts = new WeakMap<PMNode, BlockText>();

function blockText(block: PMNode): BlockText {
  const hit = blockTexts.get(block);
  if (hit) return hit;
  const index: BlockText = { lines: [], code: [], links: [], notes: [] };
  let line: { from: number; text: string } | null = null;
  block.forEach((node, offset) => {
    if (!node.isText) {
      line = null;
      if (noteFormatOf(node)) index.notes.push({ pos: offset, node });
      return;
    }
    const text = node.text ?? "";
    const end = offset + text.length;
    if (line) line.text += text;
    else index.lines.push((line = { from: offset, text }));

    if (node.marks.some((mark) => mark.type.name === "code")) {
      const last = index.code.at(-1);
      if (last?.to === offset) last.to = end;
      else index.code.push({ from: offset, to: end });
    }
    const link = node.marks.find((mark) => mark.type.name === "link");
    if (link) {
      const last = index.links.at(-1);
      if (last?.to === offset && last.mark.eq(link)) {
        last.to = end;
        last.text += text;
      } else {
        index.links.push({ from: offset, to: end, text, mark: link });
      }
    }
  });
  blockTexts.set(block, index);
  return index;
}

const hrefOf = (mark: Mark) => String(mark.attrs.href ?? "");

/**
 * What precedes the text in the address of a link that shows its own
 * address ("" or "https://"); null for a link with words of its own.
 */
function bareLinkPrefix(text: string, href: string): string | null {
  if (!text || !href.endsWith(text)) return null;
  const prefix = href.slice(0, href.length - text.length);
  return /^(?:https?:\/\/|mailto:)?$/i.test(prefix) ? prefix : null;
}

/** Matches in one doc (the essay, or a note), in document order. */
function matchesInDoc(
  doc: PMNode,
  re: RegExp,
  query: FindQuery,
  targets: FindTargets,
  range: DocRange,
  /** Inside a note every block counts, whatever it is. */
  inNote: boolean
): FindMatch[] {
  const matches: FindMatch[] = [];

  const addNote = (node: PMNode, pos: number, key: "footnotePos" | "captionPos") => {
    if (pos < range.from || pos >= range.to) return;
    const note = noteDocOf(node);
    if (!note) return;
    const whole = { from: 0, to: note.content.size };
    for (const match of matchesInDoc(note, re, query, targets, whole, true)) {
      matches.push({ ...match, [key]: pos });
    }
  };

  doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (!node.isTextblock) {
      if (!inNote && targets.body && noteFormatOf(node)) {
        addNote(node, pos, "captionPos");
      }
      return true;
    }
    const { lines, code, links, notes } = blockText(node);
    const base = pos + 1;
    const isCode = Boolean(node.type.spec.code);
    const wanted = isCode
      ? targets.code && (inNote || targets.body)
      : inNote || (node.type.name === "heading" ? targets.headings : targets.body);

    if (wanted) {
      for (const line of lines) {
        for (const exec of execAll(re, line.text)) {
          const start = line.from + exec.index;
          const end = start + exec[0].length;
          const from = base + start;
          const to = base + end;
          if (from < range.from || to > range.to) continue;
          if (
            !targets.code &&
            code.some((span) => start >= span.from && end <= span.to)
          ) {
            continue;
          }
          matches.push(
            query.regex
              ? { from, to, text: exec[0], exec }
              : { from, to, text: exec[0] }
          );
        }
      }
    }
    if (wanted && targets.links) {
      for (const run of links) {
        const from = base + run.from;
        const to = base + run.to;
        if (from >= range.to || to <= range.from) continue;
        const href = hrefOf(run.mark);
        const shown = bareLinkPrefix(run.text, href);
        for (const exec of execAll(re, href)) {
          // Already found in the text the link shows.
          if (shown != null && exec.index >= shown.length) continue;
          matches.push({
            from,
            to,
            text: exec[0],
            link: { href, from: exec.index, to: exec.index + exec[0].length },
            ...(query.regex ? { exec } : {}),
          });
        }
      }
    }
    if (!inNote && targets.footnotes) {
      for (const note of notes) addNote(note.node, base + note.pos, "footnotePos");
    }
    return false;
  });

  return matches.sort(compareMatches);
}

/** All matches in reading order. `range` limits the search to a selection. */
export function findInEditor(
  editor: Editor,
  query: FindQuery,
  targets: FindTargets,
  range?: DocRange | null
): FindMatch[] {
  const re = buildMatcher(query);
  if (!re) return [];
  const { doc } = editor.state;
  const size = doc.content.size;
  const from = Math.max(0, Math.min(range?.from ?? 0, size));
  const to = Math.max(from, Math.min(range?.to ?? size, size));
  return matchesInDoc(doc, re, query, targets, { from, to }, false);
}

/* ---------- changing ---------- */

/** Inline marks Find can apply to every match at once. */
export type FindFormatMark = "bold" | "italic" | "strike";

type Change =
  | { type: "replace"; options: FindReplaceOptions; targets: FindTargets }
  | { type: "mark"; mark: FindFormatMark; add: boolean };

export type FindEditResult = {
  changed: number;
  /** Matches left alone because the text moved or can't be edited safely. */
  skipped: number;
  /** The searched selection after the edit. */
  range: DocRange | null;
  /** Just after the last match edited; where Replace goes on from. */
  next: MatchPlace | null;
};

function linkRunAt(doc: PMNode, pos: number): LinkRun | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const offset = $pos.parentOffset;
  const run = blockText($pos.parent).links.find(
    (link) => offset >= link.from && offset < link.to
  );
  if (!run) return null;
  const base = $pos.start();
  return { ...run, from: base + run.from, to: base + run.to };
}

function setHref(tr: Transform, run: DocRange, mark: Mark, href: string): void {
  if (href) {
    tr.addMark(run.from, run.to, mark.type.create({ ...mark.attrs, href }));
  } else {
    tr.removeMark(run.from, run.to, mark.type);
  }
}

/** The replacement for one match, with quotes curled if the match's were. */
function replacementFor(match: FindMatch, options: FindReplaceOptions, before: string) {
  if (options.regex) {
    return match.exec
      ? applyReplacement(match.exec, options.replacement)
      : options.replacement;
  }
  if (!/[‘’“”]/.test(match.text)) return options.replacement;
  return options.replacement.replace(/["']/g, (quote, at: number) =>
    curlyQuoteFor(
      quote as '"' | "'",
      at > 0 ? options.replacement[at - 1]! : before
    )
  );
}

/** Edit one match of `tr.doc` itself. Returns the new text, or null. */
function editMatch(tr: Transform, match: FindMatch, change: Change): string | null {
  const { doc } = tr;
  const { from, to } = match;
  if (to > doc.content.size) return null;

  if (change.type === "mark") {
    if (match.link) return null;
    const type = doc.type.schema.marks[change.mark];
    if (!type) return null;
    if (change.add) tr.addMark(from, to, type.create());
    else tr.removeMark(from, to, type);
    return match.text;
  }

  if (match.link) {
    const run = linkRunAt(doc, from);
    if (!run) return null;
    const href = hrefOf(run.mark);
    if (href.slice(match.link.from, match.link.to) !== match.text) return null;
    const text = replacementFor(match, change.options, "");
    setHref(
      tr,
      run,
      run.mark,
      (href.slice(0, match.link.from) + text + href.slice(match.link.to)).trim()
    );
    return text;
  }

  if (doc.textBetween(from, to, "\n", "\ufffc") !== match.text) return null;
  const before = doc.resolve(from).parentOffset > 0 ? doc.textBetween(from - 1, from) : "";
  const text = replacementFor(match, change.options, before);
  const run = linkRunAt(doc, from);
  const insideLink = run != null && to <= run.to;
  if (text) {
    // The format of the first letter, but a link must not grow over words
    // that weren't part of it.
    const marks = doc
      .nodeAt(from)!
      .marks.filter((mark) => mark.type.name !== "link" || insideLink);
    tr.replaceWith(from, to, doc.type.schema.text(text, marks));
  } else {
    tr.delete(from, to);
  }
  if (insideLink) {
    // A link that shows its own address keeps showing where it goes.
    const prefix = bareLinkPrefix(run.text, hrefOf(run.mark));
    const shown =
      run.text.slice(0, from - run.from) + text + run.text.slice(to - run.from);
    if (prefix != null && shown && !/\s/.test(shown)) {
      setHref(
        tr,
        { from: run.from, to: run.from + shown.length },
        run.mark,
        prefix + shown
      );
    }
  }
  return text;
}

/**
 * The note's new markdown and how many of its matches were edited. `matches`
 * are places in the note alone, without the holder's position.
 */
function editNote(
  holder: PMNode,
  matches: FindMatch[],
  change: Change
): { markdown: string; changed: number; lastText: string } | null {
  const format = noteFormatOf(holder);
  const doc = noteDocOf(holder);
  if (!format || !doc) return null;
  const source = noteMarkdownOf(holder);

  if (format.faithful(source)) {
    const tr = new Transform(doc);
    let changed = 0;
    let lastText = "";
    for (const match of [...matches].reverse()) {
      const text = editMatch(tr, match, change);
      if (text == null) continue;
      if (changed === 0) lastText = text;
      changed += 1;
    }
    return changed > 0
      ? { markdown: format.markdown(tr.doc), changed, lastText }
      : null;
  }

  // Markup the editor can't write back exactly. Edit the source in place,
  // if each hit in it is certainly one of the matches.
  if (change.type === "mark") return null;
  const { options, targets } = change;
  const re = buildMatcher(options);
  if (!re) return null;
  const whole = { from: 0, to: doc.content.size };
  const all = matchesInDoc(doc, re, options, targets, whole, true);
  const raw = findMatchesInText(source, options);
  if (raw.length !== all.length || all.some((m, i) => m.link || m.text !== raw[i]!.text)) {
    return null;
  }
  let markdown = source;
  let changed = 0;
  let lastText = "";
  for (const match of [...matches].reverse()) {
    const at = raw[all.findIndex((m) => compareMatches(m, match) === 0)];
    if (!at) continue;
    const text = replacementFor(match, options, source[at.from - 1] ?? "");
    markdown = markdown.slice(0, at.from) + text + markdown.slice(at.to);
    if (changed === 0) lastText = text;
    changed += 1;
  }
  return changed > 0 ? { markdown, changed, lastText } : null;
}

/** Replace only what differs, so the caret and other marks stay put. */
function swapContent(tr: Transform, start: number, before: PMNode, after: PMNode) {
  const from = before.content.findDiffStart(after.content);
  if (from == null) return;
  const end = before.content.findDiffEnd(after.content)!;
  const overlap = from - Math.min(end.a, end.b);
  const pad = overlap > 0 ? overlap : 0;
  tr.replace(start + from, start + end.a + pad, after.slice(from, end.b + pad));
}

/**
 * Apply one change to many matches as a single undoable transaction, with
 * one step per paragraph: every plugin maps its state through every step,
 * so a step per match froze long essays.
 */
function editMatches(
  editor: Editor,
  matches: FindMatch[],
  change: Change,
  range: DocRange | null
): FindEditResult {
  const { doc, tr } = editor.state;
  const none = { changed: 0, skipped: matches.length, range, next: null };
  if (matches.length === 0) return none;
  const ordered = [...matches].sort(compareMatches);
  let changed = 0;
  let lastText: string | null = null;

  const editHolder = (
    target: Transform,
    pos: number,
    group: FindMatch[]
  ) => {
    const node = target.doc.nodeAt(pos);
    const format = node && noteFormatOf(node);
    if (!node || !format) return;
    const local = group.map((match) => ({
      ...match,
      footnotePos: undefined,
      captionPos: undefined,
    }));
    const edited = editNote(node, local, change);
    if (!edited) return;
    target.setNodeMarkup(pos, undefined, {
      ...node.attrs,
      [format.attr]: edited.markdown,
    });
    changed += edited.changed;
    lastText ??= edited.lastText;
  };

  // Bottom-up throughout, so earlier positions never move.
  let end = ordered.length;
  while (end > 0) {
    const last = ordered[end - 1]!;
    const anchor = matchHolderPos(last) ?? last.from;
    if (anchor > doc.content.size) {
      end -= 1;
      continue;
    }
    const $anchor = doc.resolve(anchor);
    const block = $anchor.parent;
    const start = $anchor.start();
    let begin = end - 1;
    if (!block.isTextblock) {
      // An image: a block of its own.
      while (begin > 0 && matchHolderPos(ordered[begin - 1]!) === anchor) begin -= 1;
      editHolder(tr, anchor, ordered.slice(begin, end));
      end = begin;
      continue;
    }
    while (
      begin > 0 &&
      (matchHolderPos(ordered[begin - 1]!) ?? ordered[begin - 1]!.from) >= start
    ) {
      begin -= 1;
    }
    const scratch = new Transform(block);
    let at = end;
    while (at > begin) {
      const match = ordered[at - 1]!;
      const holder = matchHolderPos(match);
      if (holder == null) {
        const text = editMatch(
          scratch,
          { ...match, from: match.from - start, to: match.to - start },
          change
        );
        if (text != null) {
          changed += 1;
          lastText ??= text;
        }
        at -= 1;
        continue;
      }
      let first = at - 1;
      while (first > begin && matchHolderPos(ordered[first - 1]!) === holder) first -= 1;
      editHolder(scratch, holder - start, ordered.slice(first, at));
      at = first;
    }
    swapContent(tr, start, block, scratch.doc);
    end = begin;
  }

  if (tr.docChanged) editor.view.dispatch(tr);
  const last = ordered.at(-1)!;
  const length = (lastText as string | null)?.length ?? last.text.length;
  return {
    changed,
    skipped: matches.length - changed,
    range: range && {
      from: tr.mapping.map(range.from, -1),
      to: tr.mapping.map(range.to, 1),
    },
    next: last.link
      ? { ...last, link: { ...last.link, from: last.link.from + length } }
      : { ...last, from: last.from + length },
  };
}

/** Replace one match (as found by `findInEditor` with the same options). */
export function replaceMatch(
  editor: Editor,
  match: FindMatch,
  options: FindReplaceOptions,
  targets: FindTargets,
  range: DocRange | null = null
): FindEditResult {
  return editMatches(editor, [match], { type: "replace", options, targets }, range);
}

export function replaceAllInEditor(
  editor: Editor,
  options: FindReplaceOptions,
  targets: FindTargets,
  range: DocRange | null = null
): FindEditResult {
  const matches = findInEditor(editor, options, targets, range);
  return editMatches(editor, matches, { type: "replace", options, targets }, range);
}

/** The text of a match can carry formatting; a link's address can't. */
export function formattableMatches(matches: FindMatch[]): FindMatch[] {
  return matches.some((match) => match.link)
    ? matches.filter((match) => !match.link)
    : matches;
}

function rangeHasMark(doc: PMNode, { from, to }: DocRange, mark: FindFormatMark) {
  const type = doc.type.schema.marks[mark];
  if (!type || to > doc.content.size) return false;
  let has = false;
  let all = true;
  doc.nodesBetween(from, to, (node) => {
    if (!all) return false;
    if (!node.isText) return true;
    has = true;
    all = Boolean(type.isInSet(node.marks));
    return false;
  });
  return has && all;
}

/** True when every match already carries `mark` (so applying it toggles off). */
export function matchesHaveMark(
  editor: Editor,
  matches: FindMatch[],
  mark: FindFormatMark
): boolean {
  const { doc } = editor.state;
  const targets = formattableMatches(matches);
  return (
    targets.length > 0 &&
    targets.every((match) => {
      const holderPos = matchHolderPos(match);
      if (holderPos == null) return rangeHasMark(doc, match, mark);
      const holder = doc.nodeAt(holderPos);
      const note = holder && noteDocOf(holder);
      return note ? rangeHasMark(note, match, mark) : false;
    })
  );
}

/**
 * Toggle an inline mark on the given matches in one undoable step: removed
 * if every match already has it, otherwise added to all of them.
 */
export function toggleMarkOnMatches(
  editor: Editor,
  matches: FindMatch[],
  mark: FindFormatMark
): { added: boolean; changed: number; skipped: number } {
  const targets = formattableMatches(matches);
  const add = !matchesHaveMark(editor, targets, mark);
  const { changed, skipped } = editMatches(
    editor,
    targets,
    { type: "mark", mark, add },
    null
  );
  return { added: add, changed, skipped };
}

/** The open footnote card searches its own editor with everything on. */
export function noteCardTargets(targets: FindTargets): FindTargets {
  return { ...ALL_FIND_TARGETS, links: targets.links, code: targets.code };
}
