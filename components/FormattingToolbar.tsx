"use client";

import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { promptForLink } from "@/lib/editor/linkShortcut";
import {
  overflowSlot,
  TOOLBAR_ITEM_TITLES,
  type ToolbarItemId,
  type ToolbarLayout,
} from "@/lib/editor/toolbarLayout";
import { ToolbarGlyph } from "@/components/ToolbarGlyph";
import {
  formatShortcut,
  labelWithShortcut,
  useIsMac,
} from "@/lib/editor/formatShortcuts";
import { SpecialCharsMenu } from "@/components/SpecialCharsMenu";
import { CopyeditToolbarButton } from "@/components/CopyeditDialog";
import { FormattingOverflowMenu } from "@/components/FormattingOverflowMenu";
import { HeadingStyleMenu } from "@/components/HeadingStyleMenu";
import { ImageInsertMenu } from "@/components/ImageInsertMenu";
import { ConvertCaseMenu } from "@/components/ConvertCaseMenu";
import { TexInsertMenu } from "@/components/TexInsertMenu";
import { useEditorPrefs } from "@/components/EditorPrefsContext";

type Props = {
  editor: Editor;
  extra?: ReactNode;
  onOpenFind: () => void;
  onOpenCitation: () => void;
  cleanupOpen: boolean;
  onOpenCleanup?: () => void;
  inVault?: boolean;
  /**
   * Phones: show two rows of tools with an expand toggle, and keep `extra`
   * (the ⋮ essay menu) in a right-hand column so it never scrolls away.
   */
  compact?: boolean;
};

/** Rows whose tops sit within this many px count as the same row. */
const ROW_TOLERANCE = 4;
const COLLAPSED_ROWS = 2;

export function FormattingToolbar({
  editor,
  extra,
  onOpenFind,
  onOpenCitation,
  cleanupOpen,
  onOpenCleanup,
  inVault = false,
  compact = false,
}: Props) {
  const { prefs } = useEditorPrefs();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  /** Height that shows exactly two rows, or null when everything fits. */
  const [clipHeight, setClipHeight] = useState<number | null>(null);
  const itemsId = useId();
  const layout = prefs.toolbarLayout;
  const overflow = overflowSlot(layout);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      code: current.isActive("code"),
      strike: current.isActive("strike"),
      link: current.isActive("link"),
      blockquote: current.isActive("blockquote"),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      superscript: current.isActive("superscript"),
      subscript: current.isActive("subscript"),
      codeBlock: current.isActive("codeBlock"),
      poetry: current.isActive("poetry"),
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  });

  const handlers = {
    onOpenFind,
    onOpenCitation,
    cleanupOpen,
    onOpenCleanup,
    inVault,
  };

  const hiddenSlotIds = overflow
    ? overflow.items.filter((id) => needsHiddenSlot(id, handlers))
    : [];

  const groups = groupToolbarSlots(layout);

  // Menu tools parked in Aa+ (Ω, image…) still need their own button to
  // open their popup. Stack invisible copies exactly over the Aa+ button so
  // the popup opens there, not at the far edge of the toolbar.
  const hiddenSlots =
    hiddenSlotIds.length > 0 ? (
      <span className="blogide-overflow-slots" aria-hidden inert>
        {hiddenSlotIds.map((id) => (
          <span key={`hidden-${id}`} data-toolbar-slot={id}>
            <ToolbarItem
              id={id}
              editor={editor}
              state={state}
              handlers={handlers}
            />
          </span>
        ))}
      </span>
    ) : null;

  const measure = useCallback(() => {
    const el = itemsRef.current;
    if (!el) return;
    const origin = el.getBoundingClientRect().top;
    const boxes = Array.from(
      el.querySelectorAll<HTMLElement>(".blogide-editor-toolbar-group > *")
    )
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.height > 0)
      .map((rect) => ({
        top: rect.top - origin,
        bottom: rect.bottom - origin,
      }));
    const rowTops: number[] = [];
    for (const { top } of [...boxes].sort((a, b) => a.top - b.top)) {
      const last = rowTops[rowTops.length - 1];
      if (last === undefined || top - last > ROW_TOLERANCE) rowTops.push(top);
    }
    let next: number | null = null;
    if (rowTops.length > COLLAPSED_ROWS) {
      const cutoff = rowTops[COLLAPSED_ROWS] - ROW_TOLERANCE;
      next = Math.ceil(
        Math.max(...boxes.filter((b) => b.top < cutoff).map((b) => b.bottom))
      );
    }
    setClipHeight((prev) => (prev === next ? prev : next));
  }, []);

  // Clipping never moves items, so measuring under the clip is stable.
  useLayoutEffect(() => {
    if (!compact) return;
    const el = itemsRef.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [compact, layout, measure]);

  const collapsible = compact && clipHeight != null;
  const toolGroups = groups.map((group, groupIndex) => (
        <div key={group.key} className="contents">
          {groupIndex > 0 ? (
            <span className="blogide-editor-toolbar-sep" aria-hidden />
          ) : null}
          <div className="blogide-editor-toolbar-group">
            {group.slots.map((slot) => {
              if (slot.type === "overflow") {
                if (slot.items.length === 0) return null;
                return (
                  <span key="overflow" className="relative inline-flex">
                    <FormattingOverflowMenu
                      editor={editor}
                      items={slot.items}
                      slotHostRef={hostRef}
                    />
                    {hiddenSlots}
                  </span>
                );
              }
              return (
                <ToolbarItem
                  key={slot.id}
                  id={slot.id}
                  editor={editor}
                  state={state}
                  handlers={handlers}
                />
              );
            })}
          </div>
        </div>
      ));

  return (
    <div
      ref={hostRef}
      className={`blogide-editor-toolbar shrink-0${compact ? " is-compact" : ""}`}
      role="toolbar"
      aria-label="Formatting"
    >
      {compact ? (
        <>
          <div
            ref={itemsRef}
            id={itemsId}
            className="blogide-toolbar-items"
            style={
              collapsible && !expanded ? { maxHeight: clipHeight } : undefined
            }
          >
            {toolGroups}
          </div>
          <div className="blogide-toolbar-side">
            {extra ? <div className="blogide-toolbar-extra">{extra}</div> : null}
            {collapsible && (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={itemsId}
                aria-label={expanded ? "Fewer tools" : "More tools"}
                title={expanded ? "Fewer tools" : "More tools"}
                // Keep the editor selection while toggling.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex h-8 min-w-8 items-center justify-center rounded text-muted hover:bg-panel hover:text-foreground"
              >
                <ChevronIcon up={expanded} />
              </button>
            )}
          </div>
        </>
      ) : (
        toolGroups
      )}
      {!compact && extra ? (
        <div className="blogide-toolbar-extra">{extra}</div>
      ) : null}
    </div>
  );
}

