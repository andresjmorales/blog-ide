import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/core";
import { matchHolderPos, type FindMatch } from "@/lib/editor/findReplace";
import type { DocRange } from "@/lib/editor/findReplaceInEditor";
import {
  boxAtEditorPos,
  coordsBox,
  findEditorScroller,
  scrollRectIntoScroller,
} from "@/lib/editor/editorScroll";

export type FindHighlightState = {
  matches: FindMatch[];
  activeIndex: number;
  /** Soft highlight for find-in-selection bounds. */
  scopeRange: DocRange | null;
  /** Mapped in place so edits do not tear down and rebuild highlight marks. */
  decorations: DecorationSet;
};

export const findHighlightKey = new PluginKey<FindHighlightState>(
  "blogideFindHighlight"
);

const EMPTY: FindHighlightState = {
  matches: [],
  activeIndex: 0,
  scopeRange: null,
  decorations: DecorationSet.empty,
};

type FindHighlightFields = Omit<FindHighlightState, "decorations">;

function rangesEqual(
  a: DocRange | null | undefined,
  b: DocRange | null | undefined
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.from === b.from && a.to === b.to;
}

function matchesEqual(a: FindMatch[], b: FindMatch[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.from !== right.from ||
      left.to !== right.to ||
      left.footnotePos !== right.footnotePos ||
      left.captionPos !== right.captionPos ||
      Boolean(left.link) !== Boolean(right.link)
    ) {
      return false;
    }
  }
  return true;
}

export function findHighlightStatesEqual(
  a: FindHighlightFields,
  b: FindHighlightFields
): boolean {
  if (a === b) return true;
  return (
    a.activeIndex === b.activeIndex &&
    rangesEqual(a.scopeRange, b.scopeRange) &&
    matchesEqual(a.matches, b.matches)
  );
}

function mapFindMatch(match: FindMatch, tr: Transaction): FindMatch | null {
  const holder = matchHolderPos(match);
  if (holder != null) {
    const pos = tr.mapping.map(holder);
    if (!holderNodeAt(tr.doc, match, pos)) return null;
    if (pos === holder) return match;
    return match.footnotePos != null
      ? { ...match, footnotePos: pos }
      : { ...match, captionPos: pos };
  }
  const from = tr.mapping.map(match.from, 1);
  const to = tr.mapping.map(match.to, -1);
  if (to <= from) {
    return null;
  }
  if (from === match.from && to === match.to) {
    return match;
  }
  return { ...match, from, to };
}

/** The footnote or image a match belongs to, if it is still at `pos`. */
function holderNodeAt(doc: Transaction["doc"], match: FindMatch, pos: number) {
  const node = pos < doc.content.size ? doc.nodeAt(pos) : null;
  const type = match.footnotePos != null ? "footnoteRef" : "image";
  return node?.type.name === type ? node : null;
}

type FindDecorationSpec = { findIndex?: number };

function matchDecoration(
  doc: Transaction["doc"],
  match: FindMatch,
  index: number,
  active: boolean
): Decoration | null {
  const cls = `blogide-find-match${active ? " is-current" : ""}`;
  const spec: FindDecorationSpec = { findIndex: index };
  const holder = matchHolderPos(match);
  if (holder != null) {
    const node = holderNodeAt(doc, match, holder);
    if (!node) return null;
    const kind = match.footnotePos != null ? "is-footnote" : "is-caption";
    return Decoration.node(
      holder,
      holder + node.nodeSize,
      { class: `${cls} ${kind}` },
      spec
    );
  }
  if (match.from >= match.to) return null;
  return Decoration.inline(
    match.from,
    match.to,
    { class: match.link ? `${cls} is-link` : cls },
    spec
  );
}

function createFindDecorations(
  doc: Transaction["doc"],
  matches: FindMatch[],
  activeIndex: number,
  scopeRange: DocRange | null
): DecorationSet {
  const decos: Decoration[] = [];
  if (scopeRange && scopeRange.from < scopeRange.to) {
    decos.push(
      Decoration.inline(scopeRange.from, scopeRange.to, {
        class: "blogide-find-scope",
      })
    );
  }
  matches.forEach((match, i) => {
    const deco = matchDecoration(doc, match, i, i === activeIndex);
    if (deco) decos.push(deco);
  });
  return decos.length === 0
    ? DecorationSet.empty
    : DecorationSet.create(doc, decos);
}

/** Moving to another match redraws two highlights, not all of them. */
function moveActiveDecoration(
  doc: Transaction["doc"],
  state: FindHighlightState,
  nextIndex: number
): DecorationSet {
  let set = state.decorations;
  for (const [index, active] of [
    [state.activeIndex, false],
    [nextIndex, true],
  ] as const) {
    const match = state.matches[index];
    const deco = match && matchDecoration(doc, match, index, active);
    if (!deco) continue;
    const old = set.find(
      deco.from,
      deco.to,
      (spec: FindDecorationSpec) => spec.findIndex === index
    );
    set = set.remove(old).add(doc, [deco]);
  }
  return set;
}

function restoreHolderDecorations(
  doc: Transaction["doc"],
  decorations: DecorationSet,
  matches: FindMatch[],
  activeIndex: number
): DecorationSet {
  let next = decorations;
  matches.forEach((match, i) => {
    const holder = matchHolderPos(match);
    if (holder == null) return;
    const drawn = next
      .find(holder, holder + 1, (spec: FindDecorationSpec) => spec.findIndex != null)
      .some((deco) => deco.from === holder && deco.to === holder + 1);
    if (drawn) return;
    const deco = matchDecoration(doc, match, i, i === activeIndex);
    if (deco) next = next.add(doc, [deco]);
  });
  return next;
}

