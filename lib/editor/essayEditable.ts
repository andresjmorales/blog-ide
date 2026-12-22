import type { Editor } from "@tiptap/core";
import { isSuggesting } from "@/lib/comments/suggestMode";

/**
 * Whether the essay itself can be changed here. In Suggesting mode the
 * editor accepts typing, but footnotes and images stay the owner's.
 */
export function isEssayEditable(editor: Editor): boolean {
  return editor.isEditable && !isSuggesting(editor);
}
