import type { Editor } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import {
  footnoteDocFromMarkdown,
  footnoteMarkdownFromDoc,
} from "@/lib/comments/footnoteText";
import { applySuggestion, resolveSuggestionMarks } from "@/lib/comments/suggestions";
import type { CommentThread } from "@/lib/comments/types";
import { indexFootnotes } from "@/lib/editor/footnoteNumbers";

function noteContent(editor: Editor, footnoteId: string | undefined): string | null {
  if (!footnoteId) return null;
  const note = indexFootnotes(editor.state.doc).notes.find((n) => n.id === footnoteId);
  return note ? note.content : null;
}

/** True when the words a suggestion quotes are still in the essay. */
export function canApplySuggestion(editor: Editor, thread: CommentThread): boolean {
  const { anchor, suggestion } = thread.root;
  if (!suggestion || editor.isDestroyed || !editor.isEditable) return false;
  if (anchor.scope === "body") {
    return resolveSuggestionMarks(editor.state.doc, anchor, suggestion.insert) != null;
  }
  const content = noteContent(editor, anchor.footnoteId);
  return (
    content != null &&
    resolveSuggestionMarks(footnoteDocFromMarkdown(content), anchor, suggestion.insert) !=
      null
  );
}

/** Make the suggested edit in the owner's editor, as one undoable step. */
export function applySuggestionToEssay(editor: Editor, thread: CommentThread): boolean {
  const { anchor, suggestion } = thread.root;
  if (!suggestion || editor.isDestroyed || !editor.isEditable) return false;
  if (anchor.scope === "body") {
    const { state } = editor;
    const tr = state.tr;
    if (!applySuggestion(tr, state.schema, anchor, suggestion.insert)) return false;
    editor.view.dispatch(tr);
    return true;
  }
  const content = noteContent(editor, anchor.footnoteId);
  if (content == null) return false;
  const doc = footnoteDocFromMarkdown(content);
  const { tr } = EditorState.create({ doc });
  if (!applySuggestion(tr, doc.type.schema, anchor, suggestion.insert)) return false;
  return editor.commands.updateFootnoteContent(
    anchor.footnoteId!,
    footnoteMarkdownFromDoc(tr.doc)
  );
}
