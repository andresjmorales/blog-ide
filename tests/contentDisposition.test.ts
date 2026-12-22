import { describe, expect, it } from "vitest";
import { attachmentDisposition } from "@/lib/export/contentDisposition";

function savedAs(header: string): string {
  return decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)![1]);
}

describe("attachmentDisposition", () => {
  it.each([
    ["Don’t panic", "Don't panic.docx"],
    ["On craft — a note", "On craft - a note.docx"],
    ["Ensayo en español", "Ensayo en espanol.docx"],
    ["随筆", "essay.docx"],
    ["100% true", "100 true.docx"],
  ])("puts %s in a header browsers accept", (title, ascii) => {
    const value = attachmentDisposition(title, "docx");
    // Headers throws on anything outside Latin-1, which is what used to fail.
    expect(new Headers({ "Content-Disposition": value }).get("Content-Disposition")).toBe(value);
    expect(value).toContain(`filename="${ascii}"`);
    expect(savedAs(value)).toBe(`${title}.docx`);
  });

  it("keeps path and header syntax out of the name", () => {
    const value = attachmentDisposition('a/b"c\r\nX-Evil: 1', "pdf");
    expect(value).not.toMatch(/[\r\n]/);
    expect(savedAs(value)).toBe("a-b-c X-Evil- 1.pdf");
  });

  it("falls back for empty or broken titles and never doubles the extension", () => {
    expect(savedAs(attachmentDisposition("  ", "pdf"))).toBe("essay.pdf");
    expect(savedAs(attachmentDisposition(undefined, "pdf"))).toBe("essay.pdf");
    expect(savedAs(attachmentDisposition("Draft.PDF", "pdf"))).toBe("Draft.PDF");
    expect(savedAs(attachmentDisposition("half \ud83d", "pdf"))).toBe("half.pdf");
  });
});
