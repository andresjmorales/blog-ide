import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createExtensions } from "@/lib/editor/extensions";
import { parseBody, serializeBody } from "@/lib/markdown/pipeline";
import {
  ALL_FIND_TARGETS,
  DEFAULT_FIND_TARGETS,
  matchIndexFrom,
  type FindReplaceOptions,
  type FindTargets,
} from "@/lib/editor/findReplace";
import {
  findInEditor,
  matchesHaveMark,
  replaceAllInEditor,
  replaceMatch,
  toggleMarkOnMatches,
} from "@/lib/editor/findReplaceInEditor";

const editors: Editor[] = [];

function makeEditor(body: string): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createExtensions(),
    content: parseBody(body),
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const plain = (query: string, replacement = ""): FindReplaceOptions => ({
  query,
  replacement,
  regex: false,
  caseSensitive: false,
});
const pattern = (query: string, replacement = ""): FindReplaceOptions => ({
  ...plain(query, replacement),
  regex: true,
});
const only = (...on: (keyof FindTargets)[]): FindTargets => ({
  body: on.includes("body"),
  headings: on.includes("headings"),
  footnotes: on.includes("footnotes"),
  links: on.includes("links"),
  code: on.includes("code"),
});
const markdown = (editor: Editor) => serializeBody(editor.getJSON());
const texts = (editor: Editor, query: string, targets = DEFAULT_FIND_TARGETS) =>
  findInEditor(editor, plain(query), targets).map((match) => match.text);
/** Replace all, and what the essay's markdown is then. */
function replaced(body: string, options: FindReplaceOptions, targets = DEFAULT_FIND_TARGETS) {
  const editor = makeEditor(body);
  replaceAllInEditor(editor, options, targets);
  return markdown(editor);
}

describe("finding", () => {
  it("finds a phrase across bold, italic and links", () => {
    const editor = makeEditor(
      "One *two* **three** [four](https://x.test) five.[^1]\n\n[^1]: A *quick* [brown](https://y.test) fox.\n"
    );
    expect(texts(editor, "one two three four five")).toHaveLength(1);
    const [note] = findInEditor(editor, plain("quick brown fox"), DEFAULT_FIND_TARGETS);
    expect(note).toMatchObject({ text: "quick brown fox", footnotePos: expect.any(Number) });
  });

  it("matches curly quotes with straight ones, and no-break spaces", () => {
    const editor = makeEditor("She didn’t say “no way” to 5\u00a0km.\n");
    expect(texts(editor, "didn't")).toEqual(["didn’t"]);
    expect(texts(editor, '"no way"')).toEqual(["“no way”"]);
    expect(texts(editor, "5 km")).toEqual(["5\u00a0km"]);
    expect(findInEditor(editor, pattern("didn't"), DEFAULT_FIND_TARGETS)).toEqual([]);
  });

  it("never matches across a footnote number, math or a line break", () => {
    const editor = makeEditor("one[^1] two $x$ three\\\nfour\n\n[^1]: note\n");
    expect(findInEditor(editor, pattern("one.*two|two.*three|three\\s*four"), ALL_FIND_TARGETS)).toEqual([]);
    expect(findInEditor(editor, pattern("^four$"), ALL_FIND_TARGETS)).toHaveLength(1);
  });

  it("looks only in the chosen places, in any combination", () => {
    const editor = makeEditor(
      "# Alpha one\n\nAlpha two, `alpha three`.[^1]\n\n```\nalpha four\n```\n\n[^1]: Alpha five, `alpha six`.\n"
    );
    const count = (...on: (keyof FindTargets)[]) => texts(editor, "alpha", only(...on)).length;
    expect(count("headings")).toBe(1);
    expect(count("body")).toBe(1);
    expect(count("footnotes")).toBe(1);
    expect(count("headings", "footnotes")).toBe(2);
    expect(count("body", "code")).toBe(3);
    expect(count("footnotes", "code")).toBe(2);
    expect(texts(editor, "alpha", ALL_FIND_TARGETS)).toHaveLength(6);
    // A phrase that only runs through code is still a phrase of the essay.
    expect(texts(editor, "two, alpha three")).toHaveLength(1);
  });

  it("finds link addresses only when asked, once per place", () => {
    const editor = makeEditor(
      "[Words](https://example.com/words) and <https://example.com/bare>.[^1]\n\n[^1]: [Site](https://example.com/note)\n"
    );
    expect(texts(editor, "example.com")).toHaveLength(1);
    const all = findInEditor(editor, plain("example.com"), ALL_FIND_TARGETS);
    expect(all.map((match) => match.link?.href)).toEqual([
      "https://example.com/words",
      undefined,
      "https://example.com/note",
    ]);
    expect(all[2]!.footnotePos).toEqual(expect.any(Number));
  });

  it("finds image captions", () => {
    const editor = makeEditor("![a](https://x.test/i.png)\nThe *old* mill\n");
    expect(findInEditor(editor, plain("old mill"), DEFAULT_FIND_TARGETS)).toMatchObject([
      { text: "old mill", captionPos: 0 },
    ]);
  });

  it("stays inside a selection", () => {
    const editor = makeEditor("cat cat cat\n");
    const matches = findInEditor(editor, plain("cat"), DEFAULT_FIND_TARGETS, { from: 3, to: 9 });
    expect(matches.map((match) => match.from)).toEqual([5]);
  });

  it("lists matches in reading order and resumes from a place", () => {
    const editor = makeEditor("cat[^1] cat\n\ncat\n\n[^1]: cat and cat\n");
    const matches = findInEditor(editor, plain("cat"), DEFAULT_FIND_TARGETS);
    expect(matches.map((match) => match.footnotePos != null)).toEqual([
      false, true, true, false, false,
    ]);
    expect(matchIndexFrom(matches, { from: 2 })).toBe(1);
    expect(matchIndexFrom(matches, matches[2]!)).toBe(2);
    expect(matchIndexFrom(matches, { from: 999 })).toBe(0);
  });
});

