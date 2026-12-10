"use client";

import type { RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { applyConvertCase } from "@/lib/editor/applyConvertCase";
import {
  defaultOverflowItems,
  TOOLBAR_ITEM_LABELS,
  type ToolbarItemId,
} from "@/lib/editor/toolbarLayout";
import {
  EditorOverflowMenu,
  type OverflowItem,
} from "@/components/EditorOverflowMenu";
import { CONVERT_CASE_OPTIONS } from "@/components/ConvertCaseMenu";
import { TEX_INSERT_OPTIONS } from "@/components/TexInsertMenu";
import { FormattingAaIcon } from "@/components/icons";
import { HEADING_STYLE_OPTIONS } from "@/components/HeadingStyleMenu";
import { promptForLink } from "@/lib/editor/linkShortcut";
import { shortcutHint, useIsMac } from "@/lib/editor/formatShortcuts";

type Props = {
  editor: Editor;
  /** Match the host toolbar button chrome. */
  buttonClassName?: string;
  /** Items shown inside Aa+. Defaults to the built-in extra-formatting set. */
  items?: ToolbarItemId[];
  /** Hidden slot buttons the menu can click (heading, Ω, image, case). */
  slotHostRef?: RefObject<HTMLElement | null>;
  /** Host-specific actions appended after a separator (e.g. Clean whitespace). */
  extraItems?: OverflowItem[];
};

const ACTIVE_MARKS = new Set<ToolbarItemId>([
  "bold",
  "italic",
  "strike",
  "code",
  "blockquote",
  "link",
  "superscript",
  "subscript",
  "codeBlock",
  "poetry",
  "bullet",
  "ordered",
]);

export type FormattingState = {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  blockquote: boolean;
  link: boolean;
  superscript: boolean;
  subscript: boolean;
  codeBlock: boolean;
  poetry: boolean;
  bullet: boolean;
  ordered: boolean;
  /** 0 = paragraph, otherwise the heading level. */
  headingLevel: number;
};

/** Live on/off state for every toggle tool the Aa+ menu can hold. */
export function useFormattingState(editor: Editor): FormattingState {
  return useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      blockquote: current.isActive("blockquote"),
      link: current.isActive("link"),
      superscript: current.isActive("superscript"),
      subscript: current.isActive("subscript"),
      codeBlock: current.isActive("codeBlock"),
      poetry: current.isActive("poetry"),
      bullet: current.isActive("bulletList"),
      ordered: current.isActive("orderedList"),
      headingLevel:
        ([1, 2, 3, 4] as const).find((level) =>
          current.isActive("heading", { level })
        ) ?? 0,
    }),
  });
}

