"use client";

import { useState } from "react";
import { eraseLocalData, markAccountDeleted } from "@/lib/account/localData";
import { createClient } from "@/lib/supabase/client";

/** Settings → Account: delete the account and everything in it. */
export function DeleteAccountSection({ email, paying }: { email: string; paying: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "Could not delete the account. Try again.");
        setBusy(false);
        return;
      }
    } catch {
      setError("Could not reach the server. Check your connection, then try again.");
      setBusy(false);
      return;
    }
    // The account is gone. Stay busy until the page changes.
    await createClient().auth.signOut({ scope: "local" }).catch(() => undefined);
    await eraseLocalData().catch(() => undefined);
    markAccountDeleted();
    window.location.replace("/login");
  }

  return (
    <section className="settings-section">
      <h3>Delete account</h3>
      <p className="settings-help">
        Deletes your essays, version history, notes, vault, images and PDFs, and the comments you
        left on other people&rsquo;s essays. This can&rsquo;t be undone. Export your essays first
        if you want to keep them.
        {paying && " Your Pro plan ends right away, without a refund for the rest of the period."}
      </p>
      {!open ? (
        <button type="button" className="rounded border border-border px-3 py-1.5 text-xs font-medium hover:border-accent hover:text-accent disabled:opacity-40" onClick={() => setOpen(true)}>
          Delete account…
        </button>
      ) : (
        <form onSubmit={submit}>
          <input type="email" value={email} readOnly hidden autoComplete="username" />
          <label className="settings-row settings-row-stack">
            <span>Your password, to confirm</span>
            <input
              autoFocus
              type="password"
              className="settings-text-input"
              value={password}
              disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && (
            <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="rounded border border-red-700 bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-40" disabled={busy || !password}>
              {busy ? "Deleting…" : "Delete everything"}
            </button>
            <button
              type="button"
              className="rounded border border-border px-3 py-1.5 text-xs font-medium hover:border-accent hover:text-accent disabled:opacity-40"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setPassword("");
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
