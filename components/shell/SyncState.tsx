import { useEffect, useState } from "react";
import {
  formatSyncLabel,
  getSyncStatus,
  subscribeSyncStatus,
  type SyncStatus,
} from "@/lib/sync/engine";

export function useSyncStatusLabel() {
  const [status, setStatus] = useState<SyncStatus>(getSyncStatus);
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => subscribeSyncStatus(setStatus), []);
  // Refresh relative "Synced 6h30m ago" without waiting for another sync event.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // nowTick forces a re-read of relative times ("just now" → "1m ago").
  void nowTick;
  return { status, label: formatSyncLabel(status) };
}

/**
 * Debounce conflict / sync banners so brief races (set then clear within
 * a few hundred ms) never paint a flash of amber.
 */
export function useStableSyncBanner(status: SyncStatus, delayMs = 400) {
  const [confirmed, setConfirmed] = useState<{
    message: string;
    conflictCopyId: string | null;
  } | null>(null);

  useEffect(() => {
    // Always defer setState (timeout) — sync setState-in-effect trips lint.
    if (!status.message) {
      const id = window.setTimeout(() => setConfirmed(null), 0);
      return () => window.clearTimeout(id);
    }
    const id = window.setTimeout(() => {
      setConfirmed({
        message: status.message!,
        conflictCopyId: status.conflictCopyId,
      });
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [status.message, status.conflictCopyId, delayMs]);

  // Hide immediately when the source message clears (don't wait on state).
  if (!status.message) return null;
  if (!confirmed || confirmed.message !== status.message) return null;
  return {
    message: status.message,
    conflictCopyId: status.conflictCopyId,
  };
}

function CheckCircle({ className }: { className: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden className={className}>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path
        d="M4.8 8.2l2.2 2.2 4.2-4.6"
        fill="none"
        stroke="var(--background)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Sync state at a glance (mobile badge + desktop label suffix):
 * gray check = edits saved locally, cloud push pending;
 * spinner = pushing; accent check = synced; red = error.
 */
export function SyncStateIcon({ status }: { status: SyncStatus }) {
  if (!status.focusNodeId) return null;

  if (status.error) {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        aria-hidden
        className="text-red-600 dark:text-red-400"
      >
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path
          d="M8 4.5v4.2M8 11.4v.2"
          stroke="var(--background)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (status.syncing) {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        aria-hidden
        className="animate-spin text-muted"
      >
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          opacity="0.25"
        />
        <path
          d="M14 8a6 6 0 0 0-6-6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Typing / debounce window: saved locally, cloud copy now stale.
  if (status.dirty) {
    return <CheckCircle className="text-muted/70" />;
  }

  if (status.syncedAt) {
    return <CheckCircle className="text-accent" />;
  }

  return null;
}
