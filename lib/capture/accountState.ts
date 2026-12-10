import { createClient } from "@/lib/supabase/client";
import { getClientUser } from "@/lib/supabase/currentUser";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { PushbulletCursor } from "@/lib/pushbullet/types";
import type { NtfyCursor } from "@/lib/ntfy/cursor";

export type CaptureState = {
  pushbullet?: PushbulletCursor;
  ntfy?: NtfyCursor;
};

function asStringIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string");
}

function asPushbulletCursor(value: unknown): PushbulletCursor | undefined {
  if (!value || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  const modifiedAfter =
    typeof rec.modifiedAfter === "number" && Number.isFinite(rec.modifiedAfter)
      ? rec.modifiedAfter
      : null;
  return { modifiedAfter, ingested: asStringIds(rec.ingested) };
}

function asNtfyCursor(value: unknown): NtfyCursor | undefined {
  if (!value || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  const since =
    typeof rec.since === "number" && Number.isFinite(rec.since)
      ? rec.since
      : null;
  return { since, ingested: asStringIds(rec.ingested) };
}

export function parseCaptureState(value: unknown): CaptureState {
  if (!value || typeof value !== "object") return {};
  const rec = value as Record<string, unknown>;
  const next: CaptureState = {};
  if ("pushbullet" in rec && rec.pushbullet && typeof rec.pushbullet === "object") {
    next.pushbullet = asPushbulletCursor(rec.pushbullet);
  }
  if ("ntfy" in rec && rec.ntfy && typeof rec.ntfy === "object") {
    next.ntfy = asNtfyCursor(rec.ntfy);
  }
  return next;
}

export function mergeIdLists(a: string[], b: string[], max = 400): string[] {
  const seen = new Set(a);
  for (const id of b) seen.add(id);
  return [...seen].slice(-max);
}

/**
 * Pushbullet and ntfy each read the shared cursor row on every catch-up and
 * usually at the same moment (tab focus, the poll tick). Keep the last row
 * for a short while and share one in-flight read, so a catch-up round costs
 * one `user_settings` read instead of one per integration per step.
 */
const CACHE_MS = 15_000;
let cached: { userId: string; state: CaptureState; at: number } | null = null;
let inflight: { userId: string; promise: Promise<CaptureState> } | null = null;
let writeChain: Promise<void> = Promise.resolve();

/** Test hook: forget the cached row. */
export function resetCaptureStateCache(): void {
  cached = null;
  inflight = null;
  writeChain = Promise.resolve();
}

async function readCaptureState(userId: string): Promise<CaptureState> {
  if (cached && cached.userId === userId && Date.now() - cached.at < CACHE_MS) {
    return cached.state;
  }
  if (inflight && inflight.userId === userId) return inflight.promise;
  const supabase = createClient();
  const promise = (async () => {
    const { data, error } = await supabase
      .from("user_settings")
      .select("capture_state")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    const state = data ? parseCaptureState(data.capture_state) : {};
    cached = { userId, state, at: Date.now() };
    return state;
  })();
  inflight = { userId, promise };
  try {
    return await promise;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

export async function loadAccountCaptureState(): Promise<CaptureState> {
  if (!isSupabaseConfigured()) return {};
  const supabase = createClient();
  const user = await getClientUser(supabase);
  if (!user) return {};
  try {
    return await readCaptureState(user.id);
  } catch {
    return {};
  }
}

/**
 * Merge one integration's cursor into the account row. Skips the write when
 * nothing changed (the usual case: a catch-up that found no new messages),
 * and serializes writes so Pushbullet and ntfy never overwrite each other.
 */
export function saveAccountCaptureState(patch: CaptureState): Promise<void> {
  const run = writeChain.then(async () => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    const user = await getClientUser(supabase);
    if (!user) return;
    const current = await readCaptureState(user.id);
    const next: CaptureState = {
      pushbullet: patch.pushbullet ?? current.pushbullet,
      ntfy: patch.ntfy ?? current.ntfy,
    };
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    const { error } = await supabase.from("user_settings").upsert(
      {
        user_id: user.id,
        capture_state: next,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );
    if (error) throw error;
    cached = { userId: user.id, state: next, at: Date.now() };
  });
  // Keep the chain alive after a failed write.
  writeChain = run.catch(() => {});
  return run;
}
