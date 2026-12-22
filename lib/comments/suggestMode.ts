import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { projectText } from "@/lib/comments/anchors";
import { suggestionFromEdit, type NewSuggestion } from "@/lib/comments/suggestions";

/**
 * Suggesting mode for an invitee: they type into the shared essay and the
 * change becomes a suggestion, like Google Docs.
 *
 * The editor holds the owner's text plus at most one local edit (the
 * draft), drawn as struck and inserted words. When the caret leaves the
 * words being edited, the draft is handed to `onSuggest` and the text goes
 * back to the owner's version; from then on the saved suggestion is painted
 * by the comment highlights like everyone else's.
 *
 * Only text inside one paragraph can change. Everything else (formatting,
 * new paragraphs, footnotes, images) is refused in filterTransaction, so
 * the comparison below never looks beyond one paragraph.
 */

export type SuggestionDraft = {
  /** Position of the edited paragraph; the same in both versions. */
  blockPos: number;
  /** The new words in the current doc. */
  from: number;
  to: number;
  /** The replaced words in the owner's version. */
  baseFrom: number;
  baseTo: number;
  removed: string;
  inserted: string;
};

type SuggestModeState = {
  enabled: boolean;
  /** The owner's text while a draft is open. */
  base: PMNode | null;
  draft: SuggestionDraft | null;
};

type SuggestModeMeta = { enabled?: boolean; reset?: true };

export const suggestModeKey = new PluginKey<SuggestModeState>("blogideSuggestMode");

const OFF: SuggestModeState = { enabled: false, base: null, draft: null };

/** Below the server's limits, leaving room to widen to whole words. */
const MAX_REMOVED = 1000;
const MAX_INSERTED = 3000;

const ATOM = "\ufffc";

