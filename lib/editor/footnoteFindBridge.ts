/**
 * Bridge between Find and the places that show a footnote's text: the popup
 * card (the "session": which note is open at which match) and the read-only
 * copies in the sidebar and after the essay (the "hits").
 */

import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { noteDocOf } from "@/lib/editor/findNotes";
import type { FindMatch, FindTargets } from "@/lib/editor/findReplace";
import type { NoteHighlight } from "@/lib/editor/noteHighlight";

export type FootnoteFindSession = {
  footnoteId: string;
  /** 0-based index among matches that share this footnote. */
  occurrence: number;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  targets: FindTargets;
};

type SessionOptions = Omit<FootnoteFindSession, "footnoteId" | "occurrence">;

type Listener = () => void;

let session: FootnoteFindSession | null = null;
const listeners = new Set<Listener>();

export function getFootnoteFindSession(): FootnoteFindSession | null {
  return session;
}

export function subscribeFootnoteFindSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function footnoteFindSessionsEqual(
  a: FootnoteFindSession | null,
  b: FootnoteFindSession | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.footnoteId === b.footnoteId &&
    a.occurrence === b.occurrence &&
    a.query === b.query &&
    a.regex === b.regex &&
    a.caseSensitive === b.caseSensitive &&
    a.targets.links === b.targets.links &&
    a.targets.code === b.targets.code
  );
}

export function setFootnoteFindSession(
  next: FootnoteFindSession | null
): void {
  if (footnoteFindSessionsEqual(session, next)) {
    return;
  }
  session = next;
  emit();
}

/**
 * Derive the active footnote find session from main-doc match list.
 * With `openCard: false` (re-scan after an essay edit) it only keeps an
 * already-open card in sync and never opens one — a card the writer closed
 * must not pop back up on the next keystroke.
 */
export function syncFootnoteFindSession(
  editor: Editor,
  matches: FindMatch[],
  activeIndex: number,
  options: SessionOptions,
  { openCard = true }: { openCard?: boolean } = {}
): void {
  if (!options.query || matches.length === 0) {
    setFootnoteFindSession(null);
    return;
  }
  const match = matches[activeIndex];
  if (!match || match.footnotePos == null) {
    setFootnoteFindSession(null);
    return;
  }
  const node = editor.state.doc.nodeAt(match.footnotePos);
  if (!node || node.type.name !== "footnoteRef") {
    setFootnoteFindSession(null);
    return;
  }
  const footnoteId = String(node.attrs.id ?? "");
  if (!footnoteId) {
    setFootnoteFindSession(null);
    return;
  }
  if (!openCard && session?.footnoteId !== footnoteId) {
    setFootnoteFindSession(null);
    return;
  }

  let occurrence = 0;
  for (let i = 0; i < activeIndex; i++) {
    if (matches[i].footnotePos === match.footnotePos) {
      occurrence += 1;
    }
  }

  setFootnoteFindSession({
    footnoteId,
    occurrence,
    query: options.query,
    regex: options.regex,
    caseSensitive: options.caseSensitive,
    targets: options.targets,
  });
}

/* ---------- the notes' other copies ---------- */

export type FootnoteFindHits = {
  /** Highlights by footnote id. */
  notes: ReadonlyMap<string, NoteHighlight>;
  total: number;
  /** The current match, when it is in a note. */
  active: { footnoteId: string; occurrence: number } | null;
};

const NO_HITS: FootnoteFindHits = { notes: new Map(), total: 0, active: null };

let hits = NO_HITS;
let hitsSource: { matches: FindMatch[]; doc: PMNode } | null = null;
const hitListeners = new Set<Listener>();

export function getFootnoteFindHits(): FootnoteFindHits {
  return hits;
}

export function subscribeFootnoteFindHits(listener: Listener): () => void {
  hitListeners.add(listener);
  return () => {
    hitListeners.delete(listener);
  };
}

function setHits(next: FootnoteFindHits): void {
  if (next === hits) return;
  hits = next;
  for (const listener of hitListeners) listener();
}

export function clearFootnoteFindHits(): void {
  hitsSource = null;
  setHits(NO_HITS);
}

function sameHighlight(a: NoteHighlight | undefined, b: NoteHighlight): boolean {
  return (
    a != null &&
    a.length === b.length &&
    a.ranges.length === b.ranges.length &&
    a.ranges.every(
      (range, i) => range.from === b.ranges[i]!.from && range.to === b.ranges[i]!.to
    )
  );
}

function noteHighlight(note: PMNode, matches: FindMatch[]): NoteHighlight {
  // Positions count tags; the rendered copies only share the characters.
  const chars = (pos: number) => note.textBetween(0, pos, "", () => "").length;
  return {
    length: chars(note.content.size),
    ranges: matches.map((match) => ({ from: chars(match.from), to: chars(match.to) })),
  };
}

/** Publish which words to highlight in the sidebar and the Notes section. */
export function publishFootnoteFindHits(
  editor: Editor,
  matches: FindMatch[],
  activeIndex: number
): void {
  const { doc } = editor.state;
  let { notes, total } = hits;
  if (hitsSource?.matches !== matches || hitsSource.doc !== doc) {
    const byPos = new Map<number, FindMatch[]>();
    for (const match of matches) {
      if (match.footnotePos == null) continue;
      const list = byPos.get(match.footnotePos);
      if (list) list.push(match);
      else byPos.set(match.footnotePos, [match]);
    }
    const next = new Map<string, NoteHighlight>();
    let changed = byPos.size !== notes.size;
    total = 0;
    for (const [pos, list] of byPos) {
      const holder = doc.nodeAt(pos);
      const note = holder?.type.name === "footnoteRef" ? noteDocOf(holder) : null;
      if (!holder || !note) continue;
      const id = String(holder.attrs.id ?? "");
      const made = noteHighlight(note, list);
      const before = notes.get(id);
      const same = sameHighlight(before, made);
      if (!same) changed = true;
      // Unchanged notes keep their object, so their rows don't re-render.
      next.set(id, same ? before! : made);
      total += list.length;
    }
    if (changed) notes = next;
    hitsSource = { matches, doc };
  }

  let active: FootnoteFindHits["active"] = null;
  const match = matches[activeIndex];
  if (match?.footnotePos != null) {
    const footnoteId = String(doc.nodeAt(match.footnotePos)?.attrs.id ?? "");
    let occurrence = 0;
    for (let i = activeIndex - 1; i >= 0; i -= 1) {
      if (matches[i]!.footnotePos !== match.footnotePos) break;
      occurrence += 1;
    }
    active =
      hits.active?.footnoteId === footnoteId && hits.active.occurrence === occurrence
        ? hits.active
        : { footnoteId, occurrence };
  }
  if (notes === hits.notes && total === hits.total && active === hits.active) return;
  setHits({ notes, total, active });
}
