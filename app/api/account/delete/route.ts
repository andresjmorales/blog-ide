import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { deleteAccount, DeleteAccountError } from "@/lib/account/deleteAccount";
import { checkRateLimit, hitRateLimit } from "@/lib/rateLimit";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSessionUser } from "@/lib/supabase/requireUser";

export const runtime = "nodejs";
export const maxDuration = 60;

const PASSWORD_TRIES = 5;
const PASSWORD_WINDOW_MS = 15 * 60 * 1000;

/** Permanently delete the signed-in account. Asks for the password again. */
export async function POST(request: Request) {
  const auth = await requireSessionUser();
  if ("response" in auth) return auth.response;
  const { user } = auth;

  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = body?.password;
  if (typeof password !== "string" || !password || !user.email) {
    return NextResponse.json({ error: "Enter your password." }, { status: 400 });
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json(
      { error: "This server can't delete accounts: SUPABASE_SERVICE_ROLE_KEY is not set." },
      { status: 500 }
    );
  }

  const limitKey = `delete-account:${user.id}`;
  const limit = checkRateLimit(limitKey, PASSWORD_TRIES, PASSWORD_WINDOW_MS);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many tries. Wait a few minutes." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
    );
  }
  // A throwaway client, so the check doesn't replace the session cookie.
  const check = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
  const { data, error } = await check.auth.signInWithPassword({ email: user.email, password });
  if (error || data.user?.id !== user.id) {
    if (error && error.code !== "invalid_credentials") {
      return NextResponse.json(
        { error: "Could not check your password. Try again." },
        { status: 502 }
      );
    }
    hitRateLimit(limitKey, PASSWORD_WINDOW_MS);
    return NextResponse.json({ error: "That password is not right." }, { status: 403 });
  }

  try {
    await deleteAccount(createAdminClient(), user.id);
  } catch (err) {
    const message =
      err instanceof DeleteAccountError ? err.message : "Could not delete the account. Try again.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