/**
 * Keep highlights through edits (browser-style). FindReplacePanel re-scans
 * after updates and replaces mapped ranges when the query no longer matches.
 */
export function mapFindHighlightState(
  value: FindHighlightState,
  tr: Transaction
): FindHighlightState {
  if (value.matches.length === 0 && !value.scopeRange) {
    return value;
  }

  let decorations = value.decorations.map(tr.mapping, tr.doc);
  let changed = decorations !== value.decorations;
  const matches: FindMatch[] = [];
  /** Where the current match ends up once vanished ones are gone. */
  let active = value.activeIndex;
  value.matches.forEach((match, i) => {
    const mapped = mapFindMatch(match, tr);
    if (!mapped) {
      changed = true;
      if (i < value.activeIndex) active -= 1;
      return;
    }
    if (mapped !== match) {
      changed = true;
    }
    matches.push(mapped);
  });

  let scopeRange = value.scopeRange;
  if (scopeRange) {
    const from = tr.mapping.map(scopeRange.from, 1);
    const to = tr.mapping.map(scopeRange.to, -1);
    if (from >= to) {
      scopeRange = null;
      changed = true;
    } else if (from !== scopeRange.from || to !== scopeRange.to) {
      scopeRange = { from, to };
      changed = true;
    }
  }

  const activeIndex =
    matches.length === 0 ? 0 : Math.min(active, matches.length - 1);

  // setNodeMarkup (note attr sync) drops node decorations on that atom.
  // Re-add only those so mapped inline hits are not torn down.
  const restored = restoreHolderDecorations(
    tr.doc,
    decorations,
    matches,
    activeIndex
  );
  if (restored !== decorations) {
    changed = true;
    decorations = restored;
  }

  if (!changed) {
    return value;
  }

  return {
    matches,
    activeIndex,
    scopeRange,
    decorations,
  };
}

/**
 * Soft find highlights via decorations — does not move the selection or
 * steal focus from the find input.
 */
export const FindHighlight = Extension.create({
  name: "findHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<FindHighlightState>({
        key: findHighlightKey,
        state: {
          init: () => EMPTY,
          apply(tr, value) {
            const meta = tr.getMeta(findHighlightKey) as
              | FindHighlightState
              | undefined;
            if (meta) {
              return meta;
            }
            if (!tr.docChanged) {
              return value;
            }
            return mapFindHighlightState(value, tr);
          },
        },
        props: {
          decorations(state) {
            const pluginState = findHighlightKey.getState(state);
            if (
              !pluginState ||
              (pluginState.matches.length === 0 && !pluginState.scopeRange)
            ) {
              return null;
            }
            return pluginState.decorations;
          },
        },
      }),
    ];
  },
});

/** Returns true when a highlight transaction was dispatched. */
export function setFindHighlights(
  editor: Editor,
  matches: FindMatch[],
  activeIndex: number,
  scopeRange: DocRange | null = null
): boolean {
  const fields: FindHighlightFields = {
    matches,
    activeIndex: matches.length === 0 ? 0 : activeIndex,
    scopeRange,
  };
  const current = findHighlightKey.getState(editor.state);
  if (current && findHighlightStatesEqual(current, fields)) {
    return false;
  }
  const { doc } = editor.state;
  const next: FindHighlightState = {
    ...fields,
    decorations:
      current &&
      current.matches === matches &&
      rangesEqual(current.scopeRange, scopeRange)
        ? moveActiveDecoration(doc, current, fields.activeIndex)
        : createFindDecorations(
            doc,
            fields.matches,
            fields.activeIndex,
            fields.scopeRange
          ),
  };
  const tr = editor.state.tr.setMeta(findHighlightKey, next);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}

export function clearFindHighlights(editor: Editor): void {
  setFindHighlights(editor, [], 0, null);
}

export const FIND_CURRENT_MATCH_SELECTOR = ".blogide-find-match.is-current";

function paintedMatchBox(
  editor: Editor
): { top: number; height: number } | null {
  const el = editor.view.dom.querySelector(FIND_CURRENT_MATCH_SELECTOR);
  if (!(el instanceof HTMLElement)) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  return { top: rect.top, height: Math.max(1, rect.height) };
}

function matchBox(
  editor: Editor,
  match: FindMatch
): { top: number; height: number } | null {
  const painted = paintedMatchBox(editor);
  if (painted) return painted;
  const holder = matchHolderPos(match);
  if (holder != null) {
    return boxAtEditorPos(editor, holder) ?? coordsBox(editor, holder);
  }
  return coordsBox(editor, match.from, match.to);
}

/**
 * Scroll so the painted Find highlight sits in the essay scroller.
 * Prefers the live `.is-current` mark (coordsAtPos is flaky at block
 * edges). Avoids `Element.scrollIntoView`, which yanks outer panels.
 */
export function scrollMatchIntoView(editor: Editor, match: FindMatch): void {
  const attempt = (left: number) => {
    if (editor.isDestroyed) return;
    const scroller = findEditorScroller(editor);
    const box = matchBox(editor, match);
    if (!scroller || !box) {
      if (left > 0) requestAnimationFrame(() => attempt(left - 1));
      return;
    }
    scrollRectIntoScroller(scroller, box, { behavior: "auto" });
  };
  requestAnimationFrame(() => attempt(5));
}
