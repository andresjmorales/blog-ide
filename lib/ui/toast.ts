/**
 * Session toasts: short action outcomes, and work in progress (uploads,
 * GitHub pushes) that turns into its outcome in place. Not persisted.
 * Settings uses lib/ui/settingsToast.ts so action results stay visible
 * while the dialog body scrolls; field validation stays inline.
 */

import { toastCopyFromError } from "@/lib/ui/toastCopy";

/** "progress" shows a spinner and stays until it is updated or replaced. */
export type ToastTone = "info" | "success" | "error" | "progress";

export type ToastInput = {
  tone?: ToastTone;
  title?: string;
  message: string;
  detail?: string;
  /** Replace an existing toast with the same key instead of stacking. */
  replaceKey?: string;
  /** 0 keeps the toast until dismissed. */
  durationMs?: number;
  /** 0–100 draws a bar; null or omitted when unknown. */
  progress?: number | null;
};

export type Toast = {
  id: number;
  tone: ToastTone;
  title?: string;
  message: string;
  detail?: string;
  replaceKey?: string;
  durationMs: number;
  progress: number | null;
  createdAt: number;
};

type Listener = () => void;

const MAX_TOASTS = 3;
const listeners = new Set<Listener>();
let items: Toast[] = [];
let nextId = 1;

const DEFAULT_DURATION: Record<ToastTone, number> = {
  info: 5000,
  success: 4000,
  error: 8000,
  progress: 0,
};

function emit() {
  for (const listener of listeners) listener();
}

export function getToasts(): Toast[] {
  return items;
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function showToast(input: ToastInput | string): number {
  const spec: ToastInput = typeof input === "string" ? { message: input } : input;
  const tone = spec.tone ?? "info";
  // A replaced toast changes in place (same id and slot), so "Pushing…"
  // becomes "Pushed" without the card jumping or animating in again.
  const replaced = spec.replaceKey
    ? items.find((item) => item.replaceKey === spec.replaceKey)
    : undefined;
  const toast: Toast = {
    id: replaced?.id ?? nextId++,
    tone,
    title: spec.title,
    message: spec.message.trim() || "Something went wrong",
    detail: spec.detail?.trim() || undefined,
    replaceKey: spec.replaceKey,
    durationMs:
      spec.durationMs != null ? spec.durationMs : DEFAULT_DURATION[tone],
    progress: spec.progress ?? null,
    createdAt: Date.now(),
  };

  if (replaced) {
    items = items.map((item) => (item === replaced ? toast : item));
  } else {
    const kept = [...items];
    while (kept.length >= MAX_TOASTS) {
      // Finished news makes way before work still running.
      const oldest = kept.findIndex((item) => item.tone !== "progress");
      kept.splice(Math.max(oldest, 0), 1);
    }
    items = [...kept, toast];
  }
  emit();
  return toast.id;
}

export function showSuccessToast(
  message: string,
  title?: string,
  replaceKey?: string
): number {
  return showToast({ tone: "success", message, title, replaceKey });
}

/** Clipboard copies share one slot so rapid copies do not stack. */
export function showCopiedToast(message: string): number {
  return showSuccessToast(message, undefined, "clipboard-copy");
}

export function showErrorToast(
  error: unknown,
  fallback = "Something went wrong",
  replaceKey?: string
): number {
  const copy = toastCopyFromError(error, fallback);
  return showToast({
    tone: "error",
    message: copy.message,
    detail: copy.detail,
    replaceKey,
  });
}

/** Change a toast that is still showing. False when it is gone. */
export function updateToast(
  id: number,
  patch: Partial<Pick<Toast, "message" | "progress">>
): boolean {
  if (!items.some((item) => item.id === id)) return false;
  items = items.map((item) => (item.id === id ? { ...item, ...patch } : item));
  emit();
  return true;
}

export function dismissToast(id: number): void {
  const next = items.filter((item) => item.id !== id);
  if (next.length === items.length) return;
  items = next;
  emit();
}

export function clearToasts(): void {
  if (items.length === 0) return;
  items = [];
  emit();
}
