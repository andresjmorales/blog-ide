"use client";

import { useMemo, useSyncExternalStore } from "react";
import {
  getFootnoteFindHits,
  subscribeFootnoteFindHits,
} from "@/lib/editor/footnoteFindBridge";
import { markNoteHtml } from "@/lib/editor/noteHighlight";

/** A rendered note with the open Find bar's matches in it highlighted. */
export function useNoteFindHtml(footnoteId: string | undefined, html: string): string {
  const highlight = useSyncExternalStore(
    subscribeFootnoteFindHits,
    () => (footnoteId ? getFootnoteFindHits().notes.get(footnoteId) : undefined),
    () => undefined
  );
  const active = useSyncExternalStore(
    subscribeFootnoteFindHits,
    () => {
      const current = getFootnoteFindHits().active;
      return current && current.footnoteId === footnoteId ? current.occurrence : -1;
    },
    () => -1
  );
  return useMemo(
    () => (highlight && html ? markNoteHtml(html, highlight, active) : html),
    [html, highlight, active]
  );
}

/** How many of Find's matches are in footnotes. */
export function useFootnoteFindTotal(): number {
  return useSyncExternalStore(
    subscribeFootnoteFindHits,
    () => getFootnoteFindHits().total,
    () => 0
  );
}

/** The footnote match Find is on; null while it is elsewhere. */
export function useActiveFootnoteHit() {
  return useSyncExternalStore(
    subscribeFootnoteFindHits,
    () => getFootnoteFindHits().active,
    () => null
  );
}
