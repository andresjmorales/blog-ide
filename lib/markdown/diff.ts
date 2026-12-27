/**
 * Line-oriented unified diff (LCS) for review / history / GitHub views.
 * Not Myers: shared head and tail are trimmed first, and very large changed
 * middles fall back to remove + add so a long essay can't hang the tab.
 */

export type DiffLine = {
  type: "context" | "add" | "remove";
  text: string;
};

/** Past this many LCS cells, the changed middle is shown as remove + add. */
const MAX_LCS_CELLS = 4_000_000;

/** One aligned step: a kept pair, or a line only one side has. */
export type LineStep =
  | { type: "context"; a: number; b: number }
  | { type: "remove"; a: number }
  | { type: "add"; b: number };

/** Align two files by line. Lines match when their keys are equal. */
export function alignLines(a: string[], b: string[]): LineStep[] {
  // Shared head / tail never need the LCS table (most edits are local).
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const steps: LineStep[] = [];
  for (let k = 0; k < start; k += 1) steps.push({ type: "context", a: k, b: k });

  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_LCS_CELLS) {
    for (let k = start; k < endA; k += 1) steps.push({ type: "remove", a: k });
    for (let k = start; k < endB; k += 1) steps.push({ type: "add", b: k });
  } else {
    // Flat typed array: far lighter than number[][] for long essays.
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          a[start + i] === b[start + j]
            ? dp[(i + 1) * width + j + 1] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        steps.push({ type: "context", a: start + i, b: start + j });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        steps.push({ type: "remove", a: start + i });
        i += 1;
      } else {
        steps.push({ type: "add", b: start + j });
        j += 1;
      }
    }
    while (i < n) steps.push({ type: "remove", a: start + i++ });
    while (j < m) steps.push({ type: "add", b: start + j++ });
  }

  for (let k = 0; endA + k < a.length; k += 1) {
    steps.push({ type: "context", a: endA + k, b: endB + k });
  }
  return steps;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

export function unifiedLineDiff(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  return alignLines(a, b).map((step) =>
    step.type === "add"
      ? { type: "add", text: b[step.b] }
      : { type: step.type, text: a[step.a] }
  );
}

/** Collapse pure-context runs so the panel stays readable. */
export function compactDiff(lines: DiffLine[], context = 2): DiffLine[] {
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.type === "context") return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k += 1
    ) {
      keep.add(k);
    }
  });

  const out: DiffLine[] = [];
  let last = -2;
  for (const index of [...keep].sort((x, y) => x - y)) {
    if (last !== -2 && index > last + 1) {
      out.push({ type: "context", text: "…" });
    }
    out.push(lines[index]);
    last = index;
  }
  return out;
}

/** A footnote label that changed between the two sides of a line. */
export type FootnoteRelabel = { from: string; to: string };

/** A line whose only change is its footnote labels. */
export type FootnoteRenumber = {
  before: string;
  after: string;
  labels: FootnoteRelabel[];
};

/** A diff with its footnote-renumber-only lines taken out and listed apart. */
export type FoldedDiff = {
  lines: DiffLine[];
  renumbers: FootnoteRenumber[];
};

const FOOTNOTE_LABEL = /\[\^([^\]\s]+)\]/g;

const withoutLabels = (line: string) => line.replace(FOOTNOTE_LABEL, "[^]");

/** Labels that differ between two lines that are otherwise the same text. */
function relabels(before: string, after: string): FootnoteRelabel[] {
  const to = [...after.matchAll(FOOTNOTE_LABEL)].map((m) => m[1]);
  return [...before.matchAll(FOOTNOTE_LABEL)]
    .map((m, index) => ({ from: m[1], to: to[index] }))
    .filter((label) => label.from !== label.to);
}

/**
 * "9 footnotes renumbered" plus the first and last relabel, for one folded
 * row. Counts footnotes, not lines: a reference and its note are one change.
 */