function ChevronIcon({ up }: { up: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d={up ? "M4 10l4-4 4 4" : "M4 6l4 4 4-4"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type ToolState = {
  bold: boolean;
  italic: boolean;
  code: boolean;
  strike: boolean;
  link: boolean;
  blockquote: boolean;
  bulletList: boolean;
  orderedList: boolean;
  superscript: boolean;
  subscript: boolean;
  codeBlock: boolean;
  poetry: boolean;
  canUndo: boolean;
  canRedo: boolean;
};

type ToolHandlers = {
  onOpenFind: () => void;
  onOpenCitation: () => void;
  cleanupOpen: boolean;
  onOpenCleanup?: () => void;
  inVault?: boolean;
};

function needsHiddenSlot(id: ToolbarItemId, handlers: ToolHandlers): boolean {
  if (id === "cleanup") return Boolean(handlers.onOpenCleanup);
  return id === "chars" || id === "image" || id === "cite" || id === "find";
}

function groupToolbarSlots(layout: ToolbarLayout): Array<{
  key: string;
  slots: Exclude<ToolbarLayout[number], { type: "divider" }>[];
}> {
  const groups: Array<{
    key: string;
    slots: Exclude<ToolbarLayout[number], { type: "divider" }>[];
  }> = [];
  let current: Exclude<ToolbarLayout[number], { type: "divider" }>[] = [];
  let key = "g0";
  for (const slot of layout) {
    if (slot.type === "divider") {
      if (current.length) {
        groups.push({ key, slots: current });
        current = [];
      }
      key = slot.id;
      continue;
    }
    current.push(slot);
  }
  if (current.length) groups.push({ key, slots: current });
  return groups;
}

/** Toggle-style tools: one command, an "on" state, a shared label/glyph. */
function toggleSpec(
  id: ToolbarItemId,
  editor: Editor,
  state: ToolState
): { active: boolean; run: () => void } | null {
  const chain = () => editor.chain().focus();
  switch (id) {
    case "bullet":
      return { active: state.bulletList, run: () => chain().toggleBulletList().run() };
    case "ordered":
      return { active: state.orderedList, run: () => chain().toggleOrderedList().run() };
    case "bold":
      return { active: state.bold, run: () => chain().toggleBold().run() };
    case "italic":
      return { active: state.italic, run: () => chain().toggleItalic().run() };
    case "strike":
      return { active: state.strike, run: () => chain().toggleStrike().run() };
    case "code":
      return { active: state.code, run: () => chain().toggleCode().run() };
    case "blockquote":
      return { active: state.blockquote, run: () => chain().toggleBlockquote().run() };
    case "superscript":
      return { active: state.superscript, run: () => chain().toggleSuperscript().run() };
    case "subscript":
      return { active: state.subscript, run: () => chain().toggleSubscript().run() };
    case "codeBlock":
      return { active: state.codeBlock, run: () => chain().toggleCodeBlock().run() };
    case "poetry":
      return { active: state.poetry, run: () => chain().togglePoetry().run() };
    default:
      return null;
  }
}

function ToolbarItem({
  id,
  editor,
  state,
  handlers,
}: {
  id: ToolbarItemId;
  editor: Editor;
  state: ToolState;
  handlers: ToolHandlers;
}) {
  const mac = useIsMac();
  const title = labelWithShortcut(TOOLBAR_ITEM_TITLES[id], id, mac);
  const toggle = toggleSpec(id, editor, state);
  if (toggle) {
    return (
      <ToolButton
        title={
          id === "poetry"
            ? `${title}. Keeps indents and uses a close line break. Enter for a new line, ${formatShortcut("Mod-Enter", mac)} to leave the block.`
            : title
        }
        active={toggle.active}
        pressable
        onClick={toggle.run}
      >
        <ToolbarGlyph id={id} />
      </ToolButton>
    );
  }
  switch (id) {
    case "undo":
      return (
        <ToolButton
          title={title}
          disabled={!state.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "redo":
      return (
        <ToolButton
          title={title}
          disabled={!state.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "heading":
      return (
        <span data-toolbar-slot="heading">
          <HeadingStyleMenu editor={editor} />
        </span>
      );
    case "link":
      return (
        <ToolButton
          title={title}
          active={state.link}
          pressable
          onClick={() => {
            void promptForLink(editor);
          }}
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "case":
      return (
        <span data-toolbar-slot="case">
          <ConvertCaseMenu editor={editor} />
        </span>
      );
    case "chars":
      return (
        <span data-toolbar-slot="chars">
          <SpecialCharsMenu editor={editor} />
        </span>
      );
    case "image":
      return (
        <span data-toolbar-slot="image">
          <ImageInsertMenu editor={editor} inVault={handlers.inVault} />
        </span>
      );
    case "hr":
      return (
        <ToolButton
          title={title}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "table":
      return (
        <ToolButton
          title={title}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "tex":
      return (
        <span data-toolbar-slot="tex">
          <TexInsertMenu editor={editor} />
        </span>
      );
    case "footnote":
      return (
        <ToolButton
          title={title}
          onClick={() => editor.chain().focus().insertFootnote().run()}
        >
          <ToolbarGlyph id={id} />
        </ToolButton>
      );
    case "cite":
      return (
        <span data-toolbar-slot="cite">
          <ToolButton title={title} onClick={handlers.onOpenCitation}>
            <ToolbarGlyph id={id} />
          </ToolButton>
        </span>
      );
    case "find":
      return (
        <span data-toolbar-slot="find">
          <ToolButton title={title} onClick={handlers.onOpenFind}>
            <ToolbarGlyph id={id} />
          </ToolButton>
        </span>
      );
    case "cleanup":
      if (!handlers.onOpenCleanup) return null;
      return (
        <span data-toolbar-slot="cleanup">
          <CopyeditToolbarButton
            open={handlers.cleanupOpen}
            onOpen={handlers.onOpenCleanup}
          />
        </span>
      );
    default:
      return null;
  }
}

function ToolButton({
  title,
  active = false,
  pressable = false,
  disabled = false,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  /** Toggle (on/off) tool: exposes aria-pressed. */
  pressable?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressable ? active : undefined}
      disabled={disabled}
      // Keep the editor's focus and selection (and the phone keyboard up).
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-8 min-w-8 items-center justify-center rounded px-2 text-[0.8125rem] leading-none disabled:opacity-40 ${
        active
          ? "bg-accent/15 text-accent"
          : "text-muted hover:bg-panel hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}
