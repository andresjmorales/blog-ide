"use client";

import { ToolbarGlyph } from "@/components/ToolbarGlyph";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import {
  findInEditor,
  formattableMatches,
  matchesHaveMark,
  replaceAllInEditor,
  replaceMatch,
  toggleMarkOnMatches,
  type DocRange,
  type FindFormatMark,
} from "@/lib/editor/findReplaceInEditor";
import {
  ALL_FIND_TARGETS,
  DEFAULT_FIND_TARGETS,
  escapeRegex,
  matchIndexFrom,
  regexError,
  type FindMatch,
  type FindTargets,
  type MatchPlace,
} from "@/lib/editor/findReplace";
import {
  clearFindHighlights,
  findHighlightKey,
  scrollMatchIntoView,
  setFindHighlights,
} from "@/lib/editor/findHighlight";
import {
  clearFootnoteFindHits,
  publishFootnoteFindHits,
  setFootnoteFindSession,
  syncFootnoteFindSession,
} from "@/lib/editor/footnoteFindBridge";
import {
  EDITOR_WORK_MS,
  cancelEditorWork,
  flushEditorWork,
  hasScheduledEditorWork,
  scheduleEditorWork,
} from "@/lib/editor/workSchedule";
import {
  insertIntoTextControl,
  setTextInsertTarget,
} from "@/lib/editor/textInsertTarget";

/** Max chars to seed Find from the current selection (single-line only). */
const SEED_QUERY_MAX_CHARS = 80;

/**
 * Queries this short match nearly everywhere in a long essay, and so do a few
 * longer ones ("the"). Drawing that many highlights on each keystroke lags,
 * so both wait for a brief pause; anything else shows instantly.
 */
const SHORT_QUERY_MAX_CHARS = 2;
const MANY_MATCHES = 400;
const QUERY_WORK_ID = "find-query";
const RESCAN_WORK_ID = "find-rescan";

/** Typing pause before Find opens a footnote card for the active match. */
const FOOTNOTE_CARD_TYPING_PAUSE_MS = 400;

type Props = {
  editor: Editor;
  onClose: () => void;
  /** Selection captured when Find was opened (survives focus loss). */
  initialStickyRange: DocRange | null;
  /** Search for this at once (opened from a search across essays). */
  initialQuery?: string;
  /** Incremented on each Ctrl+F / Find click to refocus the find field. */
  focusNonce?: number;
};

type Options = {
  query: string;
  replacement: string;
  regex: boolean;
  caseSensitive: boolean;
  targets: FindTargets;
  /** Find only inside this selection. */
  range: DocRange | null;
};

/**
 * Ctrl+F with a new selection remounts the panel; the choices made in it
 * should survive that, and closing and reopening it.
 */
let remembered: Omit<Options, "query" | "range"> = {
  replacement: "",
  regex: false,
  caseSensitive: false,
  targets: DEFAULT_FIND_TARGETS,
};
/** The query of a panel that is still open, for a remount to pick up. */
let openQuery: { editor: Editor; query: string } | null = null;

function remember(editor: Editor, options: Options) {
  const { query, replacement, regex, caseSensitive, targets } = options;
  openQuery = { editor, query };
  remembered = { replacement, regex, caseSensitive, targets };
}

function forgetQuery() {
  openQuery = null;
}

const PLACES: { id: keyof FindTargets; label: string; title: string }[] = [
  { id: "body", label: "Text", title: "Paragraphs, lists, quotes, tables, captions" },
  { id: "headings", label: "Headings", title: "Headings" },
  { id: "footnotes", label: "Footnotes", title: "The text of footnotes" },
];
const EXTRAS: { id: keyof FindTargets; label: string; title: string }[] = [
  {
    id: "links",
    label: "Link URLs",
    title: "Also the addresses links point to (the words of a link always count)",
  },
  { id: "code", label: "Code", title: "Also code spans and code blocks" },
];

