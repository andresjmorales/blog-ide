import type { ReactNode } from "react";
import type { ToolbarItemId } from "@/lib/editor/toolbarLayout";
import {
  BulletListIcon,
  CopyeditIcon,
  HorizontalRuleIcon,
  ImageIcon,
  OrderedListIcon,
  PoetryIcon,
  SearchIcon,
} from "@/components/icons";
import { BoldIcon } from "@/components/tiptap-icons/bold-icon";
import { ItalicIcon } from "@/components/tiptap-icons/italic-icon";
import { StrikeIcon } from "@/components/tiptap-icons/strike-icon";
import { Code2Icon } from "@/components/tiptap-icons/code2-icon";
import { CodeBlockIcon } from "@/components/tiptap-icons/code-block-icon";
import { LinkIcon } from "@/components/tiptap-icons/link-icon";
import { BlockquoteIcon } from "@/components/tiptap-icons/blockquote-icon";
import { Undo2Icon } from "@/components/tiptap-icons/undo2-icon";
import { Redo2Icon } from "@/components/tiptap-icons/redo2-icon";

const ICON = "blogide-tool-icon";

/** Tools whose face is already their name. */
export const WORD_GLYPH_IDS: ReadonlySet<ToolbarItemId> = new Set([
  "table",
  "tex",
  "footnote",
  "cite",
]);

/**
 * The face of each formatting tool, shared by the essay toolbar, the
 * footnote card toolbar and the toolbar layout editor, so a tool looks the
 * same everywhere it appears. Short words (Table, TeX, Footnote, Cite) are
 * deliberate: they read faster than any icon would.
 */
export function ToolbarGlyph({ id }: { id: ToolbarItemId }): ReactNode {
  switch (id) {
    case "undo":
      return <Undo2Icon className={ICON} />;
    case "redo":
      return <Redo2Icon className={ICON} />;
    case "heading":
      return <span aria-hidden>¶</span>;
    case "bullet":
      return <BulletListIcon className={ICON} />;
    case "ordered":
      return <OrderedListIcon className={ICON} />;
    case "bold":
      return <BoldIcon className={ICON} />;
    case "italic":
      return <ItalicIcon className={ICON} />;
    case "strike":
      return <StrikeIcon className={ICON} />;
    case "code":
      return <Code2Icon className={ICON} />;
    case "blockquote":
      return <BlockquoteIcon className={ICON} />;
    case "link":
      return <LinkIcon className={ICON} />;
    case "superscript":
      return <span aria-hidden>x²</span>;
    case "subscript":
      return <span aria-hidden>x₂</span>;
    case "codeBlock":
      return <CodeBlockIcon className={ICON} />;
    case "poetry":
      return <PoetryIcon className={ICON} />;
    case "case":
      return (
        <span aria-hidden className="text-[0.75rem] font-semibold tracking-tight">
          Cc
        </span>
      );
    case "chars":
      return (
        <span aria-hidden className="text-[0.95rem]">
          Ω
        </span>
      );
    case "image":
      return <ImageIcon className={ICON} />;
    case "hr":
      return <HorizontalRuleIcon className={ICON} />;
    case "table":
      return <span aria-hidden>Table</span>;
    case "tex":
      return <span aria-hidden>TeX</span>;
    case "footnote":
      return <span aria-hidden>Footnote</span>;
    case "cite":
      return <span aria-hidden>Cite</span>;
    case "find":
      return <SearchIcon className={ICON} />;
    case "cleanup":
      return <CopyeditIcon className={ICON} />;
    default:
      return null;
  }
}
