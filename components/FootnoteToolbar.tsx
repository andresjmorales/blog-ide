"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { promptForLink } from "@/lib/editor/linkShortcut";
import { applyCleanWhitespace } from "@/lib/editor/applyCleanWhitespace";
import { fitToolbarItems } from "@/lib/editor/footnoteToolbar";
import {
  TOOLBAR_ITEM_LABELS,
  TOOLBAR_ITEM_TITLES,
  type ToolbarItemId,
} from "@/lib/editor/toolbarLayout";
import { labelWithShortcut, useIsMac } from "@/lib/editor/formatShortcuts";
import { EditorOverflowMenu, type OverflowItem } from "@/components/EditorOverflowMenu";
import { SpecialCharsMenu } from "@/components/SpecialCharsMenu";
import { TexInsertMenu } from "@/components/TexInsertMenu";
import {
  FormattingOverflowMenu,
  formattingOverflowItems,
  useFormattingState,
} from "@/components/FormattingOverflowMenu";
import { ToolbarGlyph } from "@/components/ToolbarGlyph";
import { MoreFormattingIcon } from "@/components/icons";
import { useEditorState } from "@tiptap/react";

type ToolKind = "item" | "sep" | "slot";

type ToolDef = {
  id: string;
  kind: ToolKind;
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  render?: () => ReactNode;
};

/**
 * Footnotes hold text asides only (see `footnoteSchema`): no headings,
 * images, tables, poetry, or nested footnotes, so those tools never appear
 * here. Everything else uses the essay toolbar's names, glyphs and keys.
 */
const FOOTNOTE_MORE_FORMATTING: ToolbarItemId[] = [
  "code",
  "superscript",
  "subscript",
  "codeBlock",
  "case",
];