describe("replacing", () => {
  it("keeps the formatting and links of what it replaces", () => {
    expect(
      replaced("a **cat** and [cat food](https://x.test) *cat*\n", plain("cat", "dog"))
    ).toBe("a **dog** and [dog food](https://x.test) *dog*");
  });

  it("doesn't stretch a link over words outside it", () => {
    expect(
      replaced("the [red](https://x.test) car stops\n", plain("red car", "bus"))
    ).toBe("the bus stops");
  });

  it("replaces with nothing", () => {
    expect(replaced("a very good *very* day\n", plain("very ", ""))).toBe("a good day");
    const editor = makeEditor("cat\n");
    const [match] = findInEditor(editor, plain("cat"), DEFAULT_FIND_TARGETS);
    replaceMatch(editor, match!, plain("cat", ""), DEFAULT_FIND_TARGETS);
    expect(editor.getText()).toBe("");
  });

  it("goes on after the new text, not back into it", () => {
    const editor = makeEditor("art and art[^1]\n\n[^1]: art, art\n");
    const options = plain("art", "part");
    let from = {};
    for (let i = 0; i < 4; i += 1) {
      const matches = findInEditor(editor, options, DEFAULT_FIND_TARGETS);
      const at = i === 0 ? 0 : matchIndexFrom(matches, from as { from: number });
      const { next } = replaceMatch(editor, matches[at]!, options, DEFAULT_FIND_TARGETS);
      from = next!;
    }
    expect(markdown(editor)).toBe("part and part[^1]\n\n[^1]: part, part");
  });

  it("expands regex groups with their surroundings", () => {
    expect(
      replaced("See 12-14 and 3-4.\n", pattern("(\\d+)-(\\d+)", "$1–$2"))
    ).toBe("See 12–14 and 3–4.");
    expect(replaced("p12 q12\n", pattern("(?<=p)(\\d)(\\d)", "$2$1"))).toBe("p21 q12");
  });

  it("curls quotes that replace curly ones", () => {
    expect(replaced("I can’t.\n", plain("can't", "don't"))).toBe("I don’t.");
  });

  it("edits footnotes across formatting and leaves the rest of them alone", () => {
    expect(
      replaced(
        "See 12-14[^1] please.\n\n[^1]: The *quick* brown [quick](https://x.test/quick) fox\n",
        plain("quick brown", "slow red")
      )
    ).toBe(
      "See 12-14[^1] please.\n\n[^1]: The *slow red* [quick](https://x.test/quick) fox"
    );
  });

  it("edits a footnote with an image in place, or says it can't", () => {
    const note = "A *big* cat ![alt](https://x.test/a.png) here";
    const editor = makeEditor(`Text[^1]\n\n[^1]: ${note}\n`);
    expect(
      replaceAllInEditor(editor, plain("cat", "dog"), DEFAULT_FIND_TARGETS)
    ).toMatchObject({ changed: 1, skipped: 0 });
    expect(
      replaceAllInEditor(editor, plain("big dog", "ox"), DEFAULT_FIND_TARGETS)
    ).toMatchObject({ changed: 0, skipped: 1 });
    expect(markdown(editor)).toContain(note.replace("cat", "dog"));
  });

  it("never drops markup it can't write back", () => {
    const note = "A cat <!-- keep me --> in [^9] <u>raw</u>";
    const editor = makeEditor(`Text[^1]\n\n[^1]: ${note}\n`);
    const { changed } = replaceAllInEditor(editor, plain("cat", "dog"), DEFAULT_FIND_TARGETS);
    expect(changed).toBe(1);
    expect(markdown(editor)).toContain(note.replace("cat", "dog"));
  });

  it("edits captions", () => {
    expect(
      replaced("![a](https://x.test/i.png)\nThe *old* mill\n", plain("old mill", "new barn"))
    ).toBe("![a](https://x.test/i.png)\nThe *new barn*");
  });

  it("edits link addresses without touching their words", () => {
    expect(
      replaced(
        "[old site](https://old.test/a/old) here[^1]\n\n[^1]: [b](https://old.test/b)\n",
        plain("old.test", "new.test"),
        ALL_FIND_TARGETS
      )
    ).toBe("[old site](https://new.test/a/old) here[^1]\n\n[^1]: [b](https://new.test/b)");
  });

  it("keeps a bare address pointing where it says", () => {
    expect(replaced("Go to <https://old.test/a> now\n", plain("old.test", "new.test"))).toMatch(
      /^Go to (<https:\/\/new\.test\/a>|https:\/\/new\.test\/a|\[https:\/\/new\.test\/a\]\(https:\/\/new\.test\/a\)) now$/
    );
  });

  it("is one undo step and one edit per paragraph", () => {
    const body = `${"cat cat cat cat\n\n".repeat(5)}`;
    const editor = makeEditor(body);
    const before = markdown(editor);
    let steps = 0;
    editor.on("transaction", ({ transaction }) => {
      steps += transaction.steps.length;
    });
    const { changed } = replaceAllInEditor(editor, plain("cat", "dog"), DEFAULT_FIND_TARGETS);
    expect(changed).toBe(20);
    expect(steps).toBe(5);
    editor.commands.undo();
    expect(markdown(editor)).toBe(before);
  });

  it("keeps the searched selection around its text", () => {
    const editor = makeEditor("cat cat cat\n");
    const { range } = replaceAllInEditor(
      editor,
      plain("cat", "tiger"),
      DEFAULT_FIND_TARGETS,
      { from: 1, to: 8 }
    );
    expect(editor.getText()).toBe("tiger tiger cat");
    expect(range).toEqual({ from: 1, to: 12 });
  });

  it("leaves a match alone when the text there has changed", () => {
    const editor = makeEditor("cat dog\n");
    const [match] = findInEditor(editor, plain("cat"), DEFAULT_FIND_TARGETS);
    editor.commands.insertContentAt(1, "my ");
    const result = replaceMatch(editor, match!, plain("cat", "X"), DEFAULT_FIND_TARGETS);
    expect(result).toMatchObject({ changed: 0, skipped: 1 });
    expect(editor.getText()).toBe("my cat dog");
  });

  it("does not archive footnotes it passes over", () => {
    const editor = makeEditor("cat[^1] cat\n\n[^1]: Keep this note.\n");
    replaceAllInEditor(editor, plain("cat", "dog"), DEFAULT_FIND_TARGETS);
    expect(markdown(editor)).toBe("dog[^1] dog\n\n[^1]: Keep this note.");
    expect(editor.state.doc.attrs.deletedFootnotes).toEqual([]);
  });
});

