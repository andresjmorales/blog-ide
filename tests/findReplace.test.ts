import { describe, expect, it } from "vitest";
import {
  applyReplacement,
  findMatchesInText,
  regexError,
  replaceAllInText,
} from "@/lib/editor/findReplace";

describe("findReplace", () => {
  it("finds literal matches case-insensitively by default", () => {
    const matches = findMatchesInText("Foo foo FOO", {
      query: "foo",
      regex: false,
      caseSensitive: false,
    });
    expect(matches).toHaveLength(3);
  });

  it("supports regex capture-group replacements", () => {
    expect(
      replaceAllInText("See 12-14 and 3-4.", {
        query: "(\\d+)-(\\d+)",
        replacement: "$1–$2",
        regex: true,
        caseSensitive: true,
      })
    ).toBe("See 12–14 and 3–4.");
  });

  it("expands $& and $$ in replacements", () => {
    const match = /(\d+)-(\d+)/.exec("12-14");
    expect(match).toBeTruthy();
    expect(applyReplacement(match!, "[$&] $$ $1")).toBe("[12-14] $ 12");
  });

  it("returns empty for invalid regex", () => {
    expect(
      findMatchesInText("abc", {
        query: "(",
        regex: true,
        caseSensitive: true,
      })
    ).toEqual([]);
  });

  it("skips zero-length regex matches like \\d*", () => {
    const matches = findMatchesInText("ab 12 c 3", {
      query: "\\d*",
      regex: true,
      caseSensitive: true,
    });
    expect(matches.map((match) => match.text)).toEqual(["12", "3"]);
  });

  it("replaces exactly the matches it finds", () => {
    const options = {
      query: "\\d*",
      replacement: "#",
      regex: true,
      caseSensitive: true,
    };
    expect(replaceAllInText("ab 12 c 3", options)).toBe("ab # c #");
  });

  it("expands named groups, and $12 with one group as $1 then 2", () => {
    const options = { regex: true, caseSensitive: true };
    expect(
      replaceAllInText("2024-05", {
        ...options,
        query: "(?<y>\\d+)-(?<m>\\d+)",
        replacement: "$<m>/$<y>",
      })
    ).toBe("05/2024");
    expect(
      replaceAllInText("a", { ...options, query: "(a)", replacement: "$12 $9" })
    ).toBe("a2 $9");
  });

  it("explains a pattern that doesn't compile", () => {
    expect(regexError({ query: "(", regex: true, caseSensitive: true })).toMatch(/regular expression/i);
    expect(regexError({ query: "(", regex: false, caseSensitive: true })).toBeNull();
  });
});
