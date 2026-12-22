"use client";

import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  EditorContent,
  ReactNodeViewRenderer,
  useEditor,
} from "@tiptap/react";
import type { AnyExtension, Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { createExtensions } from "@/lib/editor/extensions";
import { placeCaretAtBodyStart } from "@/lib/editor/bodyStart";
import { parseBody, serializeBody } from "@/lib/markdown/pipeline";
import { withoutFootnoteDeletionTracking } from "@/lib/editor/footnoteDeletion";
import { FootnoteNodeView } from "@/components/FootnoteNodeView";
import { ImageCaptionNodeView } from "@/components/ImageCaptionNodeView";
import {
  BlockMathNodeView,
  InlineMathNodeView,
  MATH_NODE_VIEW_OPTIONS,
} from "@/components/MathNodeView";
import {
  isFindHotkeyTarget,
  isFindReplaceHotkey,
  isInsertFootnoteHotkey,
} from "@/lib/editor/findHotkey";
import { PanelCaret } from "@/components/icons";
import type { DocRange } from "@/lib/editor/findReplaceInEditor";
import { FormattingToolbar } from "@/components/FormattingToolbar";
import { FindReplacePanel } from "@/components/FindReplacePanel";
import { placeCursorFromMargin } from "@/lib/editor/marginClick";
import { CitationInsertDialog } from "@/components/CitationInsertDialog";
import { ShortcutCheatsheet } from "@/components/ShortcutCheatsheet";
import { getEssayEditor, setEssayEditor } from "@/lib/citations/essayEditor";
import { requestOpenLibraryCite } from "@/lib/citations/openLibraryCite";
import { DocumentOutline } from "@/components/DocumentOutline";
import { useEditorPrefs } from "@/components/EditorPrefsContext";
import { useAppDialog } from "@/components/AppDialog";
import { SidenoteRail } from "@/components/SidenoteRail";
import { EndnotesSection } from "@/components/EndnotesSection";
import { endnotesOpenByDefault } from "@/lib/settings";
import { DeletedFootnotesPanel } from "@/components/DeletedFootnotesPanel";
import { LinkEditCard } from "@/components/editor/LinkEditCard";
import { EssaySpellcheckProvider } from "@/components/EssaySpellcheckContext";
import { HarperLintCard } from "@/components/HarperLintCard";
import { FootnoteSelectionHighlight } from "@/lib/editor/footnoteSelection";
import { HarperHighlight } from "@/lib/editor/harper/HarperHighlight";
import { BibleRefHighlight } from "@/lib/editor/bible/BibleRefHighlight";
import { dialectFromLang } from "@/lib/editor/harper/dialect";
import { applyEditorDomLang } from "@/lib/editor/domAttrs";
import { primaryLang } from "@/lib/markdown/spellcheckFrontmatter";
import { EDITOR_WORK_MS } from "@/lib/editor/workSchedule";
import type { DeletedFootnote } from "@/lib/markdown/deletedFootnotes";
import { transformPastedFootnoteHtml } from "@/lib/import/footnotePaste";
import { convertPastedMathHtml } from "@/lib/editor/mathPaste";
import {
  collapseExtraBlankLines,
  normalizePastedHtml,
  sliceFromPastedPlainText,
} from "@/lib/editor/normalizePastedWhitespace";
import { sliceFromPoetryPlainText } from "@/lib/editor/poetry";
import { TableControls } from "@/components/TableControls";
import { subscribeEssayFind, takeEssayFind } from "@/lib/editor/essayFindRequest";
import { CommentHighlights } from "@/lib/comments/highlights";
import { setActiveThread, useCommentSessionValue } from "@/lib/comments/store";
import { useCommentHighlights } from "@/lib/comments/useCommentHighlights";
import { registerCommentSurface } from "@/lib/comments/surfaces";
import { requestCommentsPanel } from "@/lib/comments/panelBridge";
import {
  firstImageFile,
  insertEssayImageFromFile,
} from "@/lib/editor/insertEssayImage";

const BibleHoverCard = lazy(() =>
  import("@/components/BibleHoverCard").then((mod) => ({
    default: mod.BibleHoverCard,
  }))
);

type Props = {
  /** Markdown body (frontmatter already stripped by the caller). */
  markdown: string;
  onChange: (markdown: string) => void;
  onDeletedFootnotesChange?: (deleted: DeletedFootnote[]) => void;
  editorRef?: React.MutableRefObject<Editor | null>;
  /** Flush pending debounced onChange (e.g. before switching to source view). */
  flushMarkdownRef?: React.MutableRefObject<(() => void) | null>;
  /** Rendered right-aligned in the toolbar row (e.g. the source toggle). */
  toolbarExtra?: React.ReactNode;
  /** Substack-style title field above the body (not a Heading 1). */
  titleSlot?: React.ReactNode;
  /** Effective spellcheck on/off for this essay (global ⊕ override). */
  spellcheckEnabled?: boolean;
  /** Effective spellcheck language tags for this essay. */
  spellcheckLanguages?: string[];
  /**
   * Docked Shell (or similar) under the prose column only — Outline and
   * sidenote rail stay full-height beside it (Cursor-style bottom panel).
   */
  shellDock?: ReactNode;
  cleanupOpen?: boolean;
  onOpenCleanup?: () => void;
  /** When true, skip Open Graph / reader requests (vault essays). */
  inVault?: boolean;
  /** Essay whose comment threads may paint here (owner view). */
  commentNodeId?: string | null;
  /** This essay's id, so search can open it at a match. */
  nodeId?: string | null;
  /** Controlled outline rail (split mode snapshots / restores this). */
  outlineOpen?: boolean;
  onOutlineOpenChange?: (open: boolean) => void;
};

function withEditorNodeViews(extension: AnyExtension): AnyExtension {
  if (extension.name === "footnoteRef") {
    return extension.extend({
      addNodeView() {
        return ReactNodeViewRenderer(FootnoteNodeView, {
          stopEvent: ({ event }) => {
            const target = event.target;
            if (!(target instanceof Element)) return false;
            return Boolean(
              target.closest(
                ".footnote-ref, .footnote-sidenote, .footnote-sidenote-number, .footnote-sidenote-body"
              )
            );
          },
        });
      },
    });
  }
  if (extension.name === "image") {
    return extension.extend({
      addNodeView() {
        return ReactNodeViewRenderer(ImageCaptionNodeView);
      },
    });
  }
  if (extension.name === "inlineMath") {
    return extension.extend({
      addNodeView() {
        return ReactNodeViewRenderer(InlineMathNodeView, MATH_NODE_VIEW_OPTIONS);
      },
    });
  }
  if (extension.name === "blockMath") {
    return extension.extend({
      addNodeView() {
        return ReactNodeViewRenderer(BlockMathNodeView, MATH_NODE_VIEW_OPTIONS);
      },
    });
  }
  return extension;
}

export function DocumentEditor({
  markdown,
  titleSlot,
  onChange,
  onDeletedFootnotesChange,
  editorRef,
  flushMarkdownRef,
  toolbarExtra,
  spellcheckEnabled,
  spellcheckLanguages = [],
  shellDock,
  cleanupOpen = false,
  onOpenCleanup,
  outlineOpen: outlineOpenProp,
  onOutlineOpenChange,
  inVault = false,
  commentNodeId = null,
  nodeId = null,
}: Props) {
  const { prefs, updatePrefs } = useEditorPrefs();
  const dialog = useAppDialog();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [outlineOpenLocal, setOutlineOpenLocal] = useState(true);
  const outlineOpen = outlineOpenProp ?? outlineOpenLocal;
  const setOutlineOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const value =
      typeof next === "function" ? next(outlineOpen) : next;
    if (onOutlineOpenChange) onOutlineOpenChange(value);
    else setOutlineOpenLocal(value);
  };
  const [citeSheetOpen, setCiteSheetOpen] = useState(false);
  const [narrowViewport, setNarrowViewport] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  /** Centered page column (margin clicks land here or on the scroller). */
  const pageRef = useRef<HTMLDivElement | null>(null);
  /** Bumped on every Ctrl+F / Find click so an already-open panel refocuses. */
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  /** Set when search across essays opened this one at a match. */
  const [findRequest, setFindRequest] = useState<{ query: string; nonce: number } | null>(null);
  const [findStickyRange, setFindStickyRange] = useState<DocRange | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Anchored layout is hidden for now — always use the sidenote rail.
  const footnoteDisplay = prefs.footnoteDisplay;
  // "End of essay" lists notes after the text instead of in the margin.
  const railEnabled = prefs.sidenotes && footnoteDisplay !== "end";
  const endnotesShown = footnoteDisplay !== "rail";
  const endnotesExpanded =
    prefs.endnotesExpanded ?? endnotesOpenByDefault(footnoteDisplay);
  const spellcheckOn = spellcheckEnabled ?? prefs.spellcheckEnabled;
  const markdownTypingShortcuts = prefs.markdownTypingShortcuts;
  const typography = prefs.typography;
  const effectiveLanguages =
    spellcheckLanguages.length > 0
      ? spellcheckLanguages
      : prefs.spellcheckLanguages;
  const lang = primaryLang(effectiveLanguages);
  const harperDialect = dialectFromLang(lang);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setNarrowViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // Avoid re-serializing / setContent loops on every parent render.
  const lastEmittedRef = useRef(markdown);
  const onChangeRef = useRef(onChange);
  const emitTimerRef = useRef(0);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // TipTap reads `content` only when it (re)creates the editor, which happens
  // when these deps change. Parsing inline re-parsed the whole essay on every
  // render (each debounced emit, each footnote commit); later markdown
  // changes reach the editor through the setContent effect below.
  const initialContent = useMemo(
    () => parseBody(markdown),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markdownTypingShortcuts, typography]
  );

  /** Set once the editor mounts; paste/drop hand image files to it. */
  const insertImageFileRef = useRef<((file: File) => void) | null>(null);

  const editor = useEditor(
    {
      // Placeholder is UI-only; it stays out of the shared markdown schema.
      extensions: [
        ...createExtensions({ markdownTypingShortcuts, typography }).map(
          withEditorNodeViews
        ),
        Placeholder.configure({
          placeholder: "Start writing…",
          // Default (true) only decorates the node holding the caret, so an
          // unfocused empty doc showed no placeholder at all.
          showOnlyCurrent: false,
        }),
        // Editor-only: not part of the shared markdown schema / round-trip set.
        HarperHighlight,
        BibleRefHighlight,
        FootnoteSelectionHighlight,
        // Decoration-only; comments never write into the markdown.
        CommentHighlights.configure({
          onActivate: (threadId) => {
            setActiveThread(threadId);
            requestCommentsPanel("show");
          },
        }),
      ],
      content: initialContent,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          class: "editor-prose outline-none min-h-[60vh]",
          "aria-label": "Document editor",
          // Browser spellcheck is intentionally off; Harper owns underlines.
          spellcheck: "false",
          lang,
        },
        handlePaste(_view, event) {
          const file = firstImageFile(event.clipboardData?.files);
          const insert = insertImageFileRef.current;
          if (!file || !insert) return false;
          insert(file);
          return true;
        },
        handleDrop(_view, event) {
          const file = firstImageFile(event.dataTransfer?.files);
          const insert = insertImageFileRef.current;
          if (!file || !insert) return false;
          event.preventDefault();
          insert(file);
          return true;
        },
        transformPastedHTML(html) {
          return normalizePastedHtml(
            convertPastedMathHtml(transformPastedFootnoteHtml(html))
          );
        },
        transformPastedText(text) {
          return collapseExtraBlankLines(text);
        },
        clipboardTextParser(text, _context, _plain, view) {
          if (view.state.selection.$from.parent.type.name === "poetry") {
            return sliceFromPoetryPlainText(view.state.schema, text);
          }
          return sliceFromPastedPlainText(view.state.schema, text);
        },
      },
      // A leading image would otherwise be node-selected on open.
      onCreate: ({ editor: current }) => placeCaretAtBodyStart(current),
      onUpdate: ({ editor: current }) => {
        // TipTap already painted; defer markdown serialize + React/persist.
        if (emitTimerRef.current) window.clearTimeout(emitTimerRef.current);
        emitTimerRef.current = window.setTimeout(() => {
          emitTimerRef.current = 0;
          const next = serializeBody(current.getJSON());
          lastEmittedRef.current = next;
          onChangeRef.current(next);
        }, EDITOR_WORK_MS.markdownSerialize);
      },
    },
    [markdownTypingShortcuts, typography]
  );

  const commentSessionNodeId = useCommentSessionValue((s) => s.nodeId);
  useCommentHighlights(
    editor,
    commentNodeId != null && commentSessionNodeId === commentNodeId
  );

  useEffect(() => {
    if (!editor) return;
    return registerCommentSurface(editor, null);
  }, [editor]);

  useEffect(() => {
    if (!editor || !nodeId) return;
    const take = () => {
      const query = takeEssayFind(nodeId);
      if (query == null) return;
      setFindStickyRange(null);
      setFindRequest((prev) => ({ query, nonce: (prev?.nonce ?? 0) + 1 }));
      setFindOpen(true);
    };
    take();
    return subscribeEssayFind(take);
  }, [editor, nodeId]);

  function openFind() {
    setFindRequest(null);
    if (editor) {
      const { from, to, empty } = editor.state.selection;
      // Always refresh sticky from the live selection (same as a fresh Ctrl+F),
      // even when the find bar is already open.
      setFindStickyRange(empty ? null : { from, to });
    }
    setFindOpen(true);
    setFindFocusNonce((n) => n + 1);
  }

  const openFindRef = useRef(openFind);
  useEffect(() => {
    openFindRef.current = openFind;
  });

  // Flush the deferred serialize on unmount so a fast doc switch or tab
  // close can't drop the last ~160ms of typing.
  const editorForUnmountRef = useRef<Editor | null>(null);
  useEffect(() => {
    editorForUnmountRef.current = editor;
  }, [editor]);
  useEffect(() => {
    return () => {
      if (!emitTimerRef.current) return;
      window.clearTimeout(emitTimerRef.current);
      emitTimerRef.current = 0;
      const current = editorForUnmountRef.current;
      if (!current || current.isDestroyed) return;
      const next = serializeBody(current.getJSON());
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    };
  }, []);

  useEffect(() => {
    if (!flushMarkdownRef) return;
    flushMarkdownRef.current = () => {
      if (!editor) return;
      if (emitTimerRef.current) {
        window.clearTimeout(emitTimerRef.current);
        emitTimerRef.current = 0;
      }
      const next = serializeBody(editor.getJSON());
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    };
    return () => {
      flushMarkdownRef.current = null;
    };
  }, [editor, flushMarkdownRef]);

  useEffect(() => {
    if (!editor) return;
    applyEditorDomLang(editor.view.dom as HTMLElement, lang);
    editor.commands.setHarperDialect(harperDialect);
    editor.commands.setHarperEnabled(spellcheckOn && harperDialect != null);
    editor.commands.setHarperDisabledKinds(prefs.harperDisabledKinds);
    editor.commands.setHarperDictionary(prefs.harperDictionary);
    editor.commands.setBibleRefsEnabled(prefs.fetchBibleEnabled);
  }, [
    editor,
    spellcheckOn,
    lang,
    harperDialect,
    prefs.fetchBibleEnabled,
    prefs.harperDisabledKinds,
    prefs.harperDictionary,
  ]);

  // Paste / drop images into the essay (footnotes stay image-free via schema).
  useEffect(() => {
    if (!editor) return;
    const currentEditor = editor;
    const dom = currentEditor.view.dom;

    async function insertFile(file: File) {
      await insertEssayImageFromFile(currentEditor, file, {
        alertQuota: async () => {
          await dialog.confirm({
            title: "Storage quota exceeded",
            message:
              "This image would exceed your combined markdown + Storage quota. Free space in Settings (Clean unused images) or remove large files from the Library.",
            confirmLabel: "OK",
            cancelLabel: "Close",
          });
        },
        alertError: async (message) => {
          await dialog.confirm({
            title: "Image failed",
            message,
            confirmLabel: "OK",
            cancelLabel: "Close",
          });
        },
      });
    }

    // Paste/drop themselves go through editorProps.handlePaste/handleDrop:
    // a DOM listener here runs after ProseMirror's own handler, which had
    // already inserted the clipboard's <img> — so every paste made two.
    insertImageFileRef.current = (file) => void insertFile(file);

    function onDragOver(event: DragEvent) {
      if (!firstImageFile(event.dataTransfer?.files)) return;
      event.preventDefault();
    }

    dom.addEventListener("dragover", onDragOver);
    return () => {
      insertImageFileRef.current = null;
      dom.removeEventListener("dragover", onDragOver);
    };
  }, [editor, dialog]);

  useEffect(() => {
    if (!editor) return;
    const shell =
      editor.view.dom.closest(".flex.flex-col.h-full") ?? editor.view.dom;
    function onKeyDown(event: KeyboardEvent) {
      if (!isFindReplaceHotkey(event)) return;
      // Essay, find bar, and portaled footnote cards. Not AI / explorer inputs.
      if (!isFindHotkeyTarget(event.target, shell)) return;
      event.preventDefault();
      openFindRef.current();
    }
    // Capture on document so Ctrl+F still works after Escape unmounts the
    // find input and leaves focus outside the editor shell.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const current = editor;
    const shell =
      current.view.dom.closest(".flex.flex-col.h-full") ?? current.view.dom;
    function onKeyDown(event: KeyboardEvent) {
      if (!isInsertFootnoteHotkey(event)) return;
      const target = event.target;
      if (target instanceof Node) {
        const inShell = shell.contains(target);
        const inFootnote =
          target instanceof Element &&
          Boolean(target.closest(".footnote-pin, .footnote-card"));
        const looseFocus =
          target === document.body ||
          target === document.documentElement ||
          !(target instanceof HTMLElement) ||
          (!target.closest(
            "input, textarea, select, [contenteditable='true']"
          ) &&
            !target.isContentEditable);
        if (!inShell && !inFootnote && !looseFocus) return;
      }
      event.preventDefault();
      event.stopPropagation();
      current.commands.insertFootnote();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [editor]);

  // Global ? cheatsheet when not typing in an input / the prose.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.closest(".ProseMirror"))
      ) {
        return;
      }
      event.preventDefault();
      setShortcutsOpen(true);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (editorRef) editorRef.current = editor;
    setEssayEditor(editor ?? null);
    return () => {
      if (editorRef) editorRef.current = null;
      if (getEssayEditor() === editor) setEssayEditor(null);
    };
  }, [editor, editorRef]);

  useEffect(() => {
    if (!editor || !onDeletedFootnotesChange) return;
    let previousList: unknown = undefined;
    let previous = "";
    const sync = (event?: { transaction?: { docChanged?: boolean } }) => {
      if (event?.transaction && !event.transaction.docChanged) return;
      const list = Array.isArray(editor.state.doc.attrs.deletedFootnotes)
        ? (editor.state.doc.attrs.deletedFootnotes as DeletedFootnote[])
        : [];
      if (list === previousList) return;
      previousList = list;
      const key = JSON.stringify(list);
      if (key === previous) return;
      previous = key;
      onDeletedFootnotesChange(list);
    };
    sync();
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor, onDeletedFootnotesChange]);

  // Replace content when the caller switches documents / returns from source
  // view. Compare to last emit — never re-serialize on every keystroke.
  useEffect(() => {
    if (!editor) return;
    if (markdown === lastEmittedRef.current) return;
    lastEmittedRef.current = markdown;
    withoutFootnoteDeletionTracking(() => {
      editor.commands.setContent(parseBody(markdown), {
        emitUpdate: false,
      });
    });
    placeCaretAtBodyStart(editor);
  }, [editor, markdown]);

  return (
    <EssaySpellcheckProvider
      value={{
        enabled: spellcheckOn,
        languages: effectiveLanguages,
        lang,
      }}
    >
      <div className="flex flex-col h-full">
        {editor && (
          <FormattingToolbar
            editor={editor}
            extra={toolbarExtra}
            onOpenFind={openFind}
            onOpenCitation={() => {
              if (narrowViewport) setCiteSheetOpen(true);
              else requestOpenLibraryCite();
            }}
            cleanupOpen={cleanupOpen}
            onOpenCleanup={onOpenCleanup}
            inVault={inVault}
            compact={narrowViewport}
          />
        )}
        {editor && findOpen && (
          <FindReplacePanel
            key={
              findStickyRange
                ? `${findStickyRange.from}-${findStickyRange.to}`
                : `doc-${findRequest?.nonce ?? 0}`
            }
            editor={editor}
            initialStickyRange={findStickyRange}
            initialQuery={findRequest?.query}
            focusNonce={findFocusNonce}
            onClose={() => {
              setFindOpen(false);
              // Return focus so the next Ctrl+F lands in a known place.
              // Don't scroll: the panel already placed the cursor on the
              // current match (or you clicked somewhere yourself).
              queueMicrotask(() => {
                if (!editor.isDestroyed) {
                  editor.commands.focus(null, { scrollIntoView: false });
                }
              });
            }}
          />
        )}
        <div className="flex min-h-0 flex-1">
          {editor && (
            <div className="editor-left-rails">
              <DocumentOutline
                editor={editor}
                nodeId={nodeId}
                open={outlineOpen}
                onToggle={() => setOutlineOpen((open) => !open)}
              />
            </div>
          )}
          {editor && narrowViewport && (
            <CitationInsertDialog
              editor={editor}
              open={citeSheetOpen}
              onClose={() => setCiteSheetOpen(false)}
            />
          )}
          {/* Prose + optional bottom dock — between Outline and Notes rail. */}
          <div
            className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${
              prefs.sidenotes && footnoteDisplay !== "end" ? "show-sidenotes" : ""
            } ${railEnabled ? "sidenotes-rail" : ""}`}
          >
            <div
              ref={(node) => {
                scrollRef.current = node;
                setScrollEl((current) => (current === node ? current : node));
              }}
              className="min-h-0 min-w-0 flex-1 overflow-y-auto"
              data-blogide-editor-scroll=""
              onMouseDown={(event) => {
                // Only bare page area (margins, below the essay), never the
                // title, controls, or the prose itself.
                if (
                  event.button !== 0 ||
                  !editor ||
                  (event.target !== event.currentTarget &&
                    event.target !== pageRef.current)
                ) {
                  return;
                }
                if (placeCursorFromMargin(editor, event)) event.preventDefault();
              }}
            >
              <div
                ref={pageRef}
                className={`mx-auto px-6 py-10 ${
                  railEnabled || footnoteDisplay === "end"
                    ? "max-w-2xl"
                    : prefs.sidenotes
                      ? "max-w-5xl"
                      : "max-w-2xl"
                }`}
              >
                {titleSlot}
                <EditorContent editor={editor} />
                {editor && <TableControls editor={editor} />}
                {editor && endnotesShown && (
                  <EndnotesSection
                    editor={editor}
                    expanded={endnotesExpanded}
                    onExpandedChange={(next) =>
                      updatePrefs({ endnotesExpanded: next })
                    }
                  />
                )}
                {/* Anchored / sidenotes-off: keep restore UI per-essay. */}
                {!railEnabled && (
                  <DeletedFootnotesPanel variant="inline" defaultOpen={false} />
                )}
              </div>
            </div>
            {shellDock}
            <LinkEditCard editor={editor} showPreviews={!inVault} />
            <HarperLintCard editor={editor} />
            {prefs.fetchBibleEnabled ? (
              <Suspense fallback={null}>
                <BibleHoverCard editor={editor} />
              </Suspense>
            ) : null}
            <ShortcutCheatsheet
              open={shortcutsOpen}
              onClose={() => setShortcutsOpen(false)}
            />
          </div>
          {railEnabled && editor && (
            <SidenoteRail
              editor={editor}
              scrollRoot={scrollEl}
              onCollapse={() => updatePrefs({ sidenotes: false })}
            />
          )}
          {!railEnabled && editor && footnoteDisplay !== "end" && (
            <aside className="footnote-rail-collapsed" aria-label="Footnotes">
              <button
                type="button"
                className="footnote-rail-collapsed-toggle"
                aria-expanded={prefs.sidenotes}
                title={
                  prefs.sidenotes
                    ? "Hide margin footnotes"
                    : "Show footnotes beside the essay"
                }
                onClick={() => updatePrefs({ sidenotes: !prefs.sidenotes })}
              >
                <PanelCaret
                  direction={prefs.sidenotes ? "right" : "left"}
                />
              </button>
            </aside>
          )}
        </div>
      </div>
    </EssaySpellcheckProvider>
  );
}
