import { NextResponse } from "next/server";
import {
  FREE_QUOTA_BYTES,
  SELF_HOST_QUOTA_BYTES,
} from "@/lib/billing/plans";
import { isHostedDeployment, requiresBetaCode } from "@/lib/hosted";
import {
  BETA_GUESS_LIMIT,
  BETA_GUESS_WINDOW_MS,
  checkRateLimit,
  clientIpFromRequest,
  hitRateLimit,
} from "@/lib/rateLimit";
import { isShareToken } from "@/lib/sharing/invite";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Signup. Signup codes only when `requiresBetaCode()` (NEXT_PUBLIC_BETA_ONLY=true).
 * Self-host (not hosted) gets a large quota; hosted gets the free-tier default.
 * Failed beta guesses are rate-limited per client IP (best-effort in-memory).
 */
export async function POST(request: Request) {
  let body: {
    email?: string;
    password?: string;
    betaCode?: string;
    inviteToken?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const email = body.email?.trim().toLowerCase();
  const password = body.password;
  const betaCode = body.betaCode?.trim();
  const inviteToken = isShareToken(body.inviteToken) ? body.inviteToken : null;
  const hosted = isHostedDeployment();
  // An essay share invite (token + matching email) stands in for a signup code.
  const useInvite = requiresBetaCode() && !betaCode && inviteToken !== null;
  const betaRequired = requiresBetaCode() && !useInvite;

  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }
  if (betaRequired && !betaCode) {
    return NextResponse.json(
      { error: "Email, password, and signup code are required." },
      { status: 400 }
    );
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "Password must be at least 8 characters." },
      { status: 400 }
    );
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("signup: SUPABASE_SERVICE_ROLE_KEY is not set");
    return NextResponse.json(
      {
        error:
          "Server is missing SUPABASE_SERVICE_ROLE_KEY. Add the Secret (or legacy service_role) key in Vercel env vars and redeploy.",
      },
      { status: 500 }
    );
  }

  const admin = createAdminClient();
  const guessKey = betaRequired || useInvite
    ? `beta-guess:${clientIpFromRequest(request)}`
    : null;

  if (guessKey) {
    const limited = checkRateLimit(
      guessKey,
      BETA_GUESS_LIMIT,
      BETA_GUESS_WINDOW_MS
    );
    if (!limited.ok) {
      return NextResponse.json(
        {
          error: `Too many signup code attempts. Try again in ${limited.retryAfterSec}s.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(limited.retryAfterSec) },
        }
      );
    }
  }

  if (betaRequired) {
    const { data: code, error: codeError } = await admin
      .from("beta_codes")
      .select("code, redeemed_by, redeemed_at")
      .eq("code", betaCode!)
      .maybeSingle();

    if (codeError) {
      console.error("signup: beta_codes lookup failed", codeError);
      return NextResponse.json(
        {
          error:
            "Could not verify signup code (database lookup failed). Check that SUPABASE_SERVICE_ROLE_KEY is the Secret/service_role key for the same project as NEXT_PUBLIC_SUPABASE_URL, and that schema.sql has been run.",
        },
        { status: 500 }
      );
    }
    // redeemed_at outlives the account that used the code.
    if (!code || code.redeemed_by || code.redeemed_at) {
      if (guessKey) {
        hitRateLimit(guessKey, BETA_GUESS_WINDOW_MS);
      }
      return NextResponse.json(
        { error: "Invalid or already-redeemed signup code." },
        { status: 403 }
      );
    }
  }

  if (useInvite) {
    const { data: allowed, error: inviteError } = await admin.rpc(
      "share_invite_allows_signup",
      { p_token: inviteToken, p_email: email }
    );
    if (inviteError) {
      console.error("signup: share invite lookup failed", inviteError);
      return NextResponse.json(
        { error: "Could not verify the invite. Try again later." },
        { status: 500 }
      );
    }
    if (allowed !== true) {
      if (guessKey) {
        hitRateLimit(guessKey, BETA_GUESS_WINDOW_MS);
      }
      return NextResponse.json(
        {
          error:
            "This invite was sent to a different email address, or it has already been used.",
        },
        { status: 403 }
      );
    }
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });

  if (createError || !created.user) {
    return NextResponse.json(
      { error: createError?.message ?? "Could not create account." },
      { status: 400 }
    );
  }

  if (betaRequired) {
    const { data: claimed, error: claimError } = await admin
      .from("beta_codes")
      .update({
        redeemed_by: created.user.id,
        redeemed_at: new Date().toISOString(),
      })
      .eq("code", betaCode!)
      .is("redeemed_by", null)
      .is("redeemed_at", null)
      .select("code");

    if (claimError || !claimed || claimed.length === 0) {
      await admin.auth.admin.deleteUser(created.user.id);
      if (guessKey) {
        hitRateLimit(guessKey, BETA_GUESS_WINDOW_MS);
      }
      return NextResponse.json(
        { error: "Signup code was just redeemed by someone else." },
        { status: 409 }
      );
    }
  }

  const quotaBytes = hosted ? FREE_QUOTA_BYTES : SELF_HOST_QUOTA_BYTES;
  const { error: settingsError } = await admin.from("user_settings").insert({
    user_id: created.user.id,
    quota_bytes: quotaBytes,
  });
  if (settingsError) {
    console.error("signup: user_settings insert failed", settingsError);
    await admin.auth.admin.deleteUser(created.user.id);
    return NextResponse.json(
      { error: "Account created but settings failed. Try again." },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true });
}