/** Paragraph text where each character is one position. */
function blockText(block: PMNode): string {
  return block.textBetween(0, block.content.size, undefined, (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : ATOM
  );
}

function inlineAtoms(block: PMNode): PMNode[] {
  const atoms: PMNode[] = [];
  block.forEach((child) => {
    if (!child.isText) atoms.push(child);
  });
  return atoms;
}

/**
 * The single text edit between two versions. `null` when they are the same,
 * `"refused"` when the difference is more than text inside one paragraph.
 */
export function draftBetween(
  base: PMNode,
  doc: PMNode
): SuggestionDraft | null | "refused" {
  const start = base.content.findDiffStart(doc.content);
  if (start == null) return null;
  const $start = base.resolve(start);
  if (!$start.parent.isTextblock) return "refused";
  const blockPos = $start.before();
  const baseBlock = $start.parent;
  const block = doc.nodeAt(blockPos);
  if (!block || !baseBlock.sameMarkup(block)) return "refused";
  const end = base.content.findDiffEnd(doc.content);
  if (
    end &&
    (end.a > blockPos + 1 + baseBlock.content.size ||
      end.b > blockPos + 1 + block.content.size)
  ) {
    return "refused";
  }
  const before = inlineAtoms(baseBlock);
  const after = inlineAtoms(block);
  if (before.length !== after.length || before.some((atom, i) => !atom.eq(after[i]))) {
    return "refused";
  }
  const old = blockText(baseBlock);
  const now = blockText(block);
  if (old === now) return "refused"; // formatting only
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head += 1;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < now.length - head &&
    old[old.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail += 1;
  }
  const removed = old.slice(head, old.length - tail);
  const inserted = now.slice(head, now.length - tail);
  if (/[\ufffc\n]/.test(removed + inserted)) return "refused";
  if (removed.length > MAX_REMOVED || inserted.length > MAX_INSERTED) return "refused";
  // An anchor needs words to hold on to.
  if (!old.replaceAll(ATOM, "").trim()) return "refused";
  const origin = blockPos + 1;
  return {
    blockPos,
    from: origin + head,
    to: origin + now.length - tail,
    baseFrom: origin + head,
    baseTo: origin + old.length - tail,
    removed,
    inserted,
  };
}

/** The draft as something to save, against the owner's text. */
export function suggestionFromDraft(
  base: PMNode,
  draft: SuggestionDraft
): NewSuggestion | null {
  const block = base.nodeAt(draft.blockPos);
  if (!block) return null;
  const raw = blockText(block);
  const { text, segments } = projectText(base);
  const origin = draft.blockPos + 1;
  const first = segments.find((segment) => segment.pos >= origin);
  if (!first) return null;
  // Text offsets skip atoms; positions count them.
  const textLength = (upTo: number) => raw.slice(0, upTo).replaceAll(ATOM, "").length;
  const blockStart = first.start - textLength(first.pos - origin);
  return suggestionFromEdit(text, {
    start: blockStart + textLength(draft.baseFrom - origin),
    end: blockStart + textLength(draft.baseTo - origin),
    insert: draft.inserted,
  });
}

/** The caret is still in the word(s) being changed. */
function selectionInDraft(state: EditorState, draft: SuggestionDraft): boolean {
  const { $from, $to } = state.selection;
  if (!$from.parent.isTextblock || !$from.sameParent($to)) return false;
  if ($from.before() !== draft.blockPos) return false;
  const text = blockText($from.parent);
  const origin = draft.blockPos + 1;
  let from = draft.from - origin;
  let to = draft.to - origin;
  while (from > 0 && /[^\s\ufffc]/.test(text[from - 1])) from -= 1;
  while (to < text.length && /[^\s\ufffc]/.test(text[to])) to += 1;
  return $from.parentOffset >= from && $to.parentOffset <= to;
}

export type SuggestModeOptions = {
  onSuggest: ((suggestion: NewSuggestion) => void) | null;
  /** An edit was refused because it isn't text inside one paragraph. */
  onRefused: (() => void) | null;
};

/** Undo must not reach edits that already left as suggestions. */
function clearHistory(editor: Editor) {
  const history = editor.state.plugins.find((plugin) =>
    (plugin as unknown as { key: string }).key.startsWith("history$")
  );
  if (!history) return;
  editor.unregisterPlugin("history");
  editor.registerPlugin(history);
}

/** Put the owner's words back; the selection stays where it is. */
function revertDraft(editor: Editor): SuggestModeState | null {
  const value = suggestModeKey.getState(editor.state);
  if (!value?.draft || !value.base) return null;
  const { draft, base } = value;
  const tr = editor.state.tr
    .replace(draft.from, draft.to, base.slice(draft.baseFrom, draft.baseTo))
    .setMeta(suggestModeKey, { reset: true } satisfies SuggestModeMeta)
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  clearHistory(editor);
  return value;
}

/** Save the open draft as a suggestion. Returns false when there is none. */
export function commitSuggestionDraft(editor: Editor): boolean {
  if (editor.isDestroyed) return false;
  const value = revertDraft(editor);
  if (!value) return false;
  const suggestion = suggestionFromDraft(value.base!, value.draft!);
  if (suggestion) optionsOf(editor)?.onSuggest?.(suggestion);
  return true;
}

export function discardSuggestionDraft(editor: Editor): boolean {
  return !editor.isDestroyed && revertDraft(editor) != null;
}

export function hasSuggestionDraft(editor: Editor): boolean {
  return !editor.isDestroyed && suggestModeKey.getState(editor.state)?.draft != null;
}

export function isSuggesting(editor: Editor): boolean {
  return !editor.isDestroyed && Boolean(suggestModeKey.getState(editor.state)?.enabled);
}

export function setSuggesting(editor: Editor, enabled: boolean): void {
  if (editor.isDestroyed || isSuggesting(editor) === enabled) return;
  if (!enabled) commitSuggestionDraft(editor);
  editor.view.dispatch(
    editor.state.tr.setMeta(suggestModeKey, { enabled } satisfies SuggestModeMeta)
  );
  editor.setEditable(enabled, false);
}

function optionsOf(editor: Editor): SuggestModeOptions | undefined {
  return editor.extensionManager.extensions.find((e) => e.name === "suggestMode")
    ?.options as SuggestModeOptions | undefined;
}

/** setContent and our own reverts replace the text on purpose. */
function isOwnChange(tr: Transaction): boolean {
  return Boolean(tr.getMeta(suggestModeKey)) || tr.getMeta("preventUpdate") === true;
}

export const SuggestMode = Extension.create<SuggestModeOptions>({
  name: "suggestMode",
  // Before the editing shortcuts, so Enter and Mod-K never reach them.
  priority: 1000,

  addOptions() {
    return { onSuggest: null, onRefused: null };
  },

  addProseMirrorPlugins() {
    const { editor, options } = this;
    return [
      new Plugin<SuggestModeState>({
        key: suggestModeKey,
        state: {
          init: () => OFF,
          apply(tr, value, oldState) {
            const meta = tr.getMeta(suggestModeKey) as SuggestModeMeta | undefined;
            if (meta?.enabled !== undefined) {
              return { enabled: meta.enabled, base: null, draft: null };
            }
            if (!value.enabled || !tr.docChanged) return value;
            if (isOwnChange(tr)) return { ...value, base: null, draft: null };
            const base = value.base ?? oldState.doc;
            const draft = draftBetween(base, tr.doc);
            return draft && draft !== "refused"
              ? { ...value, base, draft }
              : { ...value, base: null, draft: null };
          },
        },
        filterTransaction(tr, state) {
          const value = suggestModeKey.getState(state);
          if (!value?.enabled || !tr.docChanged || isOwnChange(tr)) return true;
          const allowed =
            tr.steps.every((step) => step.toJSON().stepType === "replace") &&
            draftBetween(value.base ?? state.doc, tr.doc) !== "refused";
          if (!allowed) queueMicrotask(() => options.onRefused?.());
          return allowed;
        },
        props: {
          decorations(state) {
            const draft = suggestModeKey.getState(state)?.draft;
            if (!draft) return null;
            const decorations: Decoration[] = [];
            if (draft.removed) {
              decorations.push(
                Decoration.widget(
                  draft.from,
                  () => {
                    const el = document.createElement("del");
                    el.className = "blogide-suggest-del";
                    el.contentEditable = "false";
                    el.textContent = draft.removed;
                    return el;
                  },
                  { side: -1, key: `draft-del:${draft.removed}` }
                )
              );
            }
            if (draft.to > draft.from) {
              decorations.push(
                Decoration.inline(draft.from, draft.to, {
                  nodeName: "ins",
                  class: "blogide-suggest-ins",
                })
              );
            }
            return DecorationSet.create(state.doc, decorations);
          },
          handleKeyDown(view, event) {
            if (!suggestModeKey.getState(view.state)?.enabled || event.isComposing) {
              return false;
            }
            if (event.key === "Enter") {
              if (!commitSuggestionDraft(editor)) options.onRefused?.();
              return true;
            }
            if (event.key === "Escape") return discardSuggestionDraft(editor);
            const mod = event.metaKey || event.ctrlKey;
            return mod && ["b", "i", "k"].includes(event.key.toLowerCase());
          },
          handlePaste(view, event) {
            if (!suggestModeKey.getState(view.state)?.enabled) return false;
            const text = (event.clipboardData?.getData("text/plain") ?? "")
              .replace(/\s*[\r\n]+\s*/g, " ")
              .trim();
            if (text) view.dispatch(view.state.tr.insertText(text));
            return true;
          },
          handleDOMEvents: {
            blur() {
              // Clicking the comments or the toolbar ends the edit; switching
              // to another window doesn't (the editor keeps document focus).
              setTimeout(() => {
                if (editor.isDestroyed) return;
                if (!editor.view.dom.contains(document.activeElement)) {
                  commitSuggestionDraft(editor);
                }
              }, 0);
              return false;
            },
          },
        },
        view: () => ({
          update(view) {
            const draft = suggestModeKey.getState(view.state)?.draft;
            if (!draft || view.composing || selectionInDraft(view.state, draft)) return;
            // Not inside an update; and look again, the caret may be back.
            queueMicrotask(() => {
              if (editor.isDestroyed || view.composing) return;
              const now = suggestModeKey.getState(editor.state)?.draft;
              if (now && !selectionInDraft(editor.state, now)) {
                commitSuggestionDraft(editor);
              }
            });
          },
        }),
      }),
    ];
  },
});
