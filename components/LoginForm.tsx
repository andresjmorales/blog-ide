"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { accountWasDeleted, eraseLocalData } from "@/lib/account/localData";
import { requiresBetaCode } from "@/lib/hosted";
import { createClient } from "@/lib/supabase/client";
import { inviteSignupHref, shareTokenFromNextPath } from "@/lib/sharing/invite";
import { safeNextPath } from "@/lib/siteUrl";

export function LoginForm() {
  const betaRequired = requiresBetaCode();
  const router = useRouter();
  const searchParams = useSearchParams();
  const inviteToken = shareTokenFromNextPath(searchParams.get("next"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    if (!accountWasDeleted()) return;
    void eraseLocalData().finally(() => setDeleted(true));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);

    try {
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (signInError) {
        setError("Invalid email or password.");
        return;
      }

      router.push(safeNextPath(searchParams.get("next"), "/editor"));
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-sm">
      <h1 className="text-2xl font-semibold mb-8">Sign in to BlogIDE</h1>

      {deleted && (
        <p role="status" className="mb-6 text-sm">
          Your account and everything in it was deleted.
        </p>
      )}

      <label className="block mb-4">
        <span className="block text-sm mb-1.5">Email</span>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
          className="w-full rounded-md border border-border bg-panel px-3.5 py-2.5 text-sm outline-none focus:border-accent"
        />
      </label>

      <label className="block mb-6">
        <span className="block text-sm mb-1.5">Password</span>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
          className="w-full rounded-md border border-border bg-panel px-3.5 py-2.5 text-sm outline-none focus:border-accent"
        />
      </label>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-accent-foreground hover:opacity-90 disabled:opacity-50"
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>

      <p className="mt-6 text-sm text-muted text-center">
        New here?{" "}
        <Link
          href={
            inviteToken
              ? inviteSignupHref(inviteToken)
              : betaRequired
                ? "/"
                : "/signup"
          }
          className="text-accent underline underline-offset-4"
        >
          {inviteToken || !betaRequired
            ? "Create an account"
            : "Enter a signup code"}
        </Link>
      </p>
      <p className="mt-2 text-sm text-muted text-center">
        <Link
          href="/reset"
          className="underline underline-offset-4 hover:text-foreground"
        >
          Forgot password?
        </Link>
      </p>
    </form>
  );
}
