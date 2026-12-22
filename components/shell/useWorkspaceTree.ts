import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  classifyWorkspaceFailure,
  type WorkspaceFailureKind,
} from "@/lib/workspace/connectionError";
import { nextRetryDelaySec } from "@/lib/workspace/bootPolicy";
import {
  loadCachedWorkspaceTree,
  saveCachedWorkspaceTree,
} from "@/lib/workspace/treeCache";
import {
  BOOT_SLOW_HINT_MS,
  withTimeout,
  WORKSPACE_READ_TIMEOUT_MS,
} from "@/lib/net/timeout";
import { getLocalDoc } from "@/lib/db/indexed";
import { ensureDefaultWorkspace, listWorkspaceNodes } from "@/lib/workspace/api";
import { isInVault } from "@/lib/vault/membership";
import { isVaultUnlocked } from "@/lib/vault/session";
import { loadDocumentTitles } from "@/lib/workspace/docTitles";
import { isInTrash, pickDefaultOpenDocument } from "@/lib/workspace/tree";
import {
  loadActiveDocumentId,
  saveActiveDocumentId,
} from "@/lib/workspace/activeDocument";
import type { WorkspaceNode } from "@/lib/workspace/types";

/**
 * Identity of a tree listing for change detection. The open essay's
 * updated_at is left out: our own autosaves bump it every few seconds.
 */
function treeSignature(
  list: WorkspaceNode[],
  ignoreUpdatedAtFor: string | null
): string {
  return JSON.stringify(
    list.map((node) =>
      node.id === ignoreUpdatedAtFor ? { ...node, updated_at: null } : node
    )
  );
}

/** Documents that are new in `next` or whose row changed since `prev`. */
function changedDocumentIds(
  prev: WorkspaceNode[],
  next: WorkspaceNode[],
  ignoreId: string | null
): Set<string> {
  const before = new Map(prev.map((node) => [node.id, node]));
  const changed = new Set<string>();
  for (const node of next) {
    if (node.kind !== "document" || node.id === ignoreId) continue;
    const old = before.get(node.id);
    if (
      !old ||
      old.updated_at !== node.updated_at ||
      old.parent_id !== node.parent_id
    ) {
      changed.add(node.id);
    }
  }
  return changed;
}

/**
 * The workspace tree: the first load with its cached copy and retries,
 * refreshes, and picking things up again when the tab wakes. Also the essay
 * titles shown in place of file names, and which essay is open.
 */
