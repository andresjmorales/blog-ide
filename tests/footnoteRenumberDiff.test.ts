import { describe, expect, it } from "vitest";
import {
  foldedLineDiff,
  isEmptyDiff,
  renumberSummary,
  reviewLineDiff,
} from "@/lib/markdown/diff";
import { reviewRows } from "@/lib/markdown/wordDiff";

const DIDACHE_BEFORE =
  "The Didache adds: “Let thine alms sweat into thine hands.”[^67] Isaac warns against it.";
const DIDACHE_AFTER =
  "The Didache adds: “Let thine alms sweat into thine hands.”[^76] Isaac warns against it.";
const QUOTE_BEFORE = "> For your part treat all men as worthy of goodness.[^68]";
const QUOTE_AFTER = "> For your part treat all men as worthy of goodness.[^77]";

describe("foldedLineDiff", () => {
  it("lists renumber-only lines apart and leaves real edits alone", () => {
    const before = ["Intro.", DIDACHE_BEFORE, QUOTE_BEFORE, "Old ending."].join("\n");
    const after = ["Intro.", DIDACHE_AFTER, QUOTE_AFTER, "New ending."].join("\n");
    const { lines, renumbers } = foldedLineDiff(before, after);
    expect(lines).toEqual([
      { type: "context", text: "Intro." },
      { type: "context", text: DIDACHE_AFTER },
      { type: "context", text: QUOTE_AFTER },
      { type: "remove", text: "Old ending." },
      { type: "add", text: "New ending." },
    ]);
    expect(renumbers).toEqual([
      { before: DIDACHE_BEFORE, after: DIDACHE_AFTER, labels: [{ from: "67", to: "76" }] },
      { before: QUOTE_BEFORE, after: QUOTE_AFTER, labels: [{ from: "68", to: "77" }] },
    ]);
  });

  it("still shows an edit or an added footnote on a renumbered line", () => {
    const edited = foldedLineDiff("Old words.[^1]", "New words.[^2]");
    expect(edited.renumbers).toEqual([]);
    expect(edited.lines.map((line) => line.type)).toEqual(["remove", "add"]);
    expect(foldedLineDiff("Text.[^1]", "Text.[^1][^2]").renumbers).toEqual([]);
  });

  it("folds references and notes even when paragraphs were added above them", () => {
    const essay = (first: number, lead: string, end: string) =>
      [
        lead,
        `Grace perfects nature.[^${first}] It does not destroy it.`,
        `Glory is the ${end} age.`,
        `[^${first}]: Note one.\n[^${first + 1}]: Note two.`,
      ].join("\n\n");
    const { lines, renumbers } = foldedLineDiff(
      essay(1, "Start.", "last"),
      essay(3, "New opening.\n\nAnother paragraph.\n\nStart.", "final")
    );
    expect(renumbers).toHaveLength(3);
    expect(lines.filter((line) => line.type !== "context" && line.text)).toEqual([
      { type: "add", text: "New opening." },
      { type: "add", text: "Another paragraph." },
      { type: "remove", text: "Glory is the last age." },
      { type: "add", text: "Glory is the final age." },
    ]);
  });

  it("keeps a reference that now cites a different note as a real edit", () => {
    const notes = "\n\n[^1]: Aquinas.\n[^2]: Pope.";
    const { lines, renumbers } = foldedLineDiff(
      `Claim one.[^1]\n\nClaim two.[^2]${notes}`,
      `Claim one.[^2]\n\nClaim two.[^2]${notes}`
    );
    expect(renumbers).toEqual([]);
    expect(lines.filter((line) => line.type !== "context")).toEqual([
      { type: "remove", text: "Claim one.[^1]" },
      { type: "add", text: "Claim one.[^2]" },
    ]);
  });

  it("shows the rewording of a note that was also renumbered, not its reference", () => {
    const { lines, renumbers } = foldedLineDiff(
      "Claim.[^1]\n\n[^1]: Aquinas, q. 31.",
      "New.[^1]\n\nClaim.[^2]\n\n[^1]: Pope.\n[^2]: Aquinas, q. 32."
    );
    expect(renumbers.map((row) => row.after)).toEqual(["Claim.[^2]"]);
    expect(lines.filter((line) => line.type !== "context").map((line) => line.text)).toEqual(
      expect.arrayContaining(["[^1]: Aquinas, q. 31.", "[^2]: Aquinas, q. 32."])
    );
  });

  it("does not drag the paragraphs around a renumber into view", () => {
    const filler = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
    const before = `Old start.\n\n${filler}\n\n${DIDACHE_BEFORE}\n\nAfterwards.`;
    const after = `New start.\n\n${filler}\n\n${DIDACHE_AFTER}\n\nAfterwards.`;
    const { lines, renumbers } = foldedLineDiff(before, after);
    expect(renumbers).toHaveLength(1);
    expect(reviewRows(lines)).toEqual([
      {
        type: "change",
        segments: [
          { type: "remove", text: "Old" },
          { type: "add", text: "New" },
          { type: "same", text: " start." },
        ],
      },
      { type: "context", text: "Paragraph 0." },
    ]);
  });

  it("still reports a diff that is nothing but renumbers", () => {
    const diff = reviewLineDiff(DIDACHE_BEFORE, DIDACHE_AFTER);
    expect(diff.lines).toEqual([]);
    expect(isEmptyDiff(diff)).toBe(false);
    expect(isEmptyDiff(reviewLineDiff("Same.", "Same."))).toBe(true);
  });
});

describe("renumberSummary", () => {
  const renumber = (from: string, to: string) => ({
    before: "",
    after: "",
    labels: [{ from, to }],
  });

  it("counts a reference and its note once, and shortens the range", () => {
    expect(
      renumberSummary([renumber("1", "3"), renumber("2", "4"), renumber("3", "5"), renumber("1", "3")])
    ).toEqual({ count: "3 footnotes renumbered", range: "[^1] → [^3] … [^3] → [^5]" });
    expect(renumberSummary([renumber("1", "3")])).toEqual({
      count: "1 footnote renumbered",
      range: "[^1] → [^3]",
    });
  });
});
