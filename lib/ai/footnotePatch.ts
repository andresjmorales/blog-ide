/**
 * Apply a reply's SEARCH/REPLACE edits to an essay whose footnotes have been
 * renumbered since the reply was written.
 *
 * The editor numbers footnotes by first appearance, so one edit that adds or
 * drops a footnote shifts every later number. The reply's other edits still
 * use the numbers the model saw: their SEARCH no longer matches, or their
 * REPLACE cites whichever note has that number now. So each edit's labels
 * are translated to the essay's current ones by matching up the notes.
 */

import { findPatchRange } from "@/lib/ai/apply";
import { alignLines } from "@/lib/markdown/diff";
import { stripBlogideTrailers } from "@/lib/markdown/essayCitations";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import {
  collectFootnoteDefinitions,
  formatFootnoteDefinition,
} from "@/lib/markdown/pipeline";

/** One footnote: its label and its note text. */
export type NoteRef = { label: string; text: string };

const LABEL_RE = /\[\^([^\]\r\n]+)\]/g;

/**
 * The essay's footnotes in the order the body cites them (one entry per
 * marker, as the editor numbers them), then any definitions nothing cites.
 * Renumbering changes the labels here but not the order.
 */
export function listNoteRefs(markdown: string): NoteRef[] {
  const { body } = stripBlogideTrailers(splitFrontmatter(markdown).body);
  const { bodyLines, definitions } = collectFootnoteDefinitions(body);
  const refs = [...bodyLines.join("\n").matchAll(LABEL_RE)].map(([, label]) => ({
    label,
    text: definitions.get(label)?.content ?? "",
  }));
  const cited = new Set(refs.map((ref) => ref.label));
  for (const [label, { content }] of definitions) {
    if (!cited.has(label)) refs.push({ label, text: content });
  }
  return refs;
}

/** Labels in `before` → the same notes' labels in `after`. */
function matchLabels(before: NoteRef[], after: NoteRef[]): Map<string, string> {
  const labels = new Map<string, string>();
  const pair = (a: number, b: number) => {
    const { label } = before[a];
    if (!labels.has(label)) labels.set(label, after[b].label);
  };

  // Runs of notes only one side has, between the notes both have.
  const runs = [{ gone: [] as number[], added: [] as number[] }];
  const key = (ref: NoteRef) => ref.text;
  for (const step of alignLines(before.map(key), after.map(key))) {
    if (step.type === "context") {
      pair(step.a, step.b);
      runs.push({ gone: [], added: [] });
    } else if (step.type === "remove") {
      runs[runs.length - 1].gone.push(step.a);
    } else {
      runs[runs.length - 1].added.push(step.b);
    }
  }

  // A note with the same text elsewhere was moved.
  const added = runs.flatMap((run) => run.added);
  const moved = new Set<number>();
  for (const run of runs) {
    run.gone = run.gone.filter((a) => {
      const b = added.find(
        (i) => !moved.has(i) && before[a].text !== "" && after[i].text === before[a].text
      );
      if (b === undefined) return true;
      moved.add(b);
      pair(a, b);
      return false;
    });
  }
  // As many gone as added in one place: the same notes, reworded.
  for (const run of runs) {
    const left = run.added.filter((b) => !moved.has(b));
    if (left.length === run.gone.length) run.gone.forEach((a, i) => pair(a, left[i]));
  }
  return labels;
}

/** Labels that `text` defines (`[^2]: …` lines). */
function definedLabels(text: string): string[] {
  return [...collectFootnoteDefinitions(text).definitions.keys()];
}

/** Drop the definitions of `labels` from `text`. */
function withoutDefinitions(text: string, labels: string[]): string {
  const { definitions } = collectFootnoteDefinitions(text);
  const drop = new Set<number>();
  for (const label of labels) {
    const definition = definitions.get(label);
    if (!definition) continue;
    definition.raw.split("\n").forEach((_, i) => drop.add(definition.order + i));
  }
  if (drop.size === 0) return text;
  return text
    .split("\n")
    .filter((_, i) => !drop.has(i))
    .join("\n");
}

/** Add definitions after the essay's last one, or at the end of its body. */
function addDefinitions(markdown: string, added: string[]): string {
  if (added.length === 0) return markdown;
  const lines = markdown.split("\n");
  const { definitions } = collectFootnoteDefinitions(markdown);
  const ends = [...definitions.values()].map(
    (definition) => definition.order + definition.raw.split("\n").length
  );
  if (ends.length > 0) {
    lines.splice(Math.max(...ends), 0, ...added);
    return lines.join("\n");
  }
  const body = stripBlogideTrailers(markdown).body.trimEnd();
  const rest = markdown.slice(body.length).trim();
  return `${[body, added.join("\n"), rest].filter(Boolean).join("\n\n")}\n`;
}

/**
 * Apply one edit, or return null when its passage isn't in the essay.
 *
 * `notes` are the footnotes under the labels the reply uses: `listNoteRefs`
 * of the essay the model saw, then the `notes` returned by each edit applied
 * from the same reply (which adds footnotes the reply itself introduced).
 * `original` is the first of those, to bring back a note that an earlier
 * edit removed and this one cites again (a moved passage). Without `notes`
 * the edit's labels are used as written.
 */
export function applyNotedPatch(input: {
  essay: string;
  search: string;
  replace: string;
  notes?: NoteRef[];
  original?: NoteRef[];
}): { markdown: string; notes?: NoteRef[] } | null {
  const { essay, notes, original = [] } = input;
  const current = notes ? listNoteRefs(essay) : [];
  const labels = matchLabels(notes ?? [], current);
  let highest = Math.max(
    0,
    ...current.map(({ label }) => (/^\d+$/.test(label) ? Number(label) : 0))
  );
  /** Labels given to notes the essay doesn't have (yet, or any more). */
  const fresh = new Map<string, string>();
  const translate = (text: string) =>
    notes
      ? text.replace(LABEL_RE, (_raw, label: string) => {
          let now = labels.get(label);
          if (now === undefined) {
            now = String((highest += 1));
            labels.set(label, now);
            fresh.set(label, now);
          }
          return `[^${now}]`;
        })
      : text;

  const range = findPatchRange(essay, translate(input.search));
  if (!range) return null;
  const replace = translate(input.replace);

  // The edit's own definition of a note takes the place of one elsewhere,
  // like the empty one left when the marker was added by an earlier edit.
  const defined = definedLabels(replace);
  const markdown = addDefinitions(
    withoutDefinitions(essay.slice(0, range.from), defined) +
      replace +
      withoutDefinitions(essay.slice(range.to), defined),
    [...fresh].flatMap(([label, now]) => {
      const text = original.find((note) => note.label === label)?.text;
      return text && !defined.includes(now) ? [formatFootnoteDefinition(now, text)] : [];
    })
  );
  if (!notes) return { markdown };

  const written = new Map([...labels].map(([label, now]) => [now, label]));
  return {
    markdown,
    // A note the reply doesn't know gets no label, so nothing can cite it.
    notes: listNoteRefs(markdown).map(({ label, text }) => ({
      label: written.get(label) ?? "",
      text,
    })),
  };
}
