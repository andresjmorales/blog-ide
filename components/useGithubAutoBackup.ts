import { useEffect } from "react";
import {
  backupDue,
  describeSkipped,
  getAutoBackup,
  runAutoBackup,
} from "@/lib/github/autoBackup";
import { loadGithubToken } from "@/lib/github/token";
import { getSyncStatus, subscribeSyncStatus } from "@/lib/sync/engine";
import { showToast } from "@/lib/ui/toast";

const TICK_MS = 60_000;

/** Runs the opt-in GitHub backup while the workspace is open. */
export function useGithubAutoBackup(enabled: boolean, onBackedUp: () => void): void {
  useEffect(() => {
    if (!enabled) return;
    // Start as if something were waiting: an earlier visit, or another
    // device, may have closed before its backup. If not, nothing is pushed.
    let savedAt: number | null = Date.now();
    let waitingSince: number | null = savedAt;
    let lastSync = getSyncStatus().syncedAt;
    let running = false;

    const unsubscribe = subscribeSyncStatus((status) => {
      if (!status.syncedAt || status.syncedAt === lastSync) return;
      lastSync = status.syncedAt;
      savedAt = Date.now();
      waitingSince ??= savedAt;
    });

    const timer = window.setInterval(async () => {
      const state = getAutoBackup();
      if (running || !state.enabled || !navigator.onLine || !loadGithubToken()) return;
      if (!backupDue({ now: Date.now(), savedAt, waitingSince, triedAt: state.triedAt })) return;
      running = true;
      const covered = savedAt;
      try {
        const outcome = await runAutoBackup();
        if (outcome?.ok) {
          // Saves made while it ran still wait for the next one.
          if (savedAt === covered) savedAt = waitingSince = null;
          else waitingSince = savedAt;
          if (outcome.changed > 0) onBackedUp();
          if (outcome.newlySkipped) {
            showToast({
              tone: "info",
              message: `GitHub backup skipped some essays. ${describeSkipped(outcome.skipped)[0]}`,
              replaceKey: "github-auto-backup",
            });
          }
        } else if (outcome && !outcome.repeated) {
          showToast({
            tone: "error",
            message: `Automatic GitHub backup failed. ${outcome.error}`,
            replaceKey: "github-auto-backup",
          });
        }
      } finally {
        running = false;
      }
    }, TICK_MS);

    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [enabled, onBackedUp]);
}
