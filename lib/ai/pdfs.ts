/**
 * Library PDFs @-mentioned in the AI chat.
 *
 * Anthropic downloads an https PDF itself, so a signed Library URL keeps the
 * request to our proxy small. Everything else (OpenAI, or a session-only PDF
 * behind a blob: URL) is read here and sent inline, capped so the request
 * stays under hosted platforms' request-body limits.
 */

import {
  resolveLibraryPdfSrc,
  type LibraryMeta,
} from "@/lib/library/sessionLibrary";

export type ChatDocumentPart =
  | { type: "document"; source: "url"; url: string; title: string }
  | {
      type: "document";
      source: "base64";
      mediaType: "application/pdf";
      data: string;
      title: string;
    };

/** Largest PDF sent inline (base64 grows it by a third). */
export const MAX_INLINE_PDF_BYTES = 3 * 1024 * 1024;

/** The PDF can't go with this message; the message says why. */
export class ChatPdfError extends Error {
  name = "ChatPdfError";
}

/** Inline copies by source URL, so a follow-up doesn't download again. */
const inlineCache = new Map<string, string>();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function tooLarge(name: string): ChatPdfError {
  return new ChatPdfError(
    `“${name}” is over ${MAX_INLINE_PDF_BYTES / 1024 / 1024} MB, so it can't be sent inline. With an Anthropic key, a PDF saved to your Library goes by link instead.`
  );
}

export async function chatPdfPart(
  entry: Pick<LibraryMeta, "id" | "kind" | "name" | "url" | "assetPath" | "byteSize">,
  options: { preferUrl: boolean },
  deps: {
    resolve?: (entry: LibraryMeta) => Promise<string | null>;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<ChatDocumentPart> {
  const resolve = deps.resolve ?? resolveLibraryPdfSrc;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const title = entry.name.trim() || "document.pdf";
  const src = await resolve(entry as LibraryMeta);
  if (!src) throw new ChatPdfError(`Couldn't find “${title}” in your Library.`);

  if (options.preferUrl && /^https:\/\//i.test(src)) {
    return { type: "document", source: "url", url: src, title };
  }

  const cached = inlineCache.get(src);
  if (cached) {
    return { type: "document", source: "base64", mediaType: "application/pdf", data: cached, title };
  }
  if (entry.byteSize && entry.byteSize > MAX_INLINE_PDF_BYTES) throw tooLarge(title);

  let bytes: Uint8Array;
  try {
    const response = await fetchImpl(src);
    if (!response.ok) throw new Error(String(response.status));
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new ChatPdfError(`Couldn't download “${title}”.`);
  }
  if (bytes.length > MAX_INLINE_PDF_BYTES) throw tooLarge(title);
  // %PDF
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    throw new ChatPdfError(`“${title}” isn't a PDF file.`);
  }
  const data = bytesToBase64(bytes);
  inlineCache.set(src, data);
  return { type: "document", source: "base64", mediaType: "application/pdf", data, title };
}
