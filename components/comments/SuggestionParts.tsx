"use client";

import { useRef, useState } from "react";
import {
  applySuggestionToEssay,
  canApplySuggestion,
} from "@/lib/comments/acceptSuggestion";
import {
  discardPendingSuggestion,
  retryPendingSuggestion,
  submitSuggestionStatus,
  type Outcome,
  type PendingSuggestion,
} from "@/lib/comments/store";
import { summarizeSuggestion } from "@/lib/comments/suggestions";
import type { CommentThread } from "@/lib/comments/types";
import { getEssayEditor } from "@/lib/citations/essayEditor";
import { showToast } from "@/lib/ui/toast";

function shorten(text: string): string {
  return text.length > 240 ? `${text.slice(0, 237)}…` : text;
}

/** "Replace x with y", the way a suggestion reads in the rail. */
export function SuggestionSummaryLine({ quote, insert }: { quote: string; insert: string }) {
  const { kind, removed, added } = summarizeSuggestion(quote, insert);
  if (!removed && !added) {
    return <p className="comment-suggestion">Change spacing in “{shorten(quote)}”</p>;
  }
  return (
    <p className="comment-suggestion">
      {kind === "add" ? "Add " : kind === "delete" ? "Delete " : "Replace "}
      {removed && <del className="blogide-suggest-del">{shorten(removed)}</del>}
      {kind === "replace" && " with "}
      {added && <ins className="blogide-suggest-ins">{shorten(added)}</ins>}
    </p>
  );
}

/**
 * Accept: claim the suggestion on the server first, so two tabs can't both
 * apply it, then make the edit. If the words changed in between, reopen it.
 */
export async function acceptSuggestion(thread: CommentThread): Promise<Outcome> {
  const editor = getEssayEditor();
  if (!editor) {
    return { ok: false, message: "Switch to the rich text view to accept edits." };
  }
  const changed = "The text has changed since, so this can't be applied.";
  if (!canApplySuggestion(editor, thread)) return { ok: false, message: changed };
  const outcome = await submitSuggestionStatus(thread.id, "accepted");
  if (!outcome.ok) return outcome;
  if (applySuggestionToEssay(editor, thread)) return { ok: true };
  await submitSuggestionStatus(thread.id, "open");
  return { ok: false, message: changed };
}

/** Owner's buttons on a suggestion card. */
export function SuggestionDecision({
  thread,
  applicable,
}: {
  thread: CommentThread;
  applicable: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  async function decide(action: () => Promise<Outcome>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const outcome = await action();
    running.current = false;
    setBusy(false);
    if (!outcome.ok) showToast({ message: outcome.message, tone: "error" });
  }

  if (thread.root.status !== "open") {
    return (
      <button
        type="button"
        className="comment-link"
        disabled={busy}
        onClick={() => void decide(() => submitSuggestionStatus(thread.id, "open"))}
      >
        Reopen
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="comment-btn is-primary"
        disabled={busy || !applicable}
        title={applicable ? "Make this change in the essay" : "The text has changed since"}
        onClick={() => void decide(() => acceptSuggestion(thread))}
      >
        Accept
      </button>
      <button
        type="button"
        className="comment-btn"
        disabled={busy}
        onClick={() => void decide(() => submitSuggestionStatus(thread.id, "rejected"))}
      >
        Reject
      </button>
    </>
  );
}

/** A typed suggestion on its way to the server, or stuck here. */
export function PendingSuggestionCard({ item }: { item: PendingSuggestion }) {
  return (
    <div className="comment-thread is-draft">
      <SuggestionSummaryLine quote={item.anchor.quote} insert={item.insert} />
      {item.error == null ? (
        <p className="comment-when" role="status">Saving…</p>
      ) : (
        <>
          <p className="comment-error" role="alert">Not saved. {item.error}</p>
          <div className="comment-thread-actions">
            <button
              type="button"
              className="comment-link"
              onClick={() => void retryPendingSuggestion(item.id)}
            >
              Try again
            </button>
            <button
              type="button"
              className="comment-link is-danger"
              onClick={() => discardPendingSuggestion(item.id)}
            >
              Discard
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Suggest an edit to selected text: footnotes, phones, or by choice. */
export function SuggestionForm({
  quote,
  onSubmit,
  onCancel,
}: {
  quote: string;
  onSubmit: (insert: string, note: string) => Promise<Outcome>;
  onCancel: () => void;
}) {
  const [insert, setInsert] = useState(quote);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = insert !== quote;

  async function submit() {
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    const outcome = await onSubmit(insert, note.trim());
    setBusy(false);
    if (!outcome.ok) setError(outcome.message);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  }

  return (
    <div className="comment-composer" onKeyDown={onKeyDown}>
      <label className="comment-field">
        New text (clear it to suggest deleting)
        <textarea
          autoFocus
          rows={3}
          maxLength={5000}
          value={insert}
          // One paragraph per suggestion.
          onChange={(event) => setInsert(event.target.value.replace(/[\r\n]+/g, " "))}
        />
      </label>
      <label className="comment-field">
        Note (optional)
        <textarea
          rows={1}
          maxLength={5000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      {error && <p className="comment-error" role="alert">{error}</p>}
      <div className="comment-composer-actions">
        <button type="button" className="comment-btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="comment-btn is-primary"
          disabled={!changed || busy}
          onClick={() => void submit()}
        >
          {busy ? "Saving…" : "Suggest"}
        </button>
      </div>
    </div>
  );
}
