/**
 * "Open this essay and find this text", from search to the editor. The
 * essay may still be loading, so the request waits for its editor.
 */
type FindRequest = { nodeId: string; query: string; at: number };

/** An essay that never opens (offline, deleted) must not act much later. */
const EXPIRES_MS = 15_000;

let pending: FindRequest | null = null;
const listeners = new Set<() => void>();

export function requestEssayFind(nodeId: string, query: string): void {
  pending = { nodeId, query, at: Date.now() };
  for (const listener of listeners) listener();
}

/** The waiting query for this essay, handed out once. */
export function takeEssayFind(nodeId: string): string | null {
  if (!pending || pending.nodeId !== nodeId) return null;
  const { query, at } = pending;
  pending = null;
  return Date.now() - at < EXPIRES_MS ? query : null;
}

export function subscribeEssayFind(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