describe("formatting matches", () => {
  it("italicizes every match, then toggles it back off", () => {
    const editor = makeEditor("The ordo amoris orders love. Ordo amoris again.\n");
    const find = () => findInEditor(editor, plain("ordo amoris"), DEFAULT_FIND_TARGETS);
    expect(toggleMarkOnMatches(editor, find(), "italic")).toMatchObject({
      added: true,
      changed: 2,
    });
    expect(markdown(editor)).toBe("The *ordo amoris* orders love. *Ordo amoris* again.");
    expect(matchesHaveMark(editor, find(), "italic")).toBe(true);
    expect(toggleMarkOnMatches(editor, find(), "italic").added).toBe(false);
    expect(markdown(editor)).toBe("The ordo amoris orders love. Ordo amoris again.");
  });

  it("adds the mark to all when only some matches have it", () => {
    const editor = makeEditor("*ordo amoris* and ordo amoris.\n");
    const matches = findInEditor(editor, plain("ordo amoris"), DEFAULT_FIND_TARGETS);
    expect(toggleMarkOnMatches(editor, matches, "italic").added).toBe(true);
    expect(markdown(editor)).toBe("*ordo amoris* and *ordo amoris*.");
  });

  it("formats only the given match", () => {
    const editor = makeEditor("one two one\n");
    const matches = findInEditor(editor, plain("one"), DEFAULT_FIND_TARGETS);
    toggleMarkOnMatches(editor, [matches[1]!], "bold");
    expect(markdown(editor)).toBe("one two **one**");
  });

  it("formats inside footnotes", () => {
    const editor = makeEditor(
      "See ordo amoris[^1].\n\n[^1]: On ordo amoris and **ordo amoris**.\n"
    );
    const find = () => findInEditor(editor, plain("ordo amoris"), DEFAULT_FIND_TARGETS);
    expect(find()).toHaveLength(3);
    toggleMarkOnMatches(editor, find(), "italic");
    expect(markdown(editor)).toContain("See *ordo amoris*");
    expect(markdown(editor)).toContain("On *ordo amoris* and ***ordo amoris***.");
    toggleMarkOnMatches(editor, find(), "italic");
    expect(markdown(editor)).toContain("See ordo amoris");
    expect(markdown(editor)).toContain("On ordo amoris and **ordo amoris**.");
  });

  it("ignores matches in link addresses", () => {
    const editor = makeEditor("[here](https://x.test) x.test\n");
    const matches = findInEditor(editor, plain("x.test"), ALL_FIND_TARGETS);
    expect(matches).toHaveLength(2);
    toggleMarkOnMatches(editor, matches, "bold");
    expect(markdown(editor)).toBe("[here](https://x.test) **x.test**");
  });
});
