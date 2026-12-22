// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/requireUser", () => ({ requireUser: async () => null }));
const safePublicFetch = vi.fn();
vi.mock("@/lib/preview/ssrf", async (original) => ({
  ...(await original<typeof import("@/lib/preview/ssrf")>()),
  safePublicFetch: (...args: unknown[]) => safePublicFetch(...args),
}));

import { GET as linkPreview } from "@/app/api/link-preview/route";
import { GET as reader } from "@/app/api/reader/route";

function page(title: string, status: number) {
  const text = "A paragraph long enough for the reader to keep it. ".repeat(12);
  return new Response(
    `<html><head><title>${title}</title></head><body><article><p>${text}</p></article></body></html>`,
    { status, headers: { "content-type": "text/html" } }
  );
}

afterEach(() => safePublicFetch.mockReset());

describe.each([
  ["link-preview", linkPreview],
  ["reader", reader],
])("/api/%s", (name, GET) => {
  it("does not remember an error page once the site recovers", async () => {
    const request = () =>
      GET(new Request(`http://x/api?url=${encodeURIComponent(`https://example.com/${name}`)}`));
    safePublicFetch.mockResolvedValueOnce(page("Just a moment...", 503));
    expect((await request()).status).toBe(502);
    safePublicFetch.mockResolvedValueOnce(page("Real title", 200));
    const recovered = await request();
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).title).toBe("Real title");
  });
});
