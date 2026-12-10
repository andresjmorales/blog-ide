"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  EditorContent,
  NodeViewWrapper,
  useEditor,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import {
  createCaptionExtensions,
  normalizeCaptionMarkdown,
} from "@/lib/editor/imageCaption";
import { promptForLink } from "@/lib/editor/linkShortcut";
import { resignOwnedAssetUrl } from "@/lib/assets/signedUrls";
import { resolveSiteRelativeUrl } from "@/lib/siteRelative";
import { useActiveSiteUrl } from "@/lib/useActiveSiteUrl";
import { ToolbarGlyph } from "@/components/ToolbarGlyph";
import { guardFigureTextFields } from "@/lib/editor/figureDrag";
import { TOOLBAR_ITEM_TITLES } from "@/lib/editor/toolbarLayout";
import { labelWithShortcut, useIsMac } from "@/lib/editor/formatShortcuts";

/**
 * Image URLs (without the token) re-signed in the last minute. A fresh URL
 * that still fails (deleted upload, Storage down) shows the broken card
 * instead of re-signing in a loop, even if the node view remounts.
 */
const recentlyResigned = new Map<string, number>();
const RESIGN_COOLDOWN_MS = 60_000;

function resignKey(src: string): string {
  return src.split("?")[0];
}

/**
 * A selected figure owns the DOM selection, which spans the caption, so the
 * browser treats a press in the caption as dragging that selection and never
 * starts a text selection. Drop it so a mouse drag selects caption text.
 */
function releaseOuterSelection(captionDom: HTMLElement) {
  const selection = window.getSelection();
  if (
    selection &&
    !selection.isCollapsed &&
    selection.containsNode(captionDom, true) &&
    !captionDom.contains(selection.anchorNode)
  ) {
    selection.removeAllRanges();
  }
}

/**
 * Substack-style image with a gray “Add caption” field under the image
 * (shown only while the figure is selected, unless a caption exists).
 * Caption is stored on the image node (markdown string: bold / italic / link
 * only) and serialized as an adjacent markdown line (no blank line). Broken
 * or empty src shows a card with the URL and Retry; select the figure to
 * edit alt text.
 */
