/**
 * Find highlights for a footnote's read-only copies. They are rendered HTML,
 * not an editor, so the matches are marked by character offset.
 */

export type NoteHighlight = {
  /** Characters in the note, to check the HTML shows the same text. */
  length: number;
  ranges: readonly { from: number; to: number }[];
};

/** Rendered things that are one symbol in the note, not text to count. */
const ATOMS = ".blogide-inline-math, .blogide-block-math, [data-footnote-ref]";

/** `html` with each range in a `<mark>`; `active` is the current match. */
export function markNoteHtml(
  html: string,
  { length, ranges }: NoteHighlight,
  active: number
): string {
  if (ranges.length === 0 || typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const texts: { node: Text; from: number; to: number }[] = [];
  let at = 0;
  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === 3) {
        const text = child as Text;
        texts.push({ node: text, from: at, to: (at += text.data.length) });
      } else if (child.nodeType === 1 && !(child as Element).matches(ATOMS)) {
        walk(child);
      }
    }
  };
  walk(doc.body);
  // Shown differently than searched: better no highlight than a wrong one.
  if (at !== length) return html;

  for (const { node, from, to } of texts) {
    const inside = ranges
      .map((range, index) => ({ ...range, index }))
      .filter((range) => range.from < to && range.to > from);
    if (inside.length === 0) continue;
    const cuts = new Set([from, to]);
    for (const range of inside) {
      cuts.add(Math.max(from, range.from));
      cuts.add(Math.min(to, range.to));
    }
    const edges = [...cuts].sort((a, b) => a - b);
    const parts = doc.createDocumentFragment();
    for (let i = 1; i < edges.length; i += 1) {
      const start = edges[i - 1]!;
      const end = edges[i]!;
      const text = node.data.slice(start - from, end - from);
      const over = inside.filter((range) => range.from <= start && range.to >= end);
      if (over.length === 0) {
        parts.append(text);
        continue;
      }
      const mark = doc.createElement("mark");
      mark.className = over.some((range) => range.index === active)
        ? "blogide-find-match is-current"
        : "blogide-find-match";
      mark.textContent = text;
      parts.append(mark);
    }
    node.replaceWith(parts);
  }
  return doc.body.innerHTML;
}