export function renumberSummary(renumbers: FootnoteRenumber[]): {
  count: string;
  range: string;
} {
  const labels = new Map<string, FootnoteRelabel>();
  for (const { labels: changed } of renumbers) {
    for (const label of changed) labels.set(`${label.from} ${label.to}`, label);
  }
  const all = [...labels.values()];
  const show = ({ from, to }: FootnoteRelabel) => `[^${from}] → [^${to}]`;
  const range =
    all.length > 2
      ? `${show(all[0])} … ${show(all[all.length - 1])}`
      : all.map(show).join(", ");
  return {
    count: `${all.length} footnote${all.length === 1 ? "" : "s"} renumbered`,
    range,
  };
}

/** Each `[^label]: …` note's text (numbers inside it aside), by label. */
function noteTexts(lines: string[]): Map<string, string> {
  const notes = new Map<string, string>();
  let label: string | null = null;
  for (const line of lines) {
    const start = /^\[\^([^\]\s]+)\]:(.*)$/.exec(line);
    if (start) {
      label = start[1];
      notes.set(label, withoutLabels(start[2]).trim());
    } else if (label != null && /^(\t| {2,})\S/.test(line)) {
      // A longer note carries on in indented lines.
      notes.set(label, `${notes.get(label)}\n${withoutLabels(line).trim()}`);
    } else if (line.trim()) {
      label = null;
    }
  }
  return notes;
}

/**
 * True when a changed number means the reference now cites another note, not
 * that its own note was renumbered: the two notes read differently, and one
 * of them is still in the other version. (A note that was both renumbered
 * and reworded is in neither, so its reference still counts as a renumber;
 * the rewording shows on the note itself.)
 */
function citesAnotherNote(
  { from, to }: FootnoteRelabel,
  before: Map<string, string>,
  after: Map<string, string>
): boolean {
  const was = before.get(from);
  const now = after.get(to);
  if (was === now) return false;
  return (
    (was != null && [...after.values()].includes(was)) ||
    (now != null && [...before.values()].includes(now))
  );
}

/**
 * Line diff that ignores footnote numbers and lists the renumbered lines
 * apart, so views can fold them all into one row. Aligning without the
 * numbers matters: one new footnote shifts every later one, and comparing
 * those lines as written leaves only blank lines to line the files up by.
 * A renumbered line stays in `lines` as plain context. A line whose number
 * changed because it now cites a different note is a real edit and stays one.
 */
export function foldedLineDiff(before: string, after: string): FoldedDiff {
  const a = splitLines(before);
  const b = splitLines(after);
  const notesBefore = noteTexts(a);
  const notesAfter = noteTexts(b);
  const lines: DiffLine[] = [];
  const renumbers: FootnoteRenumber[] = [];
  for (const step of alignLines(a.map(withoutLabels), b.map(withoutLabels))) {
    if (step.type === "remove") lines.push({ type: "remove", text: a[step.a] });
    else if (step.type === "add") lines.push({ type: "add", text: b[step.b] });
    else {
      const [from, to] = [a[step.a], b[step.b]];
      const labels = from === to ? [] : relabels(from, to);
      if (labels.some((label) => citesAnotherNote(label, notesBefore, notesAfter))) {
        lines.push({ type: "remove", text: from }, { type: "add", text: to });
        continue;
      }
      if (labels.length > 0) renumbers.push({ before: from, after: to, labels });
      lines.push({ type: "context", text: to });
    }
  }
  return { lines, renumbers };
}

export const EMPTY_DIFF: FoldedDiff = { lines: [], renumbers: [] };

/** Folded, compacted line diff: what LineDiffRows shows. */
export function reviewLineDiff(
  before: string,
  after: string,
  context = 3
): FoldedDiff {
  const { lines, renumbers } = foldedLineDiff(before, after);
  return { lines: compactDiff(lines, context), renumbers };
}

export function isEmptyDiff(diff: FoldedDiff): boolean {
  return diff.lines.length === 0 && diff.renumbers.length === 0;
}