export function ImageCaptionNodeView({
  editor,
  node,
  updateAttributes,
  selected,
}: NodeViewProps) {
  const src = String(node.attrs.src || "");
  const siteUrl = useActiveSiteUrl();
  /** Fresh signed URL shown in place of an expired one in a read-only editor. */
  const [resignedSrc, setResignedSrc] = useState<{ from: string; to: string } | null>(
    null
  );
  const displaySrc =
    resignedSrc?.from === src
      ? resignedSrc.to
      : resolveSiteRelativeUrl(src, siteUrl);
  const alt = String(node.attrs.alt || "");
  const title =
    typeof node.attrs.title === "string" && node.attrs.title
      ? node.attrs.title
      : undefined;
  const caption = String(node.attrs.caption || "");
  /** Src that last failed to load; cleared implicitly when `src` changes. */
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const broken = Boolean(src) && brokenSrc === src;

  const captionEditor = useEditor({
    extensions: createCaptionExtensions({ withLinkShortcut: true }),
    content: caption,
    contentType: "markdown",
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "blogide-figcaption-editor outline-none",
        "aria-label": "Image caption",
      },
      handleDOMEvents: {
        mousedown: (view, event) => {
          event.stopPropagation();
          releaseOuterSelection(view.dom);
          return false;
        },
      },
    },
  });

  // Clicks in the caption / alt field must place the caret (Firefox and
  // Safari ignore them inside the draggable node view; see figureDrag).
  const figureGuard = useRef<(() => void) | null>(null);
  const figureRef = useCallback((el: HTMLElement | null) => {
    figureGuard.current?.();
    figureGuard.current = el ? guardFigureTextFields(el) : null;
  }, []);

  const captionRef = useRef(caption);
  const attrSyncTimer = useRef(0);
  useEffect(() => {
    captionRef.current = caption;
  }, [caption]);

  useEffect(() => {
    if (!captionEditor) return;
    const next = normalizeCaptionMarkdown(caption);
    const current = normalizeCaptionMarkdown(captionEditor.getMarkdown());
    if (next === current) return;
    captionEditor.commands.setContent(caption, {
      contentType: "markdown",
      emitUpdate: false,
    });
  }, [caption, captionEditor]);

  useEffect(() => {
    if (!captionEditor) return;
    const commit = () => {
      const latest = normalizeCaptionMarkdown(captionEditor.getMarkdown());
      if (latest === normalizeCaptionMarkdown(captionRef.current)) return;
      if (!latest && captionRef.current && !captionEditor.isFocused) return;
      updateAttributes({ caption: latest });
    };
    const sync = () => {
      if (attrSyncTimer.current) window.clearTimeout(attrSyncTimer.current);
      // Flush clears immediately so the placeholder can return without waiting.
      const latest = normalizeCaptionMarkdown(captionEditor.getMarkdown());
      const delay =
        !latest && normalizeCaptionMarkdown(captionRef.current) ? 0 : 200;
      attrSyncTimer.current = window.setTimeout(() => {
        attrSyncTimer.current = 0;
        commit();
      }, delay);
    };
    captionEditor.on("update", sync);
    return () => {
      captionEditor.off("update", sync);
      if (attrSyncTimer.current) window.clearTimeout(attrSyncTimer.current);
    };
  }, [captionEditor, updateAttributes]);

  const focused = useEditorState({
    editor: captionEditor,
    selector: ({ editor }) => editor?.isFocused ?? false,
  });
  const editorEmpty = useEditorState({
    editor: captionEditor,
    selector: ({ editor }) => editor?.isEmpty ?? true,
  });
  const marks = useEditorState({
    editor: captionEditor,
    selector: ({ editor }) => ({
      bold: editor?.isActive("bold") ?? false,
      italic: editor?.isActive("italic") ?? false,
      link: editor?.isActive("link") ?? false,
    }),
  });

  const showPlaceholder =
    !normalizeCaptionMarkdown(caption) && editorEmpty !== false;
  // The empty "Add caption" field only appears with the alt editor (figure
  // selected) or while the caption itself has focus.
  const hideCaption = showPlaceholder && !selected && !focused;

  function retryLoad() {
    recentlyResigned.delete(resignKey(src));
    setBrokenSrc(null);
  }

  /**
   * Our own uploads use signed URLs that expire. Before showing the broken
   * card, try once to re-sign; in an editable essay the fresh URL is saved.
   */
  function handleLoadError() {
    const key = resignKey(src);
    const last = recentlyResigned.get(key);
    if (last !== undefined && Date.now() - last < RESIGN_COOLDOWN_MS) {
      setBrokenSrc(src);
      return;
    }
    recentlyResigned.set(key, Date.now());
    const failedSrc = src;
    void resignOwnedAssetUrl(failedSrc).then((fresh) => {
      if (!fresh || fresh === failedSrc) {
        setBrokenSrc(failedSrc);
      } else if (editor.isEditable) {
        updateAttributes({ src: fresh });
      } else {
        setResignedSrc({ from: failedSrc, to: fresh });
      }
    });
  }

  const altField = selected ? (
    <FigureAltField
      key={alt}
      alt={alt}
      // A title that only mirrors the alt (Substack paste) would freeze the
      // hover text; drop it so the hover follows the new alt.
      onCommit={(next) =>
        updateAttributes(
          title?.trim() === alt.trim() ? { alt: next, title: null } : { alt: next }
        )
      }
    />
  ) : null;

  if (!src.trim()) {
    return (
      <NodeViewWrapper
        ref={figureRef}
        as="figure"
        className={`blogide-figure blogide-figure-broken-card${
          selected ? " is-selected" : ""
        }`}
        data-drag-handle
      >
        <div className="blogide-figure-broken-frame" contentEditable={false}>
          <p className="blogide-figure-broken-label">Missing image URL</p>
        </div>
        {altField}
      </NodeViewWrapper>
    );
  }

  if (broken) {
    return (
      <NodeViewWrapper
        ref={figureRef}
        as="figure"
        className={`blogide-figure blogide-figure-broken-card${
          selected ? " is-selected" : ""
        }`}
        data-drag-handle
      >
        <div className="blogide-figure-broken-frame" contentEditable={false}>
          <p className="blogide-figure-broken-label">Couldn&apos;t load image</p>
          <p className="blogide-figure-broken-url" title={src}>
            {src}
          </p>
          <button
            type="button"
            className="blogide-figure-broken-retry"
            onClick={retryLoad}
          >
            Retry
          </button>
        </div>
        {altField}
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      ref={figureRef}
      as="figure"
      className={`blogide-figure${selected ? " is-selected" : ""}`}
      data-drag-handle
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={displaySrc}
        alt={alt}
        title={title || alt || undefined}
        draggable={false}
        onError={handleLoadError}
      />
      {altField}
      <div
        className={`blogide-figcaption${showPlaceholder ? " is-empty" : ""}${
          focused ? " is-focused" : ""
        }${hideCaption ? " is-hidden" : ""}`}
        aria-hidden={hideCaption || undefined}
        contentEditable={false}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {focused && captionEditor && marks && (
          <CaptionToolbar editor={captionEditor} state={marks} />
        )}
        <EditorContent editor={captionEditor} />
      </div>
    </NodeViewWrapper>
  );
}

function FigureAltField({
  alt,
  onCommit,
}: {
  alt: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(alt);
  return (
    <label className="blogide-figure-alt" contentEditable={false}>
      <span>Alt</span>
      <input
        type="text"
        value={draft}
        placeholder="Describe the image (also the hover text)"
        onMouseDown={(event) => event.stopPropagation()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== alt) onCommit(draft);
        }}
      />
    </label>
  );
}

function CaptionToolbar({
  editor,
  state,
}: {
  editor: Editor;
  state: { bold: boolean; italic: boolean; link: boolean };
}) {
  const mac = useIsMac();
  const tools: { id: "bold" | "italic" | "link"; run: () => void }[] = [
    { id: "bold", run: () => editor.chain().focus().toggleBold().run() },
    { id: "italic", run: () => editor.chain().focus().toggleItalic().run() },
    {
      id: "link",
      run: () => {
        void promptForLink(editor);
      },
    },
  ];
  return (
    <div className="blogide-figcaption-toolbar" role="toolbar" aria-label="Caption formatting">
      {tools.map((tool) => (
        <CaptionToolButton
          key={tool.id}
          title={labelWithShortcut(TOOLBAR_ITEM_TITLES[tool.id], tool.id, mac)}
          active={state[tool.id]}
          onClick={tool.run}
        >
          <ToolbarGlyph id={tool.id} />
        </CaptionToolButton>
      ))}
    </div>
  );
}

function CaptionToolButton({
  title,
  active = false,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={active ? "is-active" : ""}
    >
      {children}
    </button>
  );
}
