/**
 * The browser's "Leave site?" prompt, with a reason.
 *
 * Browsers write that prompt themselves ("Changes you made may not be
 * saved") and ignore any text a page supplies, which reads like an essay is
 * about to be lost. So every guard here names what is actually at stake, and
 * a writer who chooses to stay gets a toast saying so.
 *
 * The listener is attached only while a guard is held, so an idle page keeps
 * its back/forward-cache eligibility.
 */

import { showToast } from "@/lib/ui/toast";

export type LeaveGuard = {
  /** True when essay text (or a suggestion) would be lost, not just a chat. */
  writing: boolean;
  /** What leaving would cost; null when nothing is at stake right now. */
  reason: () => string | null;
};

const guards = new Set<LeaveGuard>();

function onBeforeUnload(event: BeforeUnloadEvent) {
  const held = [...guards]
    .map(({ writing, reason }) => ({ writing, text: reason() }))
    .filter((guard) => guard.text);
  if (held.length === 0) return;
  event.preventDefault();
  // Legacy browsers only show the prompt when returnValue is set.
  event.returnValue = "";
  const writing = held.some((guard) => guard.writing);
  // The prompt blocks timers, so this runs only for a writer who stayed.
  window.setTimeout(() => {
    showToast({
      tone: "info",
      title: writing ? "Some edits aren’t saved yet" : "Your writing is saved",
      message: held
        .sort((a, b) => Number(b.writing) - Number(a.writing))
        .map((guard) => guard.text)
        .join(" "),
      replaceKey: "leave-guard",
      durationMs: 10_000,
    });
  }, 0);
}

/** Ask before the tab closes or reloads. Returns the release function. */
export function guardLeave(guard: LeaveGuard): () => void {
  if (guards.size === 0) window.addEventListener("beforeunload", onBeforeUnload);
  guards.add(guard);
  return () => {
    if (!guards.delete(guard) || guards.size > 0) return;
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
}
