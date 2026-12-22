"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CommentAnchor } from "@/lib/comments/anchors";
import { startCommentDraft } from "@/lib/comments/store";
import {
  anchorForSelection,
  currentCommentSelection,
} from "@/lib/comments/surfaces";

type Props = {
  /** Called after a draft starts (e.g. open the phone sheet). */
  onStart?: () => void;
  /** Also offer "Suggest edit" (people who can suggest). */
  canSuggest?: boolean;
};

function SelectionAction({
  onPress,
  children,
}: {
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="comment-selection-btn"
      // Keep the selection alive until the click lands.
      onMouseDown={(event) => event.preventDefault()}
      // Start on pointerdown: an open footnote card closes on outside
      // pointerdown, which would drop the selection before a click.
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        onPress();
      }}
      onClick={(event) => {
        // Keyboard activation only; pointers were handled above.
        if (event.detail === 0) onPress();
      }}
    >
      {children}
    </button>
  );
}

type DraftKind = "comment" | "suggestion";

/**
 * Floating "Comment" button under a text selection in the shared essay or
 * an open footnote card. Placed below the selection so it doesn't fight the
 * phone's own selection menu, which sits above.
 */
export function SelectionCommentButton({ onStart, canSuggest = false }: Props) {
  const [place, setPlace] = useState<{
    left: number;
    top: number;
    /** The selection stays inside one paragraph. */
    oneLine: boolean;
  } | null>(null);
  const pending = useRef<CommentAnchor | null>(null);

  useEffect(() => {
    let frame = 0;
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = currentCommentSelection();
        const anchor = target ? anchorForSelection(target) : null;
        pending.current = anchor;
        if (!target || !anchor) {
          setPlace(null);
          return;
        }
        const width = canSuggest ? 230 : 104;
        const left = Math.min(
          Math.max(8, target.rect.left + target.rect.width / 2 - width / 2),
          window.innerWidth - width - 8
        );
        const below = target.rect.bottom + 10;
        const top =
          below + 40 > window.innerHeight
            ? Math.max(8, target.rect.top - 46)
            : below;
        setPlace({ left, top, oneLine: !anchor.quote.includes("\n") });
      });
    }
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [canSuggest]);

  if (!place || typeof document === "undefined") return null;

  function start(kind: DraftKind) {
    const anchor = pending.current;
    if (!anchor) return;
    startCommentDraft(anchor, kind);
    window.getSelection()?.removeAllRanges();
    setPlace(null);
    onStart?.();
  }

  return createPortal(
    <div className="comment-selection-bar" style={{ left: place.left, top: place.top }}>
      <SelectionAction onPress={() => start("comment")}>
        <CommentGlyph /> Comment
      </SelectionAction>
      {canSuggest && place.oneLine && (
        <SelectionAction onPress={() => start("suggestion")}>
          <SuggestGlyph /> Suggest edit
        </SelectionAction>
      )}
    </div>,
    document.body
  );
}

export function SuggestGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M3 13l.7-3L10.5 3.2a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L6 12.3 3 13z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CommentGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}
