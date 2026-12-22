/**
 * `Content-Disposition` for a downloaded essay. Header values are Latin-1
 * only, and essay titles routinely carry curly quotes, em dashes or other
 * scripts, so the real name goes in `filename*` (RFC 6266 / 5987) with a
 * plain ASCII `filename` beside it for old clients.
 */
export function attachmentDisposition(
  title: string | undefined,
  extension: string
): string {
  const suffix = `.${extension}`;
  const cleaned = (title ?? "")
    // Lone surrogates would make encodeURIComponent throw.
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim();
  const base = cleaned || "essay";
  const name = base.toLowerCase().endsWith(suffix) ? base : `${base}${suffix}`;
  const stem = name
    .slice(0, -suffix.length)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, "-")
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]+/g, "")
    .replace(/%/g, "")
    .trim();
  const ascii = `${/[a-z0-9]/i.test(stem) ? stem : "essay"}${suffix}`;
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
