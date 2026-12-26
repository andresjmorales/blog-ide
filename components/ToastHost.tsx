"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { SpinnerIcon, StatusIcon } from "@/components/icons";
import {
  dismissToast,
  getToasts,
  subscribeToasts,
  type Toast,
} from "@/lib/ui/toast";

/** Stable server snapshot (a fresh [] each call makes React loop). */
const NO_TOASTS: Toast[] = [];
const getServerToasts = () => NO_TOASTS;

export function ToastHost() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getServerToasts);
  if (toasts.length === 0) return null;
  return (
    <div className="blogide-toasts" aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastCard({ toast }: { toast: Toast }) {
  const [openDetail, setOpenDetail] = useState(false);

  useEffect(() => {
    if (toast.durationMs <= 0) return;
    const timer = window.setTimeout(() => dismissToast(toast.id), toast.durationMs);
    return () => window.clearTimeout(timer);
    // createdAt restarts the clock when a toast is replaced in place.
  }, [toast.id, toast.durationMs, toast.createdAt]);

  return (
    <div
      className={`blogide-toast is-${toast.tone}`}
      role={toast.tone === "error" ? "alert" : "status"}
      aria-live={toast.tone === "error" ? "assertive" : "polite"}
    >
      <div className="blogide-toast-main">
        <span className="blogide-toast-icon">
          {toast.tone === "progress" ? (
            <SpinnerIcon />
          ) : (
            <StatusIcon tone={toast.tone} />
          )}
        </span>
        <div className="blogide-toast-copy">
          {toast.title && <p className="blogide-toast-title">{toast.title}</p>}
          <p className="blogide-toast-message">{toast.message}</p>
        </div>
        <button
          type="button"
          className="blogide-toast-close"
          aria-label="Dismiss"
          onClick={() => dismissToast(toast.id)}
        >
          ×
        </button>
      </div>
      {toast.progress != null && (
        <div
          className="blogide-toast-progress"
          role="progressbar"
          aria-label={toast.message}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={toast.progress}
        >
          <span style={{ width: `${toast.progress}%` }} />
        </div>
      )}
      {toast.detail && (
        <div className="blogide-toast-detail">
          <button
            type="button"
            className="blogide-toast-detail-toggle"
            aria-expanded={openDetail}
            onClick={() => setOpenDetail((open) => !open)}
          >
            {openDetail ? "Hide details" : "Details"}
          </button>
          {openDetail && (
            <pre className="blogide-toast-detail-body">{toast.detail}</pre>
          )}
        </div>
      )}
    </div>
  );
}
