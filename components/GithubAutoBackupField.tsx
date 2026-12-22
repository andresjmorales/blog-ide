"use client";

import { useState, useSyncExternalStore } from "react";
import { useAppDialog } from "@/components/AppDialog";
import {
  autoBackupTargets,
  describeSkipped,
  getAutoBackup,
  getServerAutoBackup,
  setAutoBackupEnabled,
  subscribeAutoBackup,
} from "@/lib/github/autoBackup";
import { githubErrorCopy, githubRepoIsPrivate } from "@/lib/github/client";
import { SETTINGS_TOAST, showSettingsError } from "@/lib/ui/settingsToast";

/** The switch for automatic backup, and how the last one went. */
export function GithubAutoBackupField({ hasToken }: { hasToken: boolean }) {
  const dialog = useAppDialog();
  const state = useSyncExternalStore(subscribeAutoBackup, getAutoBackup, getServerAutoBackup);
  const [checking, setChecking] = useState(false);

  async function turnOn() {
    setChecking(true);
    try {
      const { token, repos } = await autoBackupTargets();
      const rows = await Promise.all(
        repos.map(async (repo) => `${repo} (${(await githubRepoIsPrivate(token, repo)) ? "private" : "public"})`)
      );
      const isPublic = rows.some((row) => row.endsWith("(public)"));
      const ok = await dialog.confirm({
        title: "Back up automatically?",
        message: `While BlogIDE is open, every essay that Push workspace sends, drafts included, is committed to ${rows.join(" and ")} a few minutes after you stop writing.${
          isPublic ? " Anyone can read a public repo." : ""
        } If a repo builds your site, unfinished edits to published essays go live too.`,
        confirmLabel: "Turn on",
        danger: isPublic,
      });
      if (ok) setAutoBackupEnabled(true);
    } catch (err) {
      showSettingsError(githubErrorCopy(err), "Could not check the repo.", SETTINGS_TOAST.github);
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <label className="settings-row mt-3">
        <span>Back up automatically</span>
        <input
          type="checkbox"
          checked={state.enabled}
          disabled={checking || (!hasToken && !state.enabled)}
          onChange={(event) => {
            if (event.target.checked) void turnOn();
            else setAutoBackupEnabled(false);
          }}
        />
      </label>
      <p className="settings-help">
        {hasToken || state.enabled
          ? "Pushes from this browser while BlogIDE is open. Files changed on GitHub since your last pull are left alone."
          : "Save a token first."}
      </p>
      {state.enabled && (
        <div className="settings-help" role="status">
          {state.error ? (
            <p className="text-red-600 dark:text-red-400">Last backup failed. {state.error}</p>
          ) : (
            <p>
              {state.finishedAt
                ? `Last backup: ${new Date(state.finishedAt).toLocaleString()}.`
                : "The first backup runs in a few minutes."}
            </p>
          )}
          {describeSkipped(state.skipped).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </>
  );
}