/** Same faces as the toolbar's Bold / Italic / Strikethrough buttons. */
const FORMAT_BUTTONS: { mark: FindFormatMark; name: string }[] = [
  { mark: "bold", name: "Bold" },
  { mark: "italic", name: "Italic" },
  { mark: "strike", name: "Strikethrough" },
];

/** A short selection is something to look for, not a place to look in. */
function seedFromSelection(editor: Editor, range: DocRange): string {
  const { doc } = editor.state;
  if (range.to > doc.content.size) return "";
  const text = doc.textBetween(range.from, range.to, "\n", "\n");
  return text.length <= SEED_QUERY_MAX_CHARS && !text.includes("\n") ? text : "";
}

function initialOptions(
  editor: Editor,
  selection: DocRange | null,
  query: string | undefined
): Options {
  if (query != null) {
    // Search across essays reads the markdown, so it also finds words in
    // addresses and code. Look there only when nothing else matches.
    const plain = { query, regex: false, caseSensitive: false };
    const found = findInEditor(editor, plain, DEFAULT_FIND_TARGETS).length > 0;
    return {
      ...plain,
      replacement: remembered.replacement,
      targets: found ? DEFAULT_FIND_TARGETS : ALL_FIND_TARGETS,
      range: null,
    };
  }
  const seed = selection ? seedFromSelection(editor, selection) : "";
  const kept = openQuery?.editor === editor ? openQuery.query : "";
  return {
    ...remembered,
    query: seed ? (remembered.regex ? escapeRegex(seed) : seed) : kept,
    range: seed ? null : selection,
  };
}

function matchCount(n: number): string {
  return `${n.toLocaleString()} match${n === 1 ? "" : "es"}`;
}

/** Clicking a button must not take focus (or the phone keyboard) anywhere. */
function keepFocus(event: ReactMouseEvent) {
  event.preventDefault();
}

