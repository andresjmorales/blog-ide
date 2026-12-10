import type { SupabaseClient, User } from "@supabase/supabase-js";

/**
 * The signed-in user in the browser, without a network round trip.
 *
 * `auth.getUser()` always calls Supabase Auth (`GET /auth/v1/user`) to
 * re-validate the JWT. Client code only needs the user id to scope queries;
 * row-level security re-checks the token on every request anyway, so the
 * locally stored session is enough here. `getSession()` still refreshes an
 * expired access token when it has to.
 *
 * Server code must keep using `auth.getUser()` (see `lib/supabase/requireUser`).
 */
export async function getClientUser(
  supabase: SupabaseClient
): Promise<User | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user ?? null;
}
