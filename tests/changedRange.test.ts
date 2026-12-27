import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { changedRangeInNewDoc } from "@/lib/editor/changedRange";

describe("changedRangeInNewDoc", () => {
  it("covers every step, in the final document's positions", () => {
    const editor = new Editor({
      extensions: [StarterKit],
      content: "<p>one two three</p>",
    });
    const span = (tr: Parameters<typeof changedRangeInNewDoc>[0]) => {
      const range = changedRangeInNewDoc(tr);
      return range && tr.doc.textBetween(range.from, range.to);
    };
    const { state } = editor;
    // Later edit first, then one in front of it that shifts it.
    expect(span(state.tr.insertText("THREE!", 9, 14).insertText("ones", 1, 4))).toBe(
      "ones two THREE!"
    );
    // A step that undoes an earlier insert leaves an empty range.
    const undone = state.tr.insertText("xyz", 5).delete(5, 8);
    expect(changedRangeInNewDoc(undone)).toEqual({ from: 5, to: 5 });
    expect(changedRangeInNewDoc(state.tr)).toBeNull();
    editor.destroy();
  });
});
