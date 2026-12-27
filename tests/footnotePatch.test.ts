import { describe, expect, it } from "vitest";
import { applyNotedPatch, listNoteRefs, type NoteRef } from "@/lib/ai/footnotePatch";
import { parseBody, serializeBody } from "@/lib/markdown/pipeline";

/** The essay as the editor saves it, footnotes numbered by appearance. */
const saved = (markdown: string) => serializeBody(parseBody(markdown));

/** Applies one reply's edits one at a time, saving the essay after each. */
function session(essay: string, save = saved) {
  const original = listNoteRefs(essay);
  let notes: NoteRef[] | undefined = original;
  let markdown = essay;
  return {
    apply(search: string, replace: string): boolean {
      const result = applyNotedPatch({ essay: markdown, search, replace, notes, original });
      if (!result) return false;
      markdown = save(result.markdown);
      notes = result.notes;
      return true;
    },
    edit(change: (markdown: string) => string) {
      markdown = save(change(markdown));
    },
    get markdown() {
      return markdown;
    },
  };
}

const ESSAY = saved(
  "Opening.\n\nMiddle.[^1]\n\nPlaceholder.[^2]\n\n[^1]: Note one.\n[^2]: *Catechism*, §1883.\n"
);
const ADD_MARKER = ["Opening.", "Opening, longer.[^3]"] as const;
const ADD_NOTE = [
  "[^2]: *Catechism*, §1883.",
  "[^2]: *Catechism*, §1883.\n[^3]: Foster, 2026.",
] as const;
const FILL_IN = ["Placeholder.[^2]", "Ambrose wrote.[^2]"] as const;

const RESULT =
  "Opening, longer.[^1]\n\nMiddle.[^2]\n\nAmbrose wrote.[^3]\n\n" +
  "[^1]: Foster, 2026.\n[^2]: Note one.\n[^3]: *Catechism*, §1883.";

describe("a reply's edits after its first one renumbers the footnotes", () => {
  it.each([
    ["in order", [ADD_MARKER, ADD_NOTE, FILL_IN]],
    ["note before its marker", [ADD_NOTE, ADD_MARKER, FILL_IN]],
    ["marker last", [FILL_IN, ADD_NOTE, ADD_MARKER]],
  ])("all apply: %s", (_, edits) => {
    const essay = session(ESSAY);
    for (const [search, replace] of edits) {
      expect(essay.apply(search, replace)).toBe(true);
    }
    expect(essay.markdown).toBe(RESULT);
  });

  it("apply the same without a save in between (Apply all)", () => {
    const essay = session(ESSAY, (markdown) => markdown);
    for (const [search, replace] of [ADD_MARKER, ADD_NOTE, FILL_IN]) {
      expect(essay.apply(search, replace)).toBe(true);
    }
    expect(saved(essay.markdown)).toBe(RESULT);
  });

  it("cite the note the model meant, not the one with that number now", () => {
    const essay = session(ESSAY);
    essay.apply(...ADD_MARKER);
    expect(essay.apply("Middle.", "Middle, and again.[^2]")).toBe(true);
    expect(essay.markdown).toContain(
      "[^2]: *Catechism*, §1883.\n[^3]: Note one.\n[^4]: *Catechism*, §1883."
    );
  });

  it("follow footnotes the writer added, reworded, and removed", () => {
    const essay = session(ESSAY);
    essay.edit((md) => md.replace("Opening.", "Opening.[^9]") + "\n[^9]: Mine.");
    essay.edit((md) => md.replace("*Catechism*, §1883.", "CCC 1883."));
    expect(essay.apply(...FILL_IN)).toBe(true);
    expect(essay.markdown).toContain("Ambrose wrote.[^3]");
    essay.edit((md) => md.replace("Middle.[^2]", "Middle.").replace("[^2]: Note one.\n", ""));
    expect(essay.apply("Middle.[^1]", "Changed.[^1]")).toBe(false);
  });

  it("keep a note when one edit cuts its passage and another puts it back", () => {
    const essay = session(ESSAY);
    expect(essay.apply("Middle.[^1]\n\n", "")).toBe(true);
    // The writer clears the leftover definition before going on.
    essay.edit((md) => md.replace(/\n\[\^2\]: Note one\./, ""));
    expect(essay.markdown).not.toContain("Note one.");
    expect(essay.apply("Placeholder.[^2]", "Placeholder.[^2] Middle.[^1]")).toBe(true);
    expect(essay.markdown).toBe(
      "Opening.\n\nPlaceholder.[^1] Middle.[^2]\n\n[^1]: *Catechism*, §1883.\n[^2]: Note one."
    );
  });

  it("tell repeated notes apart by their order", () => {
    const essay = session(
      saved("A.\n\nB.[^1]\n\nC.[^2]\n\nD.[^3]\n\n[^1]: Ibid.\n[^2]: Smith.\n[^3]: Ibid.\n")
    );
    essay.apply("A.", "A.[^4]");
    expect(essay.apply("D.[^3]", "Dee.[^3]")).toBe(true);
    expect(essay.apply("B.[^1]", "Bee.[^1]")).toBe(true);
    expect(essay.markdown).toContain("Bee.[^2]\n\nC.[^3]\n\nDee.[^4]");
  });
});

describe("applyNotedPatch", () => {
  it("leaves labels alone in an essay that keeps its own", () => {
    const essay = "One.[^b] Two.[^a]\n\n[^a]: A.\n[^b]: B.\n";
    const result = applyNotedPatch({
      essay,
      search: "Two.[^a]",
      replace: "Second.[^a]",
      notes: listNoteRefs(essay),
    });
    expect(result?.markdown).toBe(essay.replace("Two.", "Second."));
  });

  it("uses labels as written when the reply's footnotes aren't known", () => {
    const result = applyNotedPatch({ essay: "One.[^1]", search: "One.[^1]", replace: "Two.[^1]" });
    expect(result).toEqual({ markdown: "Two.[^1]" });
  });
});
