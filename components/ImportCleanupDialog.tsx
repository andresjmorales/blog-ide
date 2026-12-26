"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DiffViewer } from "@/components/DiffViewer";
import { WordDiffText } from "@/components/WordDiffText";
import {
  chatCompletion,
  IMPORT_CLEANUP_SYSTEM,
  unwrapMarkdownReply,
} from "@/lib/ai/client";
import { reviewDiff } from "@/lib/markdown/wordDiff";

type Props = {
  getMarkdown: () => string;
  applyMarkdown: (markdown: string) => void;
  onClose: () => void;
};

type State =
  | { step: "running"; words: number }
  | { step: "review"; before: string; after: string }
  | { step: "failed"; message: string };

const secondaryButton =
  "rounded border border-border px-3 py-1.5 text-xs hover:border-accent hover:text-accent";
const primaryButton =
  "rounded bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground";

/**
 * AI cleanup of a messy paste. The model rewrites the whole document, so the
 * result is reviewed as a diff and nothing changes until it's applied.
 * Mounted while open; starts on mount and stops when closed.
 */
export function ImportCleanupDialog({ getMarkdown, applyMarkdown, onClose }: Props) {
  const [state, setState] = useState<State>({ step: "running", words: 0 });
  const [attempt, setAttempt] = useState(0);
  const getMarkdownRef = useRef(getMarkdown);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Focus the panel, not a button, so a stray Enter can't discard the result.
  useEffect(() => panelRef.current?.focus(), []);

  useEffect(() => {
    getMarkdownRef.current = getMarkdown;
  }, [getMarkdown]);

  useEffect(() => {
    // Not read while rendering: it flushes pending edits into the workspace.
    const before = getMarkdownRef.current();
    const controller = new AbortController();
    let words = 0;
    let shownAt = 0;
    chatCompletion({
      system: IMPORT_CLEANUP_SYSTEM,
      messages: [
        {
          role: "user",
          content: `Clean up this pasted essay for BlogIDE:\n\n${before}`,
        },
      ],
      signal: controller.signal,
      onDelta: (chunk) => {
        words += chunk.match(/\s+/g)?.length ?? 0;
        const now = Date.now();
        if (controller.signal.aborted || now - shownAt < 250) return;
        shownAt = now;
        setState({ step: "running", words });
      },
    })
      .then((reply) => {
        if (controller.signal.aborted) return;
        const after = unwrapMarkdownReply(reply);
        setState(
          after
            ? { step: "review", before, after }
            : { step: "failed", message: "The model returned an empty document." }
        );
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setState({
          step: "failed",
          message: error instanceof Error ? error.message : "Could not clean import.",
        });
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = useMemo(
    () =>
      state.step === "review"
        ? reviewDiff(state.before.trim(), state.after.trim(), 1)
        : [],
    [state]
  );

  function runAgain() {
    setState({ step: "running", words: 0 });
    setAttempt((n) => n + 1);
  }

  function apply() {
    if (state.step !== "review") return;
    // A sync can change the essay behind the dialog; don't overwrite that.
    if (getMarkdown() !== state.before) {
      setState({
        step: "failed",
        message: "The essay changed while this ran, so the result is out of date.",
      });
      return;
    }
    applyMarkdown(state.after);
    onClose();
  }

  return (
    <div className="settings-overlay" role="presentation">
      {/* Not a close button: a stray click would throw away a paid reply. */}
      <div className="settings-backdrop" />
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-cleanup-title"
        className="settings-panel outline-none"
        style={{
          width: "min(56rem, calc(100vw - 1.5rem))",
          maxHeight: "calc(100dvh - 1.5rem)",
        }}
      >
        <div className="settings-panel-header">
          <h2 id="import-cleanup-title">Clean up import with AI</h2>
          <button type="button" onClick={onClose}>
            {state.step === "running" ? "Stop" : "Close"}
          </button>
        </div>

        <section className="settings-section">
          {state.step === "running" && (
            <p className="text-sm text-muted" role="status">
              {state.words === 0
                ? "Reading the essay…"
                : "Rewriting the document… "}
              {state.words > 0 && (
                <span aria-hidden>
                  {state.words.toLocaleString("en-US")} words so far
                </span>
              )}
            </p>
          )}
          {state.step === "failed" && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {state.message} Your essay was not changed.
            </p>
          )}
          {state.step === "review" &&
            (rows.length === 0 ? (
              <p className="text-sm">Nothing to clean up.</p>
            ) : (
              <>
                <p className="mb-2 text-xs text-muted">
                  Check that your prose is intact. Nothing changes until you
                  apply it.
                </p>
                <DiffViewer title="Import cleanup" className="github-diff-body">
                  {rows.map((row, i) =>
                    row.type === "context" ? (
                      <div key={i} className="word-diff-context">
                        {row.text}
                      </div>
                    ) : row.type === "change" ? (
                      <WordDiffText key={i} segments={row.segments} />
                    ) : null
                  )}
                </DiffViewer>
              </>
            ))}
        </section>

        {(state.step === "failed" || rows.length > 0) && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <button type="button" className={secondaryButton} onClick={runAgain}>
              Run again
            </button>
            {state.step === "review" && (
              <button type="button" className={primaryButton} onClick={apply}>
                Apply to essay
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