export function FootnoteToolbar({ editor }: { editor: Editor }) {
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const widthsRef = useRef<number[] | null>(null);
  const [visibleCount, setVisibleCount] = useState<number | null>(null);
  const mac = useIsMac();
  const format = useFormattingState(editor);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      hasSelection: !current.state.selection.empty,
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  });

  const cleanWhitespaceItem: OverflowItem = {
    id: "ws",
    label: "Clean whitespace",
    disabled: !state.hasSelection,
    onSelect: () => applyCleanWhitespace(editor),
  };

  function item(
    id: ToolbarItemId,
    onClick: () => void,
    extra: { active?: boolean; disabled?: boolean } = {}
  ): ToolDef {
    return {
      id,
      kind: "item",
      title: labelWithShortcut(TOOLBAR_ITEM_TITLES[id], id, mac),
      onClick,
      render: () => <ToolbarGlyph id={id} />,
      ...extra,
    };
  }

  const tools: ToolDef[] = [
    item("undo", () => editor.chain().focus().undo().run(), {
      disabled: !state.canUndo,
    }),
    item("redo", () => editor.chain().focus().redo().run(), {
      disabled: !state.canRedo,
    }),
    { id: "sep-lists", kind: "sep", title: "" },
    item("bullet", () => editor.chain().focus().toggleBulletList().run(), {
      active: format.bullet,
    }),
    item("ordered", () => editor.chain().focus().toggleOrderedList().run(), {
      active: format.ordered,
    }),
    { id: "sep-marks", kind: "sep", title: "" },
    item("bold", () => editor.chain().focus().toggleBold().run(), {
      active: format.bold,
    }),
    item("italic", () => editor.chain().focus().toggleItalic().run(), {
      active: format.italic,
    }),
    item("strike", () => editor.chain().focus().toggleStrike().run(), {
      active: format.strike,
    }),
    item("blockquote", () => editor.chain().focus().toggleBlockquote().run(), {
      active: format.blockquote,
    }),
    item(
      "link",
      () => {
        void promptForLink(editor);
      },
      { active: format.link }
    ),
    {
      id: "format",
      kind: "slot",
      title: "More formatting",
      render: () => (
        <FormattingOverflowMenu
          editor={editor}
          items={FOOTNOTE_MORE_FORMATTING}
          extraItems={[cleanWhitespaceItem]}
        />
      ),
    },
    { id: "sep-extra", kind: "sep", title: "" },
    {
      id: "chars",
      kind: "slot",
      title: TOOLBAR_ITEM_LABELS.chars,
      render: () => <SpecialCharsMenu editor={editor} />,
    },
    {
      id: "tex",
      kind: "slot",
      title: TOOLBAR_ITEM_TITLES.tex,
      render: () => <TexInsertMenu editor={editor} />,
    },
  ];

  useLayoutEffect(() => {
    function measure() {
      const toolbar = rowRef.current;
      if (!toolbar) return;
      const overflowNode = toolbar.querySelector<HTMLElement>("[data-fn-overflow]");
      const overflowWidth = Math.max(overflowNode?.offsetWidth ?? 32, 36);
      const styles = window.getComputedStyle(toolbar);
      const gap = Number.parseFloat(styles.columnGap || styles.gap || "4") || 4;
      if (toolbar.clientWidth <= 0) return;
      const nodes = [
        ...toolbar.querySelectorAll<HTMLElement>("[data-fn-tool]"),
      ];
      if (nodes.length === 0) return;
      if (!widthsRef.current || widthsRef.current.length !== nodes.length) {
        widthsRef.current = nodes.map((node) => node.offsetWidth);
      }
      const count = fitToolbarItems(
        toolbar.clientWidth,
        nodes.map((node, index) => ({
          kind: node.dataset.fnTool === "sep" ? "sep" : "item",
          width: widthsRef.current![index] ?? node.offsetWidth,
        })),
        overflowWidth,
        gap
      );
      setVisibleCount(count);
    }

    measure();
    const observer = new ResizeObserver(measure);
    if (rowRef.current) observer.observe(rowRef.current);
    return () => observer.disconnect();
  }, [state.canUndo, state.canRedo]);

  const shown = visibleCount ?? tools.length;
  const overflowed = tools.slice(shown).filter((tool) => tool.kind !== "sep");
  const overflowItems: OverflowItem[] = overflowed.flatMap(
    (tool): OverflowItem[] => {
      if (tool.id === "format") {
        return [
          ...FOOTNOTE_MORE_FORMATTING.flatMap((id) =>
            formattingOverflowItems(id, editor, { state: format, mac })
          ),
          { kind: "separator", id: "sep-ws" },
          cleanWhitespaceItem,
        ];
      }
      if (tool.id === "chars") {
        return [
          {
            id: "chars",
            label: TOOLBAR_ITEM_LABELS.chars,
            onSelect: () => {
              const button = rowRef.current?.querySelector<HTMLButtonElement>(
                "[data-fn-tool='chars'] button"
              );
              button?.click();
            },
          },
        ];
      }
      return formattingOverflowItems(tool.id as ToolbarItemId, editor, {
        state: format,
        mac,
      });
    }
  );

  return (
    <span
      ref={rowRef}
      className="footnote-card-toolbar"
      role="toolbar"
      aria-label="Footnote formatting"
    >
      {tools.map((tool, index) => {
        const hidden = visibleCount != null && index >= visibleCount;
        if (tool.kind === "sep") {
          return (
            <span
              key={tool.id}
              data-fn-tool="sep"
              className={`footnote-toolbar-sep${hidden ? " is-overflowed" : ""}`}
              aria-hidden
            />
          );
        }
        if (tool.kind === "slot") {
          return (
            <span
              key={tool.id}
              data-fn-tool={tool.id}
              className={`footnote-toolbar-slot${hidden ? " is-overflowed" : ""}`}
            >
              {tool.render?.()}
            </span>
          );
        }
        return (
          <span
            key={tool.id}
            data-fn-tool={tool.id}
            className={`footnote-toolbar-slot${hidden ? " is-overflowed" : ""}`}
          >
            <FootnoteToolButton
              title={tool.title}
              active={tool.active}
              disabled={tool.disabled}
              onClick={() => tool.onClick?.()}
            >
              {tool.render?.()}
            </FootnoteToolButton>
          </span>
        );
      })}
      <span
        data-fn-overflow
        className="footnote-toolbar-overflow-btn"
        hidden={overflowed.length === 0}
      >
        <EditorOverflowMenu
          menuClassName="footnote-toolbar-overflow"
          items={overflowItems}
          label="More formatting"
          buttonClassName=""
          trigger={<MoreFormattingIcon />}
        />
      </span>
    </span>
  );
}

function FootnoteToolButton({
  title,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={active ? "is-active" : ""}
    >
      {children}
    </button>
  );
}
