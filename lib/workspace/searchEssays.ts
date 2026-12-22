import { listLocalDocs } from "@/lib/db/indexed";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import { WORKSPACE_READ_TIMEOUT_MS, requestTimeoutSignal } from "@/lib/net/timeout";
import { createClient } from "@/lib/supabase/client";
import { getTrashNode, isInTrash } from "@/lib/workspace/tree";
import { listAllDocumentBodies } from "@/lib/workspace/api";
import type { WorkspaceNode } from "@/lib/workspace/types";

/** Shorter text matches nearly every essay. */
export const MIN_TEXT_QUERY = 2;

export type Excerpt = { before: string; match: string; after: string };
export type TextHit = { nodeId: string; hits: number; excerpt: Excerpt };

/**
 * How well a name fits what was typed; 0 is best, null is no match.
 * Start of the name, start of a word, anywhere, then letters in order
 * ("gdn" finds "garden").
 */
export function nameRank(name: string, query: string): number | null {
  const text = name.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const at = text.indexOf(needle);
  if (at === 0) return 0;
  if (at > 0) return /[\p{L}\p{N}]/u.test(text[at - 1]) ? 2 : 1;
  let from = 0;
  for (const char of needle) {
    if (/\s/.test(char)) continue;
    const next = text.indexOf(char, from);
    if (next < 0) return null;
    from = next + 1;
  }
  return 3;
}

/** Case and curly quotes don't matter. Same length as the input. */
function fold(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

/** Characters search ignores, so formatting doesn't split a phrase. */
const FORMATTING = /[*_`~\\]/g;

/** Markdown as prose, for one line of context. */
function readable(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]^]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\^[^\]]+\]:?/g, "")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(FORMATTING, "")
    .replace(/\s+/g, " ")
    .trim();
}

const AROUND = 48;

/** The first match with a little text on each side. */
export function excerptAround(markdown: string, query: string): Excerpt | null {
  const needle = fold(query.trim()).replace(FORMATTING, "");
  if (!needle) return null;
  // Prefer clean prose; fall back when the match is in a link or the markup.
  const raw = markdown.replace(FORMATTING, "").replace(/\s+/g, " ");
  for (const text of [readable(markdown), raw]) {
    const at = fold(text).indexOf(needle);
    if (at < 0) continue;
    const start = Math.max(0, at - AROUND);
    const end = Math.min(text.length, at + needle.length + AROUND);
    return {
      // Don't start in the middle of a word.
      before: start > 0 ? `…${text.slice(start, at).replace(/^\S*\s/, "")}` : text.slice(0, at),
      match: text.slice(at, at + needle.length),
      after: text.slice(at + needle.length, end) + (end < text.length ? "…" : ""),
    };
  }
  return null;
}

export function countHits(markdown: string, query: string): number {
  const plain = (text: string) => fold(text).replace(FORMATTING, "");
  return plain(markdown).split(plain(query.trim())).length - 1;
}

function localHit(nodeId: string, markdown: string, query: string): TextHit | null {
  const { body } = splitFrontmatter(markdown);
  const excerpt = excerptAround(body, query);
  return excerpt ? { nodeId, hits: countHits(body, query), excerpt } : null;
}

/**
 * Text search over every essay outside Trash. The server searches what it
 * can read; this browser searches unsynced drafts (whose cloud copy is old),
 * unlocked vault essays, and, when offline, everything stored here.
 */
export async function searchEssayText(
  query: string,
  options: { nodes: WorkspaceNode[]; vaultIds: Set<string>; vaultUnlocked: boolean }
): Promise<{ hits: TextHit[]; offline: boolean }> {
  const { nodes, vaultIds, vaultUnlocked } = options;
  const trashId = getTrashNode(nodes)?.id ?? null;
  const searchable = new Map(
    nodes
      .filter((n) => n.kind === "document" && !isInTrash(n.id, nodes, trashId))
      .filter((n) => vaultUnlocked || !vaultIds.has(n.id))
      .map((n) => [n.id, n])
  );
  const found = new Map<string, TextHit>();

  const local = await listLocalDocs().catch(() => []);
  const remote = createClient()
    .rpc("search_documents", { p_query: query.trim() })
    .abortSignal(requestTimeoutSignal(WORKSPACE_READ_TIMEOUT_MS))
    .then(({ data, error }) => (error ? null : (data as { node_id: string; hits: number; excerpt: string }[])));
  const vault = vaultUnlocked
    ? listAllDocumentBodies([...vaultIds].filter((id) => searchable.has(id))).catch(
        () => new Map<string, string>()
      )
    : Promise.resolve(new Map<string, string>());
  const [rows, vaultBodies] = await Promise.all([
    Promise.resolve(remote).catch(() => null),
    vault,
  ]);

  for (const row of rows ?? []) {
    if (!searchable.has(row.node_id)) continue;
    const excerpt = excerptAround(row.excerpt, query);
    if (excerpt) found.set(row.node_id, { nodeId: row.node_id, hits: row.hits, excerpt });
  }
  for (const [nodeId, markdown] of vaultBodies) {
    const hit = localHit(nodeId, markdown, query);
    if (hit) found.set(nodeId, hit);
  }
  for (const doc of local) {
    if (!searchable.has(doc.nodeId) || (rows && !doc.dirty)) continue;
    const hit = localHit(doc.nodeId, doc.markdown, query);
    if (hit) found.set(doc.nodeId, hit);
    else found.delete(doc.nodeId);
  }

  const recency = (hit: TextHit) => searchable.get(hit.nodeId)?.updated_at ?? "";
  return {
    hits: [...found.values()].sort((a, b) => recency(b).localeCompare(recency(a))),
    offline: rows == null,
  };
}
