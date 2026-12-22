import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createExtensions } from "@/lib/editor/extensions";
import { parseBody, serializeBody } from "@/lib/markdown/pipeline";
import { projectText } from "@/lib/comments/anchors";
import {
  applySuggestion,
  resolveSuggestionMarks,
  suggestionFromEdit,
  suggestionOffsets,
  summarizeSuggestion,
} from "@/lib/comments/suggestions";
import {
  applySuggestionToEssay,
  canApplySuggestion,
} from "@/lib/comments/acceptSuggestion";
import type { CommentThread } from "@/lib/comments/types";

const editors: Editor[] = [];

// An open editor's DOM timer can fire after the test page is torn down.
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function makeEditor(body: string) {
  const editor = new Editor({ extensions: createExtensions(), content: parseBody(body) });
  editors.push(editor);
  return editor;
}

/** Suggest replacing `find` with `insert` in the editor's text. */
function suggest(editor: Editor, find: string, insert: string, nth = 0) {
  const { text } = projectText(editor.state.doc);
  let start = -1;
  for (let i = 0; i <= nth; i++) start = text.indexOf(find, start + 1);
  expect(start).toBeGreaterThanOrEqual(0);
  return suggestionFromEdit(text, { start, end: start + find.length, insert })!;
}

function accept(editor: Editor, s: { anchor: never | object; insert: string }) {
  const { state } = editor;
  const tr = state.tr;
  const ok = applySuggestion(tr, state.schema, s.anchor as never, s.insert);
  editor.view.dispatch(tr);
  return ok;
}

const markdown = (editor: Editor) => serializeBody(editor.getJSON()).trim();

describe("making a suggestion", () => {
  const text = "Roses grow in spring.\nTulips too.";
  const at = (find: string, insert: string) => {
    const start = text.indexOf(find);
    return suggestionFromEdit(text, { start, end: start + find.length, insert });
  };

  it("quotes whole words", () => {
    expect(at("ose", "OSE")).toMatchObject({ anchor: { quote: "Roses" }, insert: "ROSEs" });
  });

  it("quotes a neighbour when words are only added", () => {
    expect(suggestionFromEdit(text, { start: 6, end: 6, insert: "always " })).toMatchObject({
      anchor: { quote: "grow" },
      insert: "always grow",
    });
    expect(
      suggestionFromEdit("Roses  grow", { start: 6, end: 6, insert: "will" })
    ).toMatchObject({ anchor: { quote: "Roses " }, insert: "Roses will" });
  });

  it("refuses no change, two paragraphs, and an empty line", () => {
    expect(at("spring", "spring")).toBeNull();
    expect(at("spring.\nTulips", "x")).toBeNull();
    expect(suggestionFromEdit("a\n\nb", { start: 2, end: 2, insert: "x" })).toBeNull();
  });

  it("leaves shared punctuation out of the change", () => {
    expect(summarizeSuggestion("“spring.”", "“autumn.”")).toMatchObject({
      removed: "spring",
      added: "autumn",
    });
    expect(summarizeSuggestion("spring", "spring.")).toMatchObject({ added: "spring." });
  });

  it("describes the change in words", () => {
    expect(summarizeSuggestion("in spring now", "in summer now")).toEqual({
      kind: "replace",
      removed: "spring",
      added: "summer",
    });
    expect(summarizeSuggestion("grow", "always grow")).toEqual({
      kind: "add",
      removed: "",
      added: "always",
    });
    expect(summarizeSuggestion("really grow", "grow")).toMatchObject({
      kind: "delete",
      removed: "really",
    });
  });
});

describe("accepting a suggestion", () => {
  it("keeps formatting, links and footnotes around the change", () => {
    const editor = makeEditor(
      "Roses grow in **early spring**[[blogide-fn:n1:A_20note.]] and [autumn](https://x.org) here."
    );
    expect(accept(editor, suggest(editor, "spring", "summer"))).toBe(true);
    expect(accept(editor, suggest(editor, "autumn", "winter"))).toBe(true);
    const md = markdown(editor);
    expect(md).toContain("**early summer**[^1] and");
    expect(md).toContain("[winter](https://x.org)");
  });

  it("leaves a footnote marker in place inside a longer change", () => {
    const editor = makeEditor("The cat[[blogide-fn:n1:A_20note.]] sat down.");
    accept(editor, suggest(editor, "cat sat", "dog sat quickly"));
    expect(markdown(editor)).toMatch(/^The dog\[\^1\] sat quickly down\.\n/);
  });

  it("adds a sentence after the footnote marker, a letter before it", () => {
    const editor = makeEditor("It ended.[[blogide-fn:n1:A_20note.]]");
    accept(editor, suggest(editor, "ended.", "ended. Then rain."));
    expect(markdown(editor)).toMatch(/^It ended\.\[\^1\] Then rain\.\n/);
    const other = makeEditor("Many rose[[blogide-fn:n1:A_20note.]] bloom.");
    accept(other, suggest(other, "rose", "roses"));
    expect(markdown(other)).toMatch(/^Many roses\[\^1\] bloom/);
  });

  it("deletes words", () => {
    const editor = makeEditor("Roses really really grow.");
    accept(editor, suggest(editor, "really ", "", 1));
    expect(markdown(editor)).toBe("Roses really grow.");
  });

  it("undoes in one step", () => {
    const editor = makeEditor("Roses grow in spring.");
    accept(editor, suggest(editor, "Roses grow in spring.", "Tulips grow in fall."));
    expect(markdown(editor)).toBe("Tulips grow in fall.");
    editor.commands.undo();
    expect(markdown(editor)).toBe("Roses grow in spring.");
  });

  it("still finds the words after the paragraph moved", () => {
    const editor = makeEditor("Roses grow in spring.");
    const s = suggest(editor, "spring", "summer");
    const moved = makeEditor("A new opening.\n\nRoses grow in spring.");
    expect(accept(moved, s)).toBe(true);
    expect(markdown(moved)).toBe("A new opening.\n\nRoses grow in summer.");
  });

  it("never edits a different copy of the same word", () => {
    const editor = makeEditor("Put the cat out. Bring the dog in.");
    const s = suggest(editor, "the", "a", 1);
    const changed = makeEditor("Put the cat out. Carry some dogs inside.");
    expect(suggestionOffsets(projectText(changed.state.doc).text, s.anchor)).toBeNull();
    expect(resolveSuggestionMarks(changed.state.doc, s.anchor, s.insert)).toBeNull();
    expect(accept(changed, s)).toBe(false);
    expect(markdown(changed)).toBe("Put the cat out. Carry some dogs inside.");
  });

  it("changes a footnote's text", () => {
    const editor = makeEditor("Roses[[blogide-fn:n1:A_20_2A_2Alovely_2A_2A_20note.]] grow.");
    const thread = {
      id: "t",
      replies: [],
      root: {
        kind: "suggestion",
        status: "open",
        anchor: {
          scope: "footnote", footnoteId: "n1", quote: "lovely", prefix: "A ", suffix: " note.", hint: 2,
        },
        suggestion: { insert: "short" },
      },
    } as unknown as CommentThread;
    expect(canApplySuggestion(editor, thread)).toBe(true);
    expect(applySuggestionToEssay(editor, thread)).toBe(true);
    let content = "";
    editor.state.doc.descendants((node) => {
      if (node.type.name === "footnoteRef") content = node.attrs.content;
    });
    expect(content).toBe("A **short** note.");
    expect(canApplySuggestion(editor, thread)).toBe(false);
  });
});