export function FindReplacePanel({
  editor,
  onClose,
  initialStickyRange,
  initialQuery,
  focusNonce = 0,
}: Props) {
  const [options, setOptions] = useState<Options>(() =>
    initialOptions(editor, initialStickyRange, initialQuery)
  );
  const [found, setFound] = useState<{ matches: FindMatch[]; index: number }>({
    matches: [],
    index: 0,
  });
  /** What the last action did, or why it couldn't. */
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  /** Format buttons act on every match, or only the current one. */
  const [formatTarget, setFormatTarget] = useState<"all" | "current">("all");
  const { matches, index } = found;
  const { query, replacement, regex, caseSensitive, targets, range } = options;
  const error = regexError(options);

  // The essay changes under timers and editor events, where render-time
  // values are stale. These are written together with the state above.
  const optionsRef = useRef(options);
  const foundRef = useRef(found);
  /** Pending footnote-card open while the query is still being typed. */
  const footnoteSyncTimerRef = useRef<number | null>(null);
  /** The writer clicked or typed in the essay after the last match was shown. */
  const userMovedRef = useRef(false);
  /** Replace and format re-scan themselves, at once. */
  const ownEditRef = useRef(false);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  function change(patch: Partial<Options>) {
    const next = { ...optionsRef.current, ...patch };
    optionsRef.current = next;
    setOptions(next);
    remember(editor, next);
  }

  /**
   * Open the footnote card for the active match. While the query is still
   * being typed, wait for a pause so cards don't flash open mid-word.
   * `openCard: false` only keeps an already-open card in sync.
   */
  function syncFootnotes({ typing = false, openCard = true } = {}) {
    if (footnoteSyncTimerRef.current != null) {
      window.clearTimeout(footnoteSyncTimerRef.current);
      footnoteSyncTimerRef.current = null;
    }
    const { matches: list, index: at } = foundRef.current;
    publishFootnoteFindHits(editor, list, at);
    if (typing && list[at]?.footnotePos != null) {
      setFootnoteFindSession(null);
      footnoteSyncTimerRef.current = window.setTimeout(() => {
        footnoteSyncTimerRef.current = null;
        syncFootnotes();
      }, FOOTNOTE_CARD_TYPING_PAUSE_MS);
      return;
    }
    syncFootnoteFindSession(editor, list, at, optionsRef.current, { openCard });
  }

  /** Show `list[at]` as the current match. */
  function show(
    list: FindMatch[],
    at: number,
    how: { scroll?: boolean; typing?: boolean; openCard?: boolean } = {}
  ) {
    foundRef.current = { matches: list, index: at };
    setFound(foundRef.current);
    setFindHighlights(editor, list, at, optionsRef.current.range);
    syncFootnotes(how);
    if (how.scroll && list[at]) {
      userMovedRef.current = false;
      scrollMatchIntoView(editor, list[at]);
    }
  }

  function scan(): FindMatch[] {
    const { range: within, ...search } = optionsRef.current;
    return findInEditor(editor, search, search.targets, within);
  }

  /**
   * Search again. `from` is where the current match should be: the first one
   * at or after it. By default that is the caret, like a word processor.
   */
  function search(
    how: Parameters<typeof show>[2] & { from?: MatchPlace; list?: FindMatch[] } = {}
  ) {
    cancelEditorWork(QUERY_WORK_ID);
    cancelEditorWork(RESCAN_WORK_ID);
    setNotice(null);
    const list = how.list ?? scan();
    const from = how.from ?? { from: editor.state.selection.from };
    show(list, matchIndexFrom(list, from), how);
  }

  /** The current match, wherever edits have moved it. */
  function currentPlace(): MatchPlace | undefined {
    const drawn = findHighlightKey.getState(editor.state);
    return drawn?.matches[drawn.activeIndex];
  }

  /** Changed how to search: apply it and keep going from the same spot. */
  function changeSearch(patch: Partial<Options>) {
    const from = currentPlace();
    change(patch);
    search({ scroll: true, from });
    findInputRef.current?.focus({ preventScroll: true });
  }

  /** Buttons act on what is in the essay now, not on a scan about to run. */
  function catchUp() {
    flushEditorWork(QUERY_WORK_ID);
    flushEditorWork(RESCAN_WORK_ID);
  }

  function onQueryInput(next: string) {
    change({ query: next });
    const delayed = () => search({ scroll: true, typing: true });
    if (next.length > 0 && next.length <= SHORT_QUERY_MAX_CHARS) {
      scheduleEditorWork(QUERY_WORK_ID, EDITOR_WORK_MS.findShortQuery, delayed);
      return;
    }
    const list = scan();
    if (list.length > MANY_MATCHES) {
      scheduleEditorWork(QUERY_WORK_ID, EDITOR_WORK_MS.findShortQuery, delayed);
      return;
    }
    search({ scroll: true, typing: true, list });
  }

  /**
   * Going back to the Find field after selecting something in the essay is
   * the same as pressing Ctrl+F on it.
   */
  function adoptEditorSelectionIfAny() {
    const { from, to, empty } = editor.state.selection;
    if (empty || !userMovedRef.current) return;
    userMovedRef.current = false;
    const seed = seedFromSelection(editor, { from, to });
    if (seed) {
      change({
        query: optionsRef.current.regex ? escapeRegex(seed) : seed,
        range: null,
      });
    } else {
      change({ range: { from, to } });
    }
    search({ scroll: Boolean(optionsRef.current.query) });
  }

  useEffect(() => {
    remember(editor, optionsRef.current);
    search({
      scroll: Boolean(optionsRef.current.query),
      from: initialQuery != null ? { from: 0 } : undefined,
    });
    findInputRef.current?.focus({ preventScroll: true });
    findInputRef.current?.select();
    return () => {
      // A remount has already read it.
      forgetQuery();
      cancelEditorWork(QUERY_WORK_ID);
      cancelEditorWork(RESCAN_WORK_ID);
      if (footnoteSyncTimerRef.current != null) {
        window.clearTimeout(footnoteSyncTimerRef.current);
      }
      if (!editor.isDestroyed) clearFindHighlights(editor);
      setFootnoteFindSession(null);
      clearFootnoteFindHits();
    };
    // Mount-only: a new selection or request remounts the panel by key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // Ctrl+F while Find is already open: back to the field, and to the match.
  const lastFocusNonceRef = useRef(focusNonce);
  useEffect(() => {
    if (lastFocusNonceRef.current === focusNonce) return;
    lastFocusNonceRef.current = focusNonce;
    findInputRef.current?.focus({ preventScroll: true });
    findInputRef.current?.select();
    if (!optionsRef.current.query) return;
    // Defer so we do not setState synchronously inside this effect body.
    queueMicrotask(() => search({ scroll: true, from: currentPlace() }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce]);

  useEffect(() => {
    setTextInsertTarget((payload) => {
      const active = document.activeElement;
      const input = [findInputRef.current, replaceInputRef.current].find(
        (field) => field != null && field === active
      );
      if (!input) return false;
      insertIntoTextControl(input, payload);
      return true;
    });
    return () => setTextInsertTarget(null);
  }, []);

  // Follow edits: the searched selection moves at once (cheap), matches are
  // mapped by the highlight plugin and re-scanned once typing settles.
  useEffect(() => {
    // "transaction", not "update": whole-document swaps (GitHub pull, version
    // restore) never emit "update".
    function onTransaction({ transaction }: { transaction: Transaction }) {
      if (!transaction.docChanged || ownEditRef.current) return;
      const { range: within } = optionsRef.current;
      if (within) {
        const from = transaction.mapping.map(within.from, 1);
        const to = transaction.mapping.map(within.to, -1);
        if (from !== within.from || to !== within.to) {
          change({ range: from < to ? { from, to } : null });
        }
      }
      if (!optionsRef.current.query) return;
      scheduleEditorWork(RESCAN_WORK_ID, EDITOR_WORK_MS.findRescan, () =>
        // An essay edit must not reopen a card the writer closed.
        search({ from: currentPlace(), openCard: false })
      );
    }
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    const dom = editor.view.dom;
    const onUserMove = () => {
      userMovedRef.current = true;
    };
    dom.addEventListener("mousedown", onUserMove);
    dom.addEventListener("keydown", onUserMove);
    return () => {
      dom.removeEventListener("mousedown", onUserMove);
      dom.removeEventListener("keydown", onUserMove);
    };
  }, [editor]);

  /**
   * Close like Google Docs / VS Code: leave the cursor on the match you were
   * looking at (selected), without scrolling. If you clicked into the essay
   * since, keep that spot instead.
   */
  const closeFind = useCallback(() => {
    setFootnoteFindSession(null);
    const drawn = findHighlightKey.getState(editor.state);
    const match = drawn?.matches[drawn.activeIndex];
    if (!userMovedRef.current && match && match.captionPos == null) {
      editor
        .chain()
        .setTextSelection(
          match.footnotePos != null
            ? match.footnotePos + 1
            : { from: match.from, to: match.to }
        )
        .focus(null, { scrollIntoView: false })
        .run();
    }
    onClose();
  }, [editor, onClose]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      // Another dialog on top closes first. Footnote cards are Find's own.
      const dialog =
        event.target instanceof Element
          ? event.target.closest('[role="dialog"], [role="alertdialog"], dialog')
          : null;
      if (dialog && !dialog.matches(".blogide-find-replace, .footnote-pin")) return;
      event.preventDefault();
      closeFind();
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [closeFind]);

  function go(delta: 1 | -1) {
    if (hasScheduledEditorWork(QUERY_WORK_ID)) {
      // Next during the typing pause: search now, land on the first hit.
      flushEditorWork(QUERY_WORK_ID);
      return;
    }
    catchUp();
    const { matches: list, index: at } = foundRef.current;
    if (list.length === 0) return;
    setNotice(null);
    show(list, (at + delta + list.length) % list.length, { scroll: true });
  }

  /** Run an edit without the re-scan that follows the writer's own edits. */
  function edit<T>(run: () => T): T {
    ownEditRef.current = true;
    try {
      return run();
    } finally {
      ownEditRef.current = false;
    }
  }

  function doReplace() {
    catchUp();
    const { matches: list, index: at } = foundRef.current;
    const match = list[at];
    if (!match) return;
    const now = optionsRef.current;
    const result = edit(() => replaceMatch(editor, match, now, now.targets, now.range));
    if (now.range) change({ range: result.range });
    // On to what comes after the new text, or replacing "art" with "part"
    // would find itself again.
    search({ scroll: true, from: result.next ?? undefined });
    if (result.changed === 0) {
      setNotice({ text: "Couldn’t change this one. Edit it by hand.", bad: true });
    }
  }

  function doReplaceAll() {
    catchUp();
    const now = optionsRef.current;
    const result = edit(() => replaceAllInEditor(editor, now, now.targets, now.range));
    if (now.range) change({ range: result.range });
    search();
    const done = `Replaced ${matchCount(result.changed)}`;
    setNotice(
      result.skipped > 0
        ? {
            text: `${done}. ${matchCount(result.skipped)} left: edit by hand.`,
            bad: true,
          }
        : { text: `${done}.` }
    );
  }

  const formatMatches = useMemo(
    () =>
      formattableMatches(
        formatTarget === "all" ? matches : matches.slice(index, index + 1)
      ),
    [matches, index, formatTarget]
  );
  const activeMarks = useMemo(
    () =>
      new Set(
        FORMAT_BUTTONS.filter(({ mark }) =>
          matchesHaveMark(editor, formatMatches, mark)
        ).map(({ mark }) => mark)
      ),
    [editor, formatMatches]
  );

  /** Toggle a mark on the targeted matches (removes it if all have it). */
  function doFormat(mark: FindFormatMark) {
    catchUp();
    const { matches: list, index: at } = foundRef.current;
    const chosen = formatTarget === "all" ? list : list.slice(at, at + 1);
    const result = edit(() => toggleMarkOnMatches(editor, chosen, mark));
    // Text is unchanged, so the same matches survive; re-scan to refresh
    // decorations and keep the current match.
    search({ from: list[at], openCard: false });
    if (result.skipped > 0) {
      setNotice({
        text: `${matchCount(result.skipped)} left: format by hand.`,
        bad: true,
      });
    }
  }

  function toggleTarget(id: keyof FindTargets) {
    const next = { ...optionsRef.current.targets, [id]: !targets[id] };
    if (!PLACES.some((place) => next[place.id])) {
      setNotice({ text: "Find needs somewhere to look.", bad: true });
      return;
    }
    changeSearch({ targets: next });
  }

  function toggleInSelection(on: boolean) {
    const { from, to, empty } = editor.state.selection;
    if (on && empty) {
      setNotice({ text: "Select some of the essay first.", bad: true });
      return;
    }
    changeSearch({ range: on ? { from, to } : null });
  }

  const current = matches[index];
  const targetChip = ({ id, label, title }: (typeof PLACES)[number]) => (
    <button
      key={id}
      type="button"
      className="blogide-find-chip"
      title={title}
      aria-pressed={targets[id]}
      onMouseDown={keepFocus}
      onClick={() => toggleTarget(id)}
    >
      {label}
    </button>
  );

  return (
    <div
      className="blogide-find-replace"
      role="dialog"
      aria-label="Find and replace"
    >
      <div className="blogide-find-replace-row">
        <input
          ref={findInputRef}
          type="search"
          value={query}
          onFocus={adoptEditorSelectionIfAny}
          onChange={(event) => onQueryInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            go(event.shiftKey ? -1 : 1);
          }}
          placeholder="Find"
          aria-label="Find"
          aria-invalid={error != null}
          autoFocus
        />
        <input
          ref={replaceInputRef}
          type="text"
          className="is-replace"
          value={replacement}
          onChange={(event) => change({ replacement: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            doReplace();
          }}
          placeholder="Replace"
          aria-label="Replace"
        />
        <span className="blogide-find-replace-count" aria-live="polite">
          {matches.length === 0
            ? "0"
            : `${(index + 1).toLocaleString()}/${matches.length.toLocaleString()}`}
        </span>
        <button
          type="button"
          title="Previous (Shift+Enter)"
          aria-label="Previous match"
          onMouseDown={keepFocus}
          onClick={() => go(-1)}
          disabled={matches.length === 0}
        >
          ↑
        </button>
        <button
          type="button"
          title="Next (Enter)"
          aria-label="Next match"
          onMouseDown={keepFocus}
          onClick={() => go(1)}
          disabled={matches.length === 0}
        >
          ↓
        </button>
        <button
          type="button"
          className="is-replace"
          title="Replace this match (Enter in the Replace field)"
          onMouseDown={keepFocus}
          onClick={doReplace}
          disabled={matches.length === 0}
        >
          Replace
        </button>
        <button
          type="button"
          className="is-replace"
          title="Replace every match (one Ctrl+Z in the essay undoes it)"
          onMouseDown={keepFocus}
          onClick={doReplaceAll}
          disabled={matches.length === 0}
        >
          All
        </button>
        <button
          type="button"
          className="blogide-find-replace-close"
          onClick={closeFind}
          aria-label="Close find"
          title="Close (Esc)"
        >
          ×
        </button>
      </div>
      <div className="blogide-find-replace-opts">
        <label>
          <input
            type="checkbox"
            checked={regex}
            onChange={(event) => changeSearch({ regex: event.target.checked })}
          />{" "}
          Regex
        </label>
        <label>
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(event) =>
              changeSearch({ caseSensitive: event.target.checked })
            }
          />{" "}
          Match case
        </label>
        <label title="Only look inside the selected part of the essay">
          <input
            type="checkbox"
            checked={range != null}
            onChange={(event) => toggleInSelection(event.target.checked)}
          />{" "}
          In selection
        </label>
        <span className="blogide-find-group" role="group" aria-label="Look in">
          <span>Look in:</span>
          {PLACES.map(targetChip)}
        </span>
        <span className="blogide-find-group" role="group" aria-label="Also look in">
          <span>Also:</span>
          {EXTRAS.map(targetChip)}
        </span>
        <span
          className="blogide-find-format"
          role="group"
          aria-label="Format matches"
        >
          <span>Format:</span>
          {FORMAT_BUTTONS.map(({ mark, name }) => {
            const active = activeMarks.has(mark);
            const target =
              formatTarget === "current" ? "the current match" : "all matches";
            return (
              <button
                key={mark}
                type="button"
                title={`${active ? "Remove" : "Apply"} ${name.toLowerCase()} on ${target}`}
                aria-label={`${name} ${target}`}
                aria-pressed={active}
                disabled={formatMatches.length === 0}
                onMouseDown={keepFocus}
                onClick={() => doFormat(mark)}
              >
                <ToolbarGlyph id={mark} />
              </button>
            );
          })}
          <select
            value={formatTarget}
            aria-label="Format which matches"
            onChange={(event) =>
              setFormatTarget(event.target.value as "all" | "current")
            }
          >
            <option value="all">All matches</option>
            <option value="current">Current match</option>
          </select>
        </span>
      </div>
      {(error || notice || current?.link) && (
        <div className="blogide-find-replace-opts is-messages">
          {error && <span className="blogide-find-replace-error">{error}</span>}
          {!error && notice && (
            <span
              role="status"
              className={
                notice.bad ? "blogide-find-replace-error" : "blogide-find-scope-hint"
              }
            >
              {notice.text}
            </span>
          )}
          {!error && !notice && current?.link && (
            <span className="blogide-find-link" title={current.link.href}>
              In link:{" "}
              {current.link.href.slice(0, current.link.from)}
              <mark>{current.text}</mark>
              {current.link.href.slice(current.link.to)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
