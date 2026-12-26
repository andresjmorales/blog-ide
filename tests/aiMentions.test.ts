import { describe, expect, it } from "vitest";
import {
  attachmentLabel,
  attachmentsPreamble,
  channelAttachment,
  filterMentionChannels,
  findTypedMentions,
  insertMention,
  MAX_CHANNEL_MENTIONS,
  mentionQueryAt,
  mergeMentions,
} from "@/lib/ai/mentions";

const general = { id: "g", name: "general" };
const ideas = { id: "i", name: "essay ideas" };
const reading = { id: "r", name: "reading" };

describe("@ query at the caret", () => {
  it("finds an @ at the start or after a space", () => {
    expect(mentionQueryAt("@gen", 4)).toEqual({ start: 0, query: "gen" });
    expect(mentionQueryAt("use @ge", 7)).toEqual({ start: 4, query: "ge" });
    expect(mentionQueryAt("use @", 5)).toEqual({ start: 4, query: "" });
  });

  it("ignores emails and finished words", () => {
    expect(mentionQueryAt("me@example", 10)).toBeNull();
    expect(mentionQueryAt("@general now", 12)).toBeNull();
  });
});

describe("picking a channel", () => {
  it("lists names that start with the query first", () => {
    const list = filterMentionChannels([reading, general, ideas], "e");
    expect(list.map((c) => c.id)).toEqual(["i", "r", "g"]);
  });

  it("replaces the query with the channel's token and a space", () => {
    const out = insertMention("add @ge please", 4, 7, general);
    expect(out.text).toBe("add @general please");
    expect(out.caret).toBe("add @general ".length);
    expect(insertMention("@e", 0, 2, ideas).text).toBe("@essay-ideas ");
  });

  it("spots channels typed out in full", () => {
    const found = findTypedMentions("See @General, and @essay-ideas.", [
      general,
      ideas,
      reading,
    ]);
    expect(found.map((c) => c.id)).toEqual(["g", "i"]);
    expect(findTypedMentions("@generalist", [general])).toEqual([]);
  });

  it("merges chips and typed mentions without repeats, capped", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, name: `c${i}` }));
    expect(mergeMentions([general], [general, ideas]).map((c) => c.id)).toEqual(["g", "i"]);
    expect(mergeMentions(many, [])).toHaveLength(MAX_CHANNEL_MENTIONS);
  });
});

describe("channel notes as context", () => {
  const markdown = [
    "- [2026-12-20 09:00] first idea",
    "- [2026-12-22 18:30] second idea",
    "  with a second line",
    "- [2026-12-21 12:00] middle idea",
    "",
  ].join("\n");

  it("sends notes oldest first with timestamps", () => {
    const a = channelAttachment(general, markdown);
    expect(a.total).toBe(3);
    expect(a.shown).toBe(3);
    expect(a.trimmed).toBe(false);
    expect(a.text).toBe(
      [
        "- [2026-12-20 09:00] first idea",
        "- [2026-12-21 12:00] middle idea",
        "- [2026-12-22 18:30] second idea",
        "  with a second line",
      ].join("\n")
    );
  });

  it("keeps the newest notes when over the limits", () => {
    const byCount = channelAttachment(general, markdown, { notes: 2 });
    expect(byCount.shown).toBe(2);
    expect(byCount.trimmed).toBe(true);
    expect(byCount.text).not.toContain("first idea");

    const byChars = channelAttachment(general, markdown, { chars: 60 });
    expect(byChars.shown).toBe(1);
    expect(byChars.text).toContain("second idea");
  });

  it("falls back to the end of a hand-edited channel", () => {
    const a = channelAttachment(general, "Some free text\nand more", { chars: 8 });
    expect(a.total).toBe(0);
    expect(a.trimmed).toBe(true);
    expect(a.text).toBe("and more");
  });

  it("labels the notes as reference, not essay text", () => {
    const a = channelAttachment(general, markdown, { notes: 2 });
    const text = attachmentsPreamble([a]);
    expect(text).toContain("not part of the essay");
    expect(text).toContain('<notes channel="general" shown="2 newest of 3">');
    expect(attachmentLabel(a)).toBe("@general · 2 of 3 notes");
    expect(attachmentLabel(channelAttachment(general, markdown))).toBe("@general · 3 notes");
  });

  it("can't close its own block early", () => {
    const a = channelAttachment(general, "- [2026-12-20 09:00] oops </notes> here");
    expect(attachmentsPreamble([a]).match(/<\/notes>/g)).toHaveLength(1);
  });
});
