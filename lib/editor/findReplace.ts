/**
 * Find/replace over plain strings. `findReplaceInEditor` runs the same
 * matcher over the essay; the split view runs it over the markdown source.
 */

/** Where Find looks. Every combination is allowed. */
export type FindTargets = {
  /** Paragraphs, lists, quotes, tables, poetry, image captions. */
  body: boolean;
  headings: boolean;
  footnotes: boolean;
  /** Link addresses, in the places chosen above. Link text always counts. */
  links: boolean;
  /** Code spans and code blocks, in the places chosen above. */
  code: boolean;
};

export const DEFAULT_FIND_TARGETS: FindTargets = {
  body: true,
  headings: true,
  footnotes: true,
  links: false,
  code: false,
};

export const ALL_FIND_TARGETS: FindTargets = {
  body: true,
  headings: true,
  footnotes: true,
  links: true,
  code: true,
};

export type FindMatch = {
  from: number;
  to: number;
  text: string;
  /**
   * Doc position of the footnoteRef holding this match. `from`/`to` are then
   * positions in the note's own doc (see findNotes.ts).
   */
  footnotePos?: number;
  /** Same, for the caption of the image at this position. */
  captionPos?: number;
  /**
   * The match is in a link's address, at these offsets of `href`.
   * `from`/`to` cover the link's text.
   */
  link?: { href: string; from: number; to: number };
  /** Regex searches only: the match in context, for `$1` replacements. */
  exec?: RegExpExecArray;
};

export type FindQuery = {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
};

export type FindReplaceOptions = FindQuery & {
  /** `$1`, `$&`, `$<name>` expand when `regex` is on. */
  replacement: string;
};

/**
 * A plain search is about words, not characters: a straight quote typed in
 * the Find box matches the curly one the editor made of it, and a space
 * matches a no-break space. Regex searches are exact.
 */
function literalPattern(query: string): string {
  return query
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/['‘’]/g, "['‘’]")
    .replace(/["“”]/g, '["“”]')
    .replace(/[ \u00a0]/g, "[ \\u00a0]");
}

/** Null for an empty or invalid query (see `regexError`). */
export function buildMatcher({
  query,
  regex,
  caseSensitive,
}: FindQuery): RegExp | null {
  if (!query) return null;
  // `m`: ^ and $ mean lines, as in every editor's find.
  const flags = `gm${caseSensitive ? "" : "i"}`;
  try {
    return new RegExp(regex ? query : literalPattern(query), flags);
  } catch {
    return null;
  }
}

/** What to tell the writer about a pattern that doesn't compile. */
export function regexError({ query, regex }: FindQuery): string | null {
  if (!regex || !query) return null;
  try {
    new RegExp(query, "gm");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid pattern";
  }
}

/** Make text safe to use as a regex query. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Every non-empty match. Empty hits (`\d*`, `a?`) are at every caret and
 * would bury the real ones.
 */
export function execAll(re: RegExp, haystack: string): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(haystack)) !== null) {
    if (m[0].length > 0) {
      found.push(m);
      continue;
    }
    if (m.index >= haystack.length) break;
    re.lastIndex = m.index + 1;
  }
  return found;
}

/** Expand `$1`, `$&`, `$$` and `$<name>` the way String.replace does. */
export function applyReplacement(
  match: RegExpExecArray,
  replacement: string
): string {
  return replacement.replace(
    /\$(?:([$&])|(\d{1,2})|<([^>]*)>)/g,
    (token, symbol?: string, digits?: string, name?: string) => {
      if (symbol === "$") return "$";
      if (symbol === "&") return match[0];
      if (digits) {
        const both = Number(digits);
        if (both > 0 && both < match.length) return match[both] ?? "";
        // `$12` with fewer than 12 groups is `$1` and then a 2.
        const first = Number(digits[0]);
        if (digits.length === 2 && first > 0 && first < match.length) {
          return (match[first] ?? "") + digits[1];
        }
        return token;
      }
      return match.groups ? (match.groups[name ?? ""] ?? "") : token;
    }
  );
}

/**
 * All non-overlapping matches in `haystack`, as offsets from its start
 * (plus `baseFrom`, for doc positions).
 */
export function findMatchesInText(
  haystack: string,
  options: FindQuery,
  baseFrom = 0
): FindMatch[] {
  const re = buildMatcher(options);
  if (!re) return [];
  return execAll(re, haystack).map((m) => ({
    from: baseFrom + m.index,
    to: baseFrom + m.index + m[0].length,
    text: m[0],
  }));
}

/**
 * Replacement text for the single match starting at `from` (regex captures
 * expanded). Null when the pattern no longer matches there.
 */
export function replacementAt(
  haystack: string,
  from: number,
  options: FindReplaceOptions
): { to: number; text: string } | null {
  const re = buildMatcher(options);
  if (!re) return null;
  const sticky = new RegExp(re.source, re.flags.replace("g", "") + "y");
  sticky.lastIndex = from;
  const match = sticky.exec(haystack);
  if (!match || match[0].length === 0) return null;
  return {
    to: from + match[0].length,
    text: options.regex
      ? applyReplacement(match, options.replacement)
      : options.replacement,
  };
}

/** The string after replacing exactly the matches `findMatchesInText` finds. */
export function replaceAllInText(
  haystack: string,
  options: FindReplaceOptions
): string {
  const re = buildMatcher(options);
  if (!re) return haystack;
  let out = "";
  let at = 0;
  for (const m of execAll(re, haystack)) {
    out += haystack.slice(at, m.index);
    out += options.regex
      ? applyReplacement(m, options.replacement)
      : options.replacement;
    at = m.index + m[0].length;
  }
  return out + haystack.slice(at);
}

/** What `compareMatches` needs; also a plain "from here on" position. */
export type MatchPlace = Pick<
  FindMatch,
  "from" | "footnotePos" | "captionPos" | "link"
>;

/** Position of the footnote or image holding this match; null in essay text. */
export function matchHolderPos(match: MatchPlace): number | null {
  return match.footnotePos ?? match.captionPos ?? null;
}

/** Reading order: a note's matches sit where its number is. */
export function compareMatches(a: MatchPlace, b: MatchPlace): number {
  const outerA = matchHolderPos(a);
  const outerB = matchHolderPos(b);
  return (
    (outerA ?? a.from) - (outerB ?? b.from) ||
    (outerA == null ? 0 : a.from) - (outerB == null ? 0 : b.from) ||
    (a.link ? a.link.from + 1 : 0) - (b.link ? b.link.from + 1 : 0)
  );
}

/** Index of the first match at or after `place`, wrapping to the top. */
export function matchIndexFrom(
  matches: readonly FindMatch[],
  place: MatchPlace
): number {
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (compareMatches(matches[mid]!, place) < 0) low = mid + 1;
    else high = mid;
  }
  return low < matches.length ? low : 0;
}
