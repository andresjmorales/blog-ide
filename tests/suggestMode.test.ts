import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { createExtensions } from "@/lib/editor/extensions";
import { parseBody } from "@/lib/markdown/pipeline";
import { isEssayEditable } from "@/lib/editor/essayEditable";
import {
  commitSuggestionDraft,
  discardSuggestionDraft,
  hasSuggestionDraft,
  setSuggesting,
  suggestModeKey,
  SuggestMode,
} from "@/lib/comments/suggestMode";

const ESSAY =
  "Roses grow in spring.[[blogide-fn:n1:A_20note.]] Then summer comes.\n\nTulips *also* grow.";

let editor: Editor;
const onSuggest = vi.fn();
const onRefused = vi.fn();

function posOf(text: string, end = false): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const at = node.isText ? node.text!.indexOf(text) : -1;
    if (found < 0 && at >= 0) found = pos + at + (end ? text.length : 0);
  });
  return found;
}

function select(from: number, to = from) {
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
}

const type = (text: string) =>
  editor.view.dispatch(editor.state.tr.insertText(text));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  editor = new Editor({
    element: document.createElement("div"),
    extensions: [...createExtensions(), SuggestMode.configure({ onSuggest, onRefused })],
    content: parseBody(ESSAY),
    editable: false,
  });
  setSuggesting(editor, true);
});

afterEach(() => {
  editor.destroy();
  onSuggest.mockReset();
  onRefused.mockReset();
});

describe("Suggesting mode", () => {
  it("turns typing over a word into one suggestion and restores the text", async () => {
    const before = editor.state.doc;
    select(posOf("spring"), posOf("spring", true));
    for (const letter of "autumn") type(letter);
    expect(editor.getText()).toContain("Roses grow in autumn.");
    expect(editor.view.dom.querySelector("del")?.textContent).toBe("spring");
    expect(editor.view.dom.querySelector("ins")?.textContent).toBe("autumn");
    expect(onSuggest).not.toHaveBeenCalled();

    select(posOf("Tulips"));
    await settle();
    expect(onSuggest).toHaveBeenCalledOnce();
    expect(onSuggest.mock.calls[0][0]).toMatchObject({
      anchor: { quote: "spring.", prefix: "Roses grow in ", suffix: " Then summer comes.\nTulips also " },
      insert: "autumn.",
    });
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(editor.state.selection.from).toBe(posOf("Tulips"));
    expect(hasSuggestionDraft(editor)).toBe(false);
  });

  it("counts footnote markers when placing the quote", () => {
    select(posOf("summer"), posOf("summer", true));
    type("winter");
    commitSuggestionDraft(editor);
    const { anchor, insert } = onSuggest.mock.calls[0][0];
    expect(anchor.quote).toBe("summer");
    expect(insert).toBe("winter");
    expect(anchor.hint).toBe("Roses grow in spring. Then ".length);
  });

  it("keeps one draft while the caret stays in the word", async () => {
    select(posOf("grow", true));
    editor.view.dispatch(editor.state.tr.delete(editor.state.selection.from - 1, editor.state.selection.from));
    select(posOf("gro") + 1);
    await settle();
    expect(onSuggest).not.toHaveBeenCalled();
    expect(hasSuggestionDraft(editor)).toBe(true);
  });

  it("refuses new paragraphs, formatting, and touching a footnote", async () => {
    const before = editor.state.doc;
    select(posOf("grow"));
    editor.view.dispatch(editor.state.tr.split(editor.state.selection.from));
    select(posOf("grow"), posOf("grow", true));
    editor.commands.toggleBold();
    select(posOf("spring"), posOf("summer", true));
    editor.commands.deleteSelection();
    select(posOf("comes"), posOf("Tulips", true));
    editor.commands.deleteSelection();
    editor.commands.insertFootnote("mine");
    await settle();
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(onRefused).toHaveBeenCalled();
    expect(isEssayEditable(editor)).toBe(false);
  });

  it("drops the draft when the typing is undone or discarded", () => {
    const before = editor.state.doc;
    select(posOf("Tulips"));
    type("Red ");
    expect(hasSuggestionDraft(editor)).toBe(true);
    editor.commands.undo();
    expect(hasSuggestionDraft(editor)).toBe(false);
    type("Red ");
    discardSuggestionDraft(editor);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(onSuggest).not.toHaveBeenCalled();
  });

  it("can't undo its way back into a saved suggestion", () => {
    const before = editor.state.doc;
    select(posOf("spring"), posOf("spring", true));
    type("autumn");
    commitSuggestionDraft(editor);
    editor.commands.undo();
    editor.commands.undo();
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("saves the draft when the mode is turned off, then blocks typing", () => {
    select(posOf("Tulips"));
    type("Red ");
    setSuggesting(editor, false);
    expect(onSuggest).toHaveBeenCalledOnce();
    expect(editor.isEditable).toBe(false);
    expect(suggestModeKey.getState(editor.state)?.enabled).toBe(false);
  });

  it("takes a refreshed essay without treating it as an edit", () => {
    editor.commands.setContent(parseBody("New text."), { emitUpdate: false });
    expect(editor.getText()).toBe("New text.");
    expect(hasSuggestionDraft(editor)).toBe(false);
  });
});