export function FormattingOverflowMenu({
  editor,
  buttonClassName,
  items,
  slotHostRef,
  extraItems = [],
}: Props) {
  const ids = items ?? defaultOverflowItems();
  const state = useFormattingState(editor);
  const mac = useIsMac();

  const markActive = ids.some(
    (id) => ACTIVE_MARKS.has(id) && state[id as keyof FormattingState] === true
  );

  const overflowItems: OverflowItem[] = ids.flatMap((id) =>
    formattingOverflowItems(id, editor, { state, mac, slotHostRef })
  );
  if (extraItems.length > 0) {
    overflowItems.push({ kind: "separator", id: "sep-extra" }, ...extraItems);
  }

  return (
    <EditorOverflowMenu
      menuClassName="formatting-overflow-menu"
      items={overflowItems}
      label="More formatting"
      buttonClassName={[
        buttonClassName ??
          "inline-flex h-8 min-w-8 items-center justify-center rounded px-2 text-muted hover:bg-panel hover:text-foreground",
        markActive ? "is-active bg-accent/15 text-accent" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      trigger={<FormattingAaIcon />}
    />
  );
}

function clickSlot(
  slotHostRef: RefObject<HTMLElement | null> | undefined,
  id: string
) {
  slotHostRef?.current
    ?.querySelector<HTMLButtonElement>(`[data-toolbar-slot='${id}'] button`)
    ?.click();
}

/** One-command toggles, shared with the essay toolbar's names and shortcuts. */
const TOGGLES: Partial<
  Record<ToolbarItemId, (editor: Editor) => void>
> = {
  bold: (editor) => editor.chain().focus().toggleBold().run(),
  italic: (editor) => editor.chain().focus().toggleItalic().run(),
  strike: (editor) => editor.chain().focus().toggleStrike().run(),
  code: (editor) => editor.chain().focus().toggleCode().run(),
  blockquote: (editor) => editor.chain().focus().toggleBlockquote().run(),
  superscript: (editor) => editor.chain().focus().toggleSuperscript().run(),
  subscript: (editor) => editor.chain().focus().toggleSubscript().run(),
  codeBlock: (editor) => editor.chain().focus().toggleCodeBlock().run(),
  poetry: (editor) => editor.chain().focus().togglePoetry().run(),
  bullet: (editor) => editor.chain().focus().toggleBulletList().run(),
  ordered: (editor) => editor.chain().focus().toggleOrderedList().run(),
};

/**
 * Menu rows for one toolbar item when it lives in an overflow menu: the same
 * label as the toolbar layout, a check for on/off tools, and its shortcut.
 */
export function formattingOverflowItems(
  id: ToolbarItemId,
  editor: Editor,
  options: {
    state?: FormattingState;
    mac?: boolean;
    slotHostRef?: RefObject<HTMLElement | null>;
  } = {}
): OverflowItem[] {
  const { state, mac = false, slotHostRef } = options;
  const label = TOOLBAR_ITEM_LABELS[id];
  const hint = shortcutHint(id, mac);
  const toggle = TOGGLES[id];
  if (toggle) {
    return [
      {
        id,
        label,
        hint,
        checked: state ? state[id as keyof FormattingState] === true : undefined,
        onSelect: () => toggle(editor),
      },
    ];
  }
  switch (id) {
    case "heading":
      return [
        {
          kind: "submenu",
          id: "heading",
          label,
          items: HEADING_STYLE_OPTIONS.map((option) => ({
            id: option.level === 0 ? "paragraph" : `heading-${option.level}`,
            label: option.label,
            checked: state ? state.headingLevel === option.level : undefined,
            onSelect: () =>
              option.level === 0
                ? editor.chain().focus().setParagraph().run()
                : editor.chain().focus().setHeading({ level: option.level }).run(),
          })),
        },
      ];
    case "case":
      return [
        {
          kind: "submenu",
          id: "case",
          label,
          items: CONVERT_CASE_OPTIONS.map((option) => ({
            id: option.mode,
            label: option.label,
            onSelect: () => applyConvertCase(editor, option.mode),
          })),
        },
      ];
    case "link":
      return [
        {
          id,
          label,
          hint,
          checked: state?.link,
          onSelect: () => {
            void promptForLink(editor);
          },
        },
      ];
    case "undo":
      return [
        {
          id,
          label,
          hint,
          disabled: !editor.can().undo(),
          onSelect: () => editor.chain().focus().undo().run(),
        },
      ];
    case "redo":
      return [
        {
          id,
          label,
          hint,
          disabled: !editor.can().redo(),
          onSelect: () => editor.chain().focus().redo().run(),
        },
      ];
    case "hr":
      return [
        {
          id,
          label,
          onSelect: () => editor.chain().focus().setHorizontalRule().run(),
        },
      ];
    case "table":
      return [
        {
          id,
          label,
          onSelect: () =>
            editor
              .chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run(),
        },
      ];
    case "tex":
      return [
        {
          kind: "submenu",
          id,
          label,
          items: TEX_INSERT_OPTIONS.map((option) => ({
            id: `tex-${option.id}`,
            label: option.label,
            hint: option.hint,
            onSelect: () => option.run(editor),
          })),
        },
      ];
    case "footnote":
      return [
        {
          id,
          label,
          hint,
          onSelect: () => editor.chain().focus().insertFootnote().run(),
        },
      ];
    case "chars":
    case "image":
    case "cite":
    case "find":
    case "cleanup":
      return [
        {
          id,
          label,
          hint,
          onSelect: () => clickSlot(slotHostRef, id),
        },
      ];
    default:
      return [];
  }
}
