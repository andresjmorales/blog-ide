/**
 * Progress for image / PDF uploads and vault moves, shown as one toast that
 * turns into its outcome in place.
 */

import { showToast, updateToast, type ToastTone } from "@/lib/ui/toast";

export type UploadPhase =
  | "compressing"
  | "uploading"
  | "done"
  | "offline"
  | "error";

const TONE: Record<UploadPhase, ToastTone> = {
  compressing: "progress",
  uploading: "progress",
  done: "success",
  offline: "info",
  error: "error",
};

type UploadStatus = {
  phase: UploadPhase;
  /** 0–100 while uploading; null when unknown. */
  progress?: number | null;
  message: string;
};

type Running = { toastId: number; key: string; message: string };

const running = new Map<number, Running>();
let nextId = 1;

export function beginUploadStatus(phase: UploadPhase, message: string): number {
  const id = nextId++;
  const key = `upload-${id}`;
  const toastId = showToast({ tone: TONE[phase], message, replaceKey: key });
  if (TONE[phase] === "progress") running.set(id, { toastId, key, message });
  return id;
}

export function updateUploadStatus(
  id: number,
  patch: Partial<UploadStatus>
): void {
  const current = running.get(id);
  if (!current) return;
  const message = patch.message ?? current.message;
  current.message = message;
  if (!patch.phase || TONE[patch.phase] === "progress") {
    // Dismissed while running: stay quiet until there is an outcome.
    updateToast(current.toastId, { message, progress: patch.progress ?? null });
    return;
  }
  running.delete(id);
  showToast({ tone: TONE[patch.phase], message, replaceKey: current.key });
}
