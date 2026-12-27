import { describe, expect, it } from "vitest";
import { footnoteHtml } from "@/components/FootnoteSidenote";
import { markNoteHtml } from "@/lib/editor/noteHighlight";

function marks(html: string) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return [...el.querySelectorAll("mark")].map(
    (mark) => (mark.classList.contains("is-current") ? "*" : "") + mark.textContent
  );
}

describe("markNoteHtml", () => {
  it("marks ranges across tags and tells the current one apart", () => {
    const html = footnoteHtml("The *quick* fox and a fox");
    const ranges = [{ from: 4, to: 13 }, { from: 20, to: 23 }];
    const out = markNoteHtml(html, { length: 23, ranges }, 1);
    expect(marks(out)).toEqual(["quick", " fox", "*fox"]);
    expect(out.replace(/<\/?mark[^>]*>/g, "")).toBe(html);
  });

  it("doesn't count the letters inside rendered math", () => {
    const html = footnoteHtml("Say $x^2$ fox");
    expect(marks(markNoteHtml(html, { length: 8, ranges: [{ from: 5, to: 8 }] }, -1))).toEqual([
      "fox",
    ]);
  });

  it("handles overlapping ranges and text that needs escaping", () => {
    const out = markNoteHtml(
      "<p>a &lt;b&gt; c</p>",
      { length: 7, ranges: [{ from: 2, to: 5 }, { from: 3, to: 7 }] },
      0
    );
    expect(marks(out)).toEqual(["*<", "*b>", " c"]);
    expect(out).toContain("&lt;");
  });

  it("leaves a note alone when it shows other text than was searched", () => {
    const html = "<p>abc</p>";
    expect(markNoteHtml(html, { length: 9, ranges: [{ from: 0, to: 1 }] }, 0)).toBe(html);
  });
});
