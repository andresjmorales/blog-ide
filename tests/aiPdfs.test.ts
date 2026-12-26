import { describe, expect, it, vi } from "vitest";
import { bytesToBase64, ChatPdfError, chatPdfPart, MAX_INLINE_PDF_BYTES } from "@/lib/ai/pdfs";

const pdfBytes = new TextEncoder().encode("%PDF-1.7 hello");
const entry = { id: "p1", kind: "pdf" as const, name: "Smith 2020.pdf" };

describe("Library PDFs for the chat", () => {
  it("sends an https PDF by link when the provider can fetch it", async () => {
    const fetchImpl = vi.fn();
    const part = await chatPdfPart(
      entry,
      { preferUrl: true },
      { resolve: async () => "https://store.example/p1.pdf?token=t", fetchImpl }
    );
    expect(part).toEqual({
      type: "document",
      source: "url",
      url: "https://store.example/p1.pdf?token=t",
      title: "Smith 2020.pdf",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads the file and sends it inline otherwise", async () => {
    const fetchImpl = vi.fn(async () => new Response(pdfBytes));
    const part = await chatPdfPart(
      { ...entry, id: "p2" },
      { preferUrl: false },
      { resolve: async () => "https://store.example/p2.pdf", fetchImpl }
    );
    expect(part).toEqual({
      type: "document",
      source: "base64",
      mediaType: "application/pdf",
      data: bytesToBase64(pdfBytes),
      title: "Smith 2020.pdf",
    });
    // A follow-up uses the copy already read.
    await chatPdfPart(
      { ...entry, id: "p2" },
      { preferUrl: false },
      { resolve: async () => "https://store.example/p2.pdf", fetchImpl }
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("sends a session-only PDF inline even with Anthropic", async () => {
    const fetchImpl = vi.fn(async () => new Response(pdfBytes));
    const part = await chatPdfPart(
      entry,
      { preferUrl: true },
      { resolve: async () => "blob:http://localhost/abc", fetchImpl }
    );
    expect(part.source).toBe("base64");
  });

  it("refuses files that are too large or aren't PDFs", async () => {
    const resolve = async () => "https://store.example/big.pdf";
    await expect(
      chatPdfPart({ ...entry, byteSize: MAX_INLINE_PDF_BYTES + 1 }, { preferUrl: false }, { resolve })
    ).rejects.toBeInstanceOf(ChatPdfError);
    await expect(
      chatPdfPart(
        { ...entry, id: "html" },
        { preferUrl: false },
        {
          resolve: async () => "https://store.example/page.pdf",
          fetchImpl: async () => new Response("<html>"),
        }
      )
    ).rejects.toThrow("isn't a PDF");
    await expect(
      chatPdfPart(entry, { preferUrl: false }, { resolve: async () => null })
    ).rejects.toThrow("Couldn't find");
  });

  it("encodes large files without overflowing the call stack", () => {
    const bytes = new Uint8Array(200_000).fill(65);
    expect(atob(bytesToBase64(bytes))).toHaveLength(200_000);
  });
});
