"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAppDialog } from "@/components/AppDialog";
import {
  MAX_ACTION_LABEL,
  MAX_ACTION_PROMPT,
  MAX_CUSTOM_ACTIONS,
  type CustomAiAction,
} from "@/lib/ai/customActions";

type Props = {
  actions: CustomAiAction[];
  onChange: (actions: CustomAiAction[]) => void;
  onClose: () => void;
};

type Draft = { id: string | null; label: string; prompt: string };

const EMPTY: Draft = { id: null, label: "", prompt: "" };
const smallButton =
  "rounded border border-border px-2 py-1 text-xs hover:border-accent hover:text-accent";

/** Add, edit and remove the writer's own quick actions. Mounted while open. */
export function QuickActionsDialog({ actions, onChange, onClose }: Props) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const dialog = useAppDialog();
  /** Escape belongs to the delete confirmation while that's open. */
  const confirmingRef = useRef(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !confirmingRef.current) onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const label = draft.label.trim();
  const prompt = draft.prompt.trim();
  const full = draft.id === null && actions.length >= MAX_CUSTOM_ACTIONS;

  function save() {
    if (!label || !prompt || full) return;
    onChange(
      draft.id === null
        ? [...actions, { id: crypto.randomUUID(), label, prompt }]
        : actions.map((a) => (a.id === draft.id ? { ...a, label, prompt } : a))
    );
    setDraft(EMPTY);
  }

  async function remove(action: CustomAiAction) {
    confirmingRef.current = true;
    const ok = await dialog.confirm({
      title: `Delete “${action.label}”?`,
      message: "Its instructions will be gone for good.",
      confirmLabel: "Delete",
      danger: true,
    });
    confirmingRef.current = false;
    if (!ok) return;
    onChange(actions.filter((a) => a.id !== action.id));
    if (draft.id === action.id) setDraft(EMPTY);
  }

  // The assistant can sit in a sliding drawer, which would trap a fixed overlay.
  return createPortal(
    <div className="settings-overlay" role="presentation">
      {/* Not a close button: a stray click would lose a half-written prompt. */}
      <div className="settings-backdrop" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-actions-title"
        className="settings-panel"
        style={{
          width: "min(34rem, calc(100vw - 1.5rem))",
          height: "auto",
          maxHeight: "calc(100dvh - 1.5rem)",
        }}
      >
        <div className="settings-panel-header">
          <h2 id="quick-actions-title">Your quick actions</h2>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        {actions.length > 0 && (
          <ul className="settings-section divide-y divide-border">
            {actions.map((action) => (
              <li key={action.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{action.label}</div>
                  <div className="truncate text-xs text-muted">{action.prompt}</div>
                </div>
                <button
                  type="button"
                  className={smallButton}
                  aria-label={`Edit ${action.label}`}
                  onClick={() => setDraft(action)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={smallButton}
                  aria-label={`Delete ${action.label}`}
                  onClick={() => void remove(action)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}

        <form
          className="settings-section flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <h3>{draft.id === null ? "New action" : "Edit action"}</h3>
          {full ? (
            <p className="text-xs text-muted">
              That&apos;s the limit of {MAX_CUSTOM_ACTIONS}. Delete one to add another.
            </p>
          ) : (
            <>
              <label className="flex flex-col gap-1 text-xs">
                Name
                <input
                  className="settings-text-input"
                  value={draft.label}
                  maxLength={MAX_ACTION_LABEL}
                  placeholder="Fact-check"
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                Instructions
                <textarea
                  className="settings-text-input"
                  rows={5}
                  value={draft.prompt}
                  maxLength={MAX_ACTION_PROMPT}
                  placeholder="List every factual claim that needs a source, and say why."
                  onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                />
              </label>
              <p className="text-xs text-muted">
                Runs on the selected passage, or the whole essay when nothing is
                selected.
              </p>
              <div className="flex justify-end gap-2">
                {draft.id !== null && (
                  <button
                    type="button"
                    className={smallButton}
                    onClick={() => setDraft(EMPTY)}
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={!label || !prompt}
                  className="rounded bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground disabled:opacity-50"
                >
                  {draft.id === null ? "Add action" : "Save changes"}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>,
    document.body
  );
}