export function useWorkspaceTree(previewMode: boolean, userEmail: string) {
  const [nodes, setNodes] = useState<WorkspaceNode[]>([]);
  const [docTitles, setDocTitles] = useState<Map<string, string>>(
    () => new Map()
  );
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [treeLoading, setTreeLoading] = useState(!previewMode);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeErrorKind, setTreeErrorKind] =
    useState<WorkspaceFailureKind>("unknown");
  /** Empty tree after wake/stale auth — keep prior nodes and offer Retry. */
  const [treeStale, setTreeStale] = useState(false);
  const [bootSlow, setBootSlow] = useState(false);
  const [bootAttempts, setBootAttempts] = useState(0);
  const [retryInSec, setRetryInSec] = useState<number | null>(null);
  const [offlineEssayId, setOfflineEssayId] = useState<string | null>(null);
  const [dismissedConnectionDialog, setDismissedConnectionDialog] =
    useState(false);
  const bootInFlightRef = useRef(false);
  const bootCancelledRef = useRef(false);
  const bootAttemptsRef = useRef(0);
  const countdownTimerRef = useRef<number | null>(null);
  const slowHintTimerRef = useRef<number | null>(null);
  const nodesRef = useRef<WorkspaceNode[]>([]);
  const activeNodeIdRef = useRef<string | null>(null);
  const titlesRequestRef = useRef(0);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  useEffect(() => {
    activeNodeIdRef.current = activeNodeId;
  }, [activeNodeId]);

  const refreshDocTitles = useCallback(
    (
      list: WorkspaceNode[],
      options?: { onlyIds?: ReadonlySet<string>; localOnly?: boolean }
    ) => {
      const onlyIds = options?.onlyIds;
      if (onlyIds) {
        // Partial refresh: merge, and never cancel a full load in flight.
        if (onlyIds.size === 0) return;
        void loadDocumentTitles(list, { onlyIds }).then((titles) => {
          setDocTitles((prev) => {
            const next = new Map(prev);
            for (const id of onlyIds) {
              const title = titles.get(id);
              if (title) next.set(id, title);
              else next.delete(id);
            }
            return next;
          });
        });
        return;
      }
      const requestId = ++titlesRequestRef.current;
      void loadDocumentTitles(list, options).then((titles) => {
        if (titlesRequestRef.current === requestId) setDocTitles(titles);
      });
    },
    [setDocTitles]
  );

  const refreshTree = useCallback(
    async (opts?: { allowEmptyWipe?: boolean }) => {
      if (previewMode) return false;
      try {
        const list = await listWorkspaceNodes();
        // Stale/missing session often returns [] with no error under RLS —
        // don't blank a tree the user already had loaded.
        if (
          list.length === 0 &&
          nodesRef.current.length > 0 &&
          !opts?.allowEmptyWipe
        ) {
          setTreeStale(true);
          return false;
        }
        // Every autosave bumps the saved essay's updated_at and asks for a
        // refresh. When that is the only difference, keep the current array
        // (no explorer re-render) and skip reloading every essay's title,
        // which downloads the body of every document in the workspace.
        const ignoreId = activeNodeIdRef.current;
        const signature = treeSignature(list, ignoreId);
        if (signature !== treeSignature(nodesRef.current, ignoreId)) {
          // Only re-read titles of essays that are new, were saved
          // elsewhere, or moved (in/out of Trash); a Notes capture or a
          // folder rename doesn't need every essay body again.
          refreshDocTitles(list, {
            onlyIds: changedDocumentIds(nodesRef.current, list, ignoreId),
          });
        }
        setNodes((prev) =>
          treeSignature(prev, ignoreId) === signature ? prev : list
        );
        setTreeError(null);
        setTreeStale(false);
        return true;
      } catch (error) {
        setTreeError(
          error instanceof Error ? error.message : "Could not load files."
        );
        return false;
      }
    },
    [
      previewMode,
      refreshDocTitles,
      setNodes,
      setTreeError,
      setTreeStale,
    ]
  );

  // The open essay asks for a tree refresh after every autosave push (each
  // pause in typing). Its own updated_at is ignored by the tree signature,
  // so coalesce those to one tree read per 10s; explicit actions (create,
  // rename, move…) still call refreshTree directly.
  const treeRefreshThrottleRef = useRef<{
    last: number;
    timer: number | null;
  }>({ last: 0, timer: null });
  const requestTreeRefresh = useCallback(() => {
    const throttle = treeRefreshThrottleRef.current;
    if (throttle.timer != null) return;
    const run = () => {
      throttle.timer = null;
      throttle.last = Date.now();
      void refreshTree();
    };
    const wait = throttle.last + 10_000 - Date.now();
    if (wait <= 0) run();
    else throttle.timer = window.setTimeout(run, wait);
  }, [refreshTree]);
  useEffect(() => {
    const throttle = treeRefreshThrottleRef.current;
    return () => {
      if (throttle.timer != null) window.clearTimeout(throttle.timer);
    };
  }, []);

  /** Revalidate auth after idle tabs (Firefox throttles token refresh). */
  const recoverWorkspace = useCallback(async () => {
    if (previewMode) return;
    if (bootInFlightRef.current) return;
    try {
      await withTimeout(
        (async () => {
          const supabase = createClient();
          const { data: sessionData } = await supabase.auth.getSession();
          if (!sessionData.session) {
            await supabase.auth.refreshSession();
          } else {
            // Nudge refresh so a near-expiry token is renewed on wake.
            const expiresAt = sessionData.session.expires_at ?? 0;
            if (expiresAt * 1000 < Date.now() + 60_000) {
              await supabase.auth.refreshSession();
            }
          }
          const ok = await refreshTree();
          if (!ok && nodesRef.current.length > 0) {
            setTreeStale(true);
          }
        })(),
        WORKSPACE_READ_TIMEOUT_MS
      );
    } catch {
      if (nodesRef.current.length > 0) setTreeStale(true);
    }
  }, [previewMode, refreshTree, setTreeStale]);

  // Remember the open essay across refreshes (skip null so boot can restore).
  useEffect(() => {
    if (previewMode || !activeNodeId) return;
    saveActiveDocumentId(activeNodeId);
  }, [activeNodeId, previewMode]);

  const clearBootTimers = useCallback(() => {
    if (countdownTimerRef.current != null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (slowHintTimerRef.current != null) {
      window.clearTimeout(slowHintTimerRef.current);
      slowHintTimerRef.current = null;
    }
  }, []);

  const openRememberedDocument = useCallback(
    (list: WorkspaceNode[], scratchpadId?: string | null) => {
      const remembered = loadActiveDocumentId();
      const rememberedOk =
        remembered != null &&
        list.some(
          (node) =>
            node.id === remembered &&
            node.kind === "document" &&
            !isInTrash(node.id, list) &&
            (isVaultUnlocked() || !isInVault(node.id, list))
        );
      const openList = isVaultUnlocked()
        ? list
        : list.filter((n) => !isInVault(n.id, list));
      setActiveNodeId((current) => {
        if (current) return current;
        if (rememberedOk) return remembered;
        return pickDefaultOpenDocument(openList, { scratchpadId });
      });
    },
    [setActiveNodeId]
  );

  const hydrateCachedTree = useCallback(() => {
    if (nodesRef.current.length > 0) return;
    const cached = loadCachedWorkspaceTree(userEmail);
    if (!cached?.nodes.length) return;
    setNodes(cached.nodes);
    // Local copies only: boot fetches the real titles right after this.
    refreshDocTitles(cached.nodes, { localOnly: true });
    openRememberedDocument(cached.nodes, cached.scratchpadId);
  }, [openRememberedDocument, refreshDocTitles, setNodes, userEmail]);

  const scheduleBootRetry = useCallback(
    (delaySec: number, retry: () => void) => {
      clearBootTimers();
      let remaining = delaySec;
      setRetryInSec(remaining);
      countdownTimerRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (countdownTimerRef.current != null) {
            window.clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          setRetryInSec(null);
          retry();
          return;
        }
        setRetryInSec(remaining);
      }, 1000);
    },
    [clearBootTimers, setRetryInSec]
  );

  const bootWorkspace = useCallback(async () => {
    if (previewMode) return false;
    if (bootInFlightRef.current) return false;
    bootInFlightRef.current = true;
    clearBootTimers();
    setRetryInSec(null);
    setTreeLoading(true);
    setBootSlow(false);
    slowHintTimerRef.current = window.setTimeout(() => {
      setBootSlow(true);
    }, BOOT_SLOW_HINT_MS);

    hydrateCachedTree();

    let failedKind: WorkspaceFailureKind | null = null;
    try {
      const ids = await ensureDefaultWorkspace();
      const list = await listWorkspaceNodes();
      setNodes(list);
      refreshDocTitles(list);
      openRememberedDocument(list, ids.scratchpadId);
      saveCachedWorkspaceTree(userEmail, list, ids.scratchpadId ?? null);
      setTreeError(null);
      setTreeErrorKind("unknown");
      setTreeStale(false);
      setBootAttempts(0);
      bootAttemptsRef.current = 0;
      setOfflineEssayId(null);
      setDismissedConnectionDialog(false);
      return true;
    } catch (error) {
      const nextAttempts = bootAttemptsRef.current + 1;
      bootAttemptsRef.current = nextAttempts;
      setBootAttempts(nextAttempts);
      failedKind = classifyWorkspaceFailure(error);
      setTreeErrorKind(failedKind);
      setTreeError(
        error instanceof Error
          ? error.message
          : "Could not reach BlogIDE’s cloud workspace."
      );
      if (nodesRef.current.length === 0) {
        const remembered = loadActiveDocumentId();
        if (remembered) {
          void getLocalDoc(remembered).then((local) => {
            if (local) setOfflineEssayId(remembered);
          });
        }
      }
      return false;
    } finally {
      if (slowHintTimerRef.current != null) {
        window.clearTimeout(slowHintTimerRef.current);
        slowHintTimerRef.current = null;
      }
      setBootSlow(false);
      setTreeLoading(false);
      bootInFlightRef.current = false;
      const retryable =
        failedKind === "network" || failedKind === "unknown";
      if (
        !bootCancelledRef.current &&
        retryable &&
        bootAttemptsRef.current > 0
      ) {
        scheduleBootRetry(nextRetryDelaySec(bootAttemptsRef.current), () => {
          void bootWorkspace();
        });
      }
    }
  }, [
    clearBootTimers,
    hydrateCachedTree,
    openRememberedDocument,
    previewMode,
    refreshDocTitles,
    scheduleBootRetry,
    setNodes,
    setTreeError,
    setTreeErrorKind,
    setTreeLoading,
    setTreeStale,
    userEmail,
  ]);

  useEffect(() => {
    if (previewMode) return;
    // Defer: bootWorkspace setStates; sync call in effect trips set-state-in-effect.
    bootCancelledRef.current = false;
    let cancelled = false;
    const id = window.setTimeout(() => {
      if (cancelled) return;
      void bootWorkspace();
    }, 0);
    function onOnline() {
      if (cancelled) return;
      void bootWorkspace();
    }
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      bootCancelledRef.current = true;
      window.clearTimeout(id);
      window.removeEventListener("online", onOnline);
      clearBootTimers();
    };
  }, [previewMode, bootWorkspace, clearBootTimers]);

  useEffect(() => {
    if (previewMode) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    // Coming back from a hidden tab (or the bfcache) always re-reads the
    // tree. A plain window focus (alt-tab while the tab stayed visible)
    // re-reads at most every 30s: each one is a full tree request.
    let wasHidden = false;
    let lastRecoverAt = Date.now();
    function scheduleRecover(force = false) {
      if (document.visibilityState !== "visible") {
        wasHidden = true;
        return;
      }
      if (!force && !wasHidden && Date.now() - lastRecoverAt < 30_000) return;
      wasHidden = false;
      lastRecoverAt = Date.now();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void recoverWorkspace();
      }, 120);
    }
    function onWake() {
      scheduleRecover();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) scheduleRecover(true);
    }

    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [previewMode, recoverWorkspace]);

  return {
    nodes,
    nodesRef,
    docTitles,
    setDocTitles,
    refreshDocTitles,
    activeNodeId,
    setActiveNodeId,
    refreshTree,
    requestTreeRefresh,
    recoverWorkspace,
    bootWorkspace,
    treeLoading,
    treeError,
    treeErrorKind,
    treeStale,
    bootSlow,
    bootAttempts,
    retryInSec,
    offlineEssayId,
    dismissedConnectionDialog,
    setDismissedConnectionDialog,
  };
}
