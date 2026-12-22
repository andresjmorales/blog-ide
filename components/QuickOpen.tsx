"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SearchIcon } from "@/components/icons";
import { explorerDisplayName } from "@/lib/workspace/explorerDisplay";
import { folderPathLabel, getTrashNode, isInTrash } from "@/lib/workspace/tree";
import {
  MIN_TEXT_QUERY,
  nameRank,
  searchEssayText,
  type TextHit,
} from "@/lib/workspace/searchEssays";
import type { WorkspaceNode } from "@/lib/workspace/types";
import { vaultSubtreeIds } from "@/lib/vault/membership";

type Props = {
  nodes: WorkspaceNode[];
  docTitles: Map<string, string>;
  vaultNames: Map<string, string>;
  vaultUnlocked: boolean;
  onClose: () => void;
  /** `find` is set when the pick is a match in the text. */
  onOpen: (nodeId: string, find: string | null) => void;
};

/** Typing pause before the text of every essay is searched. */
const SEARCH_PAUSE_MS = 220;
const MAX_NAMES = 8;

type TextResult = {
  query: string;
  hits: TextHit[];
  offline: boolean;
  failed: boolean;
};

/** Jump to an essay by name, or find words in any essay. */
export function QuickOpen({
  nodes,
  docTitles,
  vaultNames,
  vaultUnlocked,
  onClose,
  onOpen,
}: Props) {
  const [value, setValue] = useState("");
  const [picked, setPicked] = useState(0);
  const [result, setResult] = useState<TextResult | null>(null);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const query = value.trim();
  const searchesText = query.length >= MIN_TEXT_QUERY;

  const { documents, vaultIds, byId } = useMemo(() => {
    const trashId = getTrashNode(nodes)?.id ?? null;
    return {
      documents: nodes.filter(
        (n) => n.kind === "document" && !isInTrash(n.id, nodes, trashId)
      ),
      vaultIds: vaultSubtreeIds(nodes),
      byId: new Map(nodes.map((n) => [n.id, n])),
    };
  }, [nodes]);

  const names = useMemo(() => {
    const ranked = documents.flatMap((node) => {
      // Locked vault rows all share one placeholder name.
      if (vaultIds.has(node.id) && !vaultUnlocked) return [];
      const name = explorerDisplayName(node, docTitles, vaultNames);
      const rank = nameRank(name, query);
      return rank == null ? [] : [{ node, name, rank }];
    });
    ranked.sort(
      (a, b) => a.rank - b.rank || b.node.updated_at.localeCompare(a.node.updated_at)
    );
    return ranked.slice(0, MAX_NAMES);
  }, [documents, docTitles, query, vaultIds, vaultNames, vaultUnlocked]);

  // The tree changes while people write; a search uses it as of its start.
  const scope = useRef({ nodes, vaultIds, vaultUnlocked });
  useEffect(() => {
    scope.current = { nodes, vaultIds, vaultUnlocked };
  });
  useEffect(() => {
    if (!searchesText) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      let next: TextResult;
      try {
        next = { query, failed: false, ...(await searchEssayText(query, scope.current)) };
      } catch {
        next = { query, hits: [], offline: false, failed: true };
      }
      if (!stale) setResult(next);
    }, SEARCH_PAUSE_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, searchesText]);

  const current = searchesText && result?.query === query ? result : null;
  const hits = (current?.hits ?? []).filter((hit) => byId.has(hit.nodeId));
  const total = names.length + hits.length;
  const active = Math.min(picked, Math.max(0, total - 1));

  function choose(index: number) {
    const name = names[index];
    const hit = hits[index - names.length];
    if (name) onOpen(name.node.id, null);
    // The words as written there: Find is stricter about quotes than search.
    else if (hit) onOpen(hit.nodeId, hit.excerpt.match);
    else return;
    onClose();
  }

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (total === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setPicked((active + step + total) % total);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab") {
      // One field: keep focus in the dialog.
      event.preventDefault();
    }
  }

  function option(index: number, nodeId: string, content: React.ReactNode) {
    return (
      <div
        key={`${index < names.length ? "name" : "text"}:${nodeId}`}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === active}
        className="quick-open-option"
        onMouseMove={() => index !== active && setPicked(index)}
        onClick={() => choose(index)}
      >
        {content}
      </div>
    );
  }

  const label = (node: WorkspaceNode) => explorerDisplayName(node, docTitles, vaultNames);

  return createPortal(
    <div className="quick-open" onKeyDown={onKeyDown}>
      <button
        type="button"
        tabIndex={-1}
        className="app-dialog-backdrop"
        aria-label="Close search"
        onClick={onClose}
      />
      <div role="dialog" aria-modal="true" aria-label="Search essays" className="quick-open-panel">
        <div className="quick-open-field">
          <SearchIcon />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={total > 0 ? `${listId}-${active}` : undefined}
            aria-label="Search essays"
            placeholder="Go to an essay, or search the text of all of them"
            maxLength={200}
            autoComplete="off"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setPicked(0);
            }}
          />
        </div>
        <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="quick-open-list">
          {names.length > 0 && (
            <div role="presentation" className="quick-open-heading">
              {query ? "Essays" : "Recent"}
            </div>
          )}
          {names.map(({ node, name }, index) =>
            option(
              index,
              node.id,
              <>
                <span className="quick-open-name">{name}</span>
                <span className="quick-open-path">{folderPathLabel(node.id, nodes)}</span>
              </>
            )
          )}
          {hits.length > 0 && (
            <div role="presentation" className="quick-open-heading">
              In the text
            </div>
          )}
          {hits.map((hit, i) =>
            option(
              names.length + i,
              hit.nodeId,
              <>
                <span className="quick-open-name">{label(byId.get(hit.nodeId)!)}</span>
                <span className="quick-open-path">
                  {hit.hits === 1 ? "1 match" : `${hit.hits} matches`}
                </span>
                <span className="quick-open-excerpt">
                  {hit.excerpt.before}
                  <mark>{hit.excerpt.match}</mark>
                  {hit.excerpt.after}
                </span>
              </>
            )
          )}
        </div>
        <p className="quick-open-status" role="status">
          {searchesText && !current
            ? "Searching…"
            : current?.failed
              ? "Search failed. Try again."
              : current?.offline
                ? "Offline: searched only the essays stored in this browser."
                : query && total === 0
                  ? "Nothing found."
                  : !vaultUnlocked && vaultIds.size > 1
                    ? "Vault essays are searched only while the vault is unlocked."
                    : ""}
        </p>
      </div>
    </div>,
    document.body
  );
}
