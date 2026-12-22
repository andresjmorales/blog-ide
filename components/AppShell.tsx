"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  loadLocalPrefs,
  loadRemotePrefs,
  mergePrefs,
  mergeRemotePrefs,
  savePrefs,
  type EditorPrefs,
} from "@/lib/settings";
import { DocumentWorkspace } from "@/components/DocumentWorkspace";
import { SettingsPanel, type SettingsTab } from "@/components/SettingsPanel";
import { WorkspaceConnectionDialog } from "@/components/WorkspaceConnectionDialog";
import { WorkspaceBootSplash } from "@/components/WorkspaceBootSplash";
import { HelpPanel } from "@/components/HelpPanel";
import {
  classifyWorkspaceFailure,
  type WorkspaceFailureKind,
} from "@/lib/workspace/connectionError";
import {
  formatWorkspaceBootLabel,
  nextRetryDelaySec,
  shouldShowConnectionDialog,
} from "@/lib/workspace/bootPolicy";
import {
  loadCachedWorkspaceTree,
  saveCachedWorkspaceTree,
} from "@/lib/workspace/treeCache";
import {
  BOOT_SLOW_HINT_MS,
  OPEN_DOC_FLUSH_TIMEOUT_MS,
  withTimeout,
  WORKSPACE_READ_TIMEOUT_MS,
} from "@/lib/net/timeout";
import { UserMenu } from "@/components/UserMenu";
import { AiSidebar } from "@/components/AiSidebar";
import type { AiSelection } from "@/lib/ai/selection";
import { EditorPrefsProvider } from "@/components/EditorPrefsContext";
import { DocumentSessionProvider } from "@/components/DocumentSessionContext";
import { FileExplorer } from "@/components/FileExplorer";
import { UploadStatusBar } from "@/components/UploadStatusBar";
import { useGithubAutoBackup } from "@/components/useGithubAutoBackup";
import { GitHubMapDialog } from "@/components/GitHubMapDialog";
import { VaultCreateDialog } from "@/components/VaultCreateDialog";
import { VaultUnlockDialog } from "@/components/VaultUnlockDialog";
import {
  ConflictResolverPanel,
  type ConflictResolutionSuccess,
} from "@/components/ConflictResolverPanel";
import { LibraryPanel } from "@/components/LibraryPanel";
import { DockRegion } from "@/components/panels/DockRegion";
import { PanelsMenu } from "@/components/panels/PanelsMenu";
import { FullscreenButton } from "@/components/FullscreenButton";
import { ReloadButton } from "@/components/ReloadButton";
import {
  PersistentPanel,
  usePanelTargets,
} from "@/components/panels/PersistentPanel";
import {
  AppDialogProvider,
  PROMPT_SECONDARY,
  PROMPT_TERTIARY,
  useAppDialog,
} from "@/components/AppDialog";
import type { DeletedFootnote } from "@/lib/markdown/deletedFootnotes";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { deleteLocalDoc, getLocalDoc } from "@/lib/db/indexed";
import {
  fileNameToTitle,
  parseTitle,
  titleToFileName,
  writeTitle,
} from "@/lib/markdown/titleFrontmatter";
import {
  joinFrontmatter,
  newEssayFrontmatter,
  splitFrontmatter,
} from "@/lib/markdown/frontmatter";
import {
  createWorkspaceNode,
  deleteWorkspaceNode,
  ensureDefaultWorkspace,
  listWorkspaceNodes,
  moveWorkspaceNode,
  renameWorkspaceNode,
  setWorkspaceNodeColor,
  setWorkspaceNodePinned,
} from "@/lib/workspace/api";
import { fetchUserVault, type UserVaultRow } from "@/lib/vault/api";
import { VAULT_HISTORY_PURGE, VAULT_SERVER_FEATURE_REASON } from "@/lib/vault/copy";
import {
  crossesVaultBoundary,
  isInVault,
} from "@/lib/vault/membership";
import {
  moveSubtreeOutOfVault,
  moveSubtreeToVault,
  reconcileVault,
  renameVaultDisplay,
} from "@/lib/vault/move";
import {
  decryptTreeNames,
  decryptTreeUrls,
  editorFileNameForNode,
  isVaultNamePlaceholder,
  nodesWithDisplayNames,
  restoredVaultFileName,
} from "@/lib/vault/names";
import {
  getVaultKeys,
  isVaultUnlocked,
  lockVaultNow,
  markVaultActivity,
  startVaultIdleWatch,
  subscribeVaultSession,
  tryRestoreVaultSession,
} from "@/lib/vault/session";
import {
  loadDocumentTitles,
  setTitleFromMarkdown,
} from "@/lib/workspace/docTitles";
import { showErrorToast, showSuccessToast, showToast } from "@/lib/ui/toast";
import {
  workspaceDeleteToastMessage,
  workspaceMoveToastMessage,
} from "@/lib/workspace/actionToast";
import { pickEssayImportFile } from "@/lib/export/document";
import {
  applyBackupImport,
  pickBackupZip,
  prepareBackupImport,
  type PreparedBackupImport,
} from "@/lib/export/backupImport";
import { downloadWorkspaceZip } from "@/lib/export/workspaceZip";
import { importPandocFile } from "@/lib/pandoc/client";
import { listGithubMapNodes, resolveGithubBindings } from "@/lib/github/files";
import {
  githubErrorCopy,
  invalidateGithubTreeCache,
} from "@/lib/github/client";
import {
  fetchGithubFileFromLink,
  GITHUB_IMPORT_LINK_HINT,
} from "@/lib/github/importUrl";
import {
  collectGithubDocumentBodies,
  inspectGithubPush,
  pushWorkspaceToGithubWithStatus,
  showGithubPushToast,
} from "@/lib/github/push";
import { loadGithubMapStatuses } from "@/lib/github/health";
import {
  applyGithubPullToDocument,
  prepareGithubPull,
  type GithubPullFile,
} from "@/lib/github/pull";
import { githubBasename, requireGithubDocumentPath } from "@/lib/github/repo";
import { remapGithubMaps, type GithubPushIssue } from "@/lib/github/status";
import {
  loadGithubSettings,
  saveGithubSettings,
} from "@/lib/github/settings";
import { loadGithubToken } from "@/lib/github/token";
import { startPushbulletCapture } from "@/lib/pushbullet/runtime";
import { startNtfyCapture } from "@/lib/ntfy/runtime";
import { hydrateAccountSecrets } from "@/lib/secrets/client";
import { NOTES_CHANGED_EVENT } from "@/lib/capture/seen";
import type { GithubMapStatus, GithubSyncMap } from "@/lib/github/types";
import { GitHubPullDialog, type GithubPullApply } from "@/components/GitHubPullDialog";
import { gitBlobSha } from "@/lib/github/blobSha";
import { recordGithubSyncBases } from "@/lib/github/syncBase";
import { GitHubDiffDialog } from "@/components/GitHubDiffDialog";
import {
  GitHubPushWarningDialog,
  type GithubPushRemap,
} from "@/components/GitHubPushWarningDialog";
import {
  documentIdsInSubtree,
  collectSubtreeIds,
  getInboxNode,
  getTrashNode,
  isInTrash,
  isSystemFolder,
  listInboxChannels,
  channelDisplayName,
  pickDefaultOpenDocument,
  uniqueSiblingName,
} from "@/lib/workspace/tree";
import {
  loadActiveDocumentId,
  saveActiveDocumentId,
} from "@/lib/workspace/activeDocument";
import type { WorkspaceNode } from "@/lib/workspace/types";
import { classifyConflict } from "@/lib/workspace/conflicts";
import {
  flushSyncQueue,
  formatSyncLabel,
  getSyncStatus,
  openDocument,
  saveLocal,
  subscribeSyncStatus,
  syncDocument,
  type SyncStatus,
} from "@/lib/sync/engine";
import { openPopOut } from "@/lib/pins/popOutStore";
import { PopOutLayer } from "@/components/pins/PopOutLayer";
import { MobilePinViewer } from "@/components/mobile/MobilePinViewer";
import { MobileSurfaceSwitcher } from "@/components/mobile/MobileSurfaceSwitcher";
import { ShellChat } from "@/components/shell/ShellChat";
import { useUnreadNotes } from "@/components/shell/useUnreadNotes";
import { saveEnrichedLibraryLink } from "@/lib/citations/libraryCite";
import {
  findLibraryLinkByUrl,
  hydrateLibraryFromCloud,
} from "@/lib/library/sessionLibrary";
import {
  extractSharedUrl,
  isMobileSurface,
  loadLastMobileSurface,
  parseSurfaceParam,
  resolveStartSurface,
  saveLastMobileSurface,
  sharedLinkTitle,
  SURFACE_HISTORY_KEY,
  SURFACE_PARAM,
  type MobileSurface,
} from "@/lib/mobile/surface";
import {
  closeDockablePanelPin,
  isDockablePanelPinOpen,
  openShellPin,
  openToolPanelPin,
} from "@/lib/pins/pinStore";
import {
  closePanel,
  dockHasVisiblePanels,
  movePanel,
  PANEL_LABELS,
  popInPanel,
  popOutPanel,
  setActiveTab,
  setDockSize,
  showPanel,
  togglePanel,
  type DockSide,
  type PanelId,
  type PanelLayout,
} from "@/lib/panels/layout";
import { OPEN_LIBRARY_CITE_EVENT } from "@/lib/citations/openLibraryCite";
import { notifyActiveSiteUrl, setAccountSiteUrl } from "@/lib/siteRelative";
import { QuickOpen } from "@/components/QuickOpen";
import { requestEssayFind } from "@/lib/editor/essayFindRequest";
import { OwnerCommentsPanel } from "@/components/comments/OwnerComments";
import {
  COMMENTS_PANEL_EVENT,
  type CommentsPanelRequest,
} from "@/lib/comments/panelBridge";

const MIN_PANEL = 180;
const MAX_PANEL = 480;
const MIN_SHELL = 140;
const MAX_SHELL = 480;
const MD_BREAKPOINT = 768;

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

const noopSubscribe = () => () => {};

/** False during SSR and the hydration render, true afterwards. */
function useHydrated() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
}

function subscribeMobileViewport(onStoreChange: () => void) {
  const mq = window.matchMedia(`(max-width: ${MD_BREAKPOINT - 1}px)`);
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getMobileViewport() {
  return window.matchMedia(`(max-width: ${MD_BREAKPOINT - 1}px)`).matches;
}

/** True when viewport is below the md breakpoint (phone / small tablet). */
function useIsMobileViewport() {
  return useSyncExternalStore(
    subscribeMobileViewport,
    getMobileViewport,
    () => false
  );
}

/** Launch params the app consumes once: shortcut surface + Android share. */
const LAUNCH_PARAMS = [SURFACE_PARAM, "url", "text", "title"] as const;

function historySurface(state: unknown): MobileSurface | null {
  const value = (state as Record<string, unknown> | null)?.[
    SURFACE_HISTORY_KEY
  ];
  return isMobileSurface(value) ? value : null;
}

/** Share-sheet link → Library. Returns false when nothing usable was shared. */
async function saveSharedLink(params: URLSearchParams): Promise<boolean> {
  const fields = {
    url: params.get("url"),
    text: params.get("text"),
    title: params.get("title"),
  };
  const url = extractSharedUrl(fields);
  if (!url) return false;
  try {
    await hydrateLibraryFromCloud();
    if (findLibraryLinkByUrl(url)) {
      showToast("Already in your Library.");
      return true;
    }
    await saveEnrichedLibraryLink({ url, title: sharedLinkTitle(fields, url) });
    showSuccessToast("Saved to Library.", undefined, "library-share");
  } catch (error) {
    showErrorToast(error, "Could not save the shared link.", "library-share");
  }
  return true;
}

function useSyncStatusLabel() {
  const [status, setStatus] = useState<SyncStatus>(getSyncStatus);
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => subscribeSyncStatus(setStatus), []);
  // Refresh relative "Synced 6h30m ago" without waiting for another sync event.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // nowTick forces a re-read of relative times ("just now" → "1m ago").
  void nowTick;
  return { status, label: formatSyncLabel(status) };
}

/**
 * Debounce conflict / sync banners so brief races (set then clear within
 * a few hundred ms) never paint a flash of amber.
 */
function useStableSyncBanner(status: SyncStatus, delayMs = 400) {
  const [confirmed, setConfirmed] = useState<{
    message: string;
    conflictCopyId: string | null;
  } | null>(null);

  useEffect(() => {
    // Always defer setState (timeout) — sync setState-in-effect trips lint.
    if (!status.message) {
      const id = window.setTimeout(() => setConfirmed(null), 0);
      return () => window.clearTimeout(id);
    }
    const id = window.setTimeout(() => {
      setConfirmed({
        message: status.message!,
        conflictCopyId: status.conflictCopyId,
      });
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [status.message, status.conflictCopyId, delayMs]);

  // Hide immediately when the source message clears (don't wait on state).
  if (!status.message) return null;
  if (!confirmed || confirmed.message !== status.message) return null;
  return {
    message: status.message,
    conflictCopyId: status.conflictCopyId,
  };
}

export function AppShell({
  userEmail,
  displayName,
  avatarUrl,
}: {
  userEmail: string;
  displayName?: string;
  avatarUrl?: string | null;
}) {
  return (
    <AppDialogProvider>
      <AppShellContent
        userEmail={userEmail}
        displayName={displayName}
        avatarUrl={avatarUrl}
      />
    </AppDialogProvider>
  );
}

function AppShellContent({
  userEmail,
  displayName,
  avatarUrl: initialAvatarUrl = null,
}: {
  userEmail: string;
  displayName?: string;
  avatarUrl?: string | null;
}) {
  const router = useRouter();
  const previewMode = !isSupabaseConfigured() || userEmail === "not signed in";
  const [storedPrefs, setPrefs] = useState(() =>
    mergePrefs(typeof window === "undefined" ? {} : loadLocalPrefs())
  );
  const hydrated = useHydrated();
  const isMobile = useIsMobileViewport();
  // Always merge defaults so new keys (e.g. allowMarkdownOnly) stay defined
  // even when localStorage / in-memory state predates them.
  const prefs = mergePrefs(hydrated ? storedPrefs : {});
  // Editor link marks render outside React; give them the main site before
  // the editor below renders (idempotent, so safe to do during render).
  setAccountSiteUrl(prefs.siteUrl);
  const dragging = useRef<"left" | "right" | "shell" | null>(null);
  const prefsRef = useRef(storedPrefs);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("account");
  const [helpOpen, setHelpOpen] = useState(false);
  // Mobile drawers are session-local and default closed: phones open to a
  // clean editor, and toggling them never rewrites the synced desktop layout.
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [mobileCommentsOpen, setMobileCommentsOpen] = useState(false);
  // Phones show one full-screen surface; the Editor stays mounted underneath.
  const [mobileSurface, setMobileSurfaceState] =
    useState<MobileSurface>("editor");
  // AI / Library mount on first visit, then stay mounted so a chat or search
  // survives switching away.
  const [visitedSurfaces, setVisitedSurfaces] = useState<
    ReadonlySet<MobileSurface>
  >(() => new Set(["editor"]));
  const [shellRefreshKey, setShellRefreshKey] = useState(0);
  const getMarkdownForAiRef = useRef<() => string | null>(() => null);
  const applyMarkdownRef = useRef<(markdown: string) => void>(() => {});
  const getSelectionForAiRef = useRef<() => AiSelection | null>(() => null);
  const applySelectionForAiRef = useRef<
    (markdown: string, selection: AiSelection) => boolean
  >(() => false);
  const flushDocumentRef = useRef<() => Promise<void>>(async () => {});
  const [githubMapOpen, setGithubMapOpen] = useState(false);
  const [githubMapInitial, setGithubMapInitial] = useState<{
    nodeId: string;
    existing: GithubSyncMap | null;
    defaultRepo: string;
    defaultBranch: string;
  } | null>(null);
  const [githubStatuses, setGithubStatuses] = useState<GithubMapStatus[]>([]);
  const [githubEpoch, setGithubEpoch] = useState(0);
  const [pullOpen, setPullOpen] = useState(false);
  const [pullFiles, setPullFiles] = useState<GithubPullFile[]>([]);
  const [diffNodeId, setDiffNodeId] = useState<string | null>(null);
  const [diffFile, setDiffFile] = useState<GithubPullFile | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [pullUnmapped, setPullUnmapped] = useState<
    Array<{ repo: string; branch: string; path: string; looksLike?: string }>
  >([]);
  const [pullBusy, setPullBusy] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);
  const [pushWarnOpen, setPushWarnOpen] = useState(false);
  const [pushIssues, setPushIssues] = useState<GithubPushIssue[]>([]);
  const [pushScope, setPushScope] = useState<"workspace" | { nodeId: string }>(
    "workspace"
  );
  const [pushBusy, setPushBusy] = useState(false);
  const [deletedFootnotes, setDeletedFootnotes] = useState<DeletedFootnote[]>(
    []
  );
  const restoreRef = useRef<(id: string) => void>(() => {});
  const dismissRef = useRef<(id: string) => void>(() => {});

  const [nodes, setNodes] = useState<WorkspaceNode[]>([]);
  const vaultUnlocked = useSyncExternalStore(
    subscribeVaultSession,
    isVaultUnlocked,
    () => false
  );
  const [vaultNames, setVaultNames] = useState<Map<string, string>>(
    () => new Map()
  );
  const [vaultUrls, setVaultUrls] = useState<Map<string, string>>(
    () => new Map()
  );
  const [createVaultOpen, setCreateVaultOpen] = useState(false);
  const [unlockVaultOpen, setUnlockVaultOpen] = useState(false);
  const [vaultRow, setVaultRow] = useState<UserVaultRow | null>(null);
  const githubMapNodes = useMemo(
    () => listGithubMapNodes(nodesWithDisplayNames(nodes, vaultNames)),
    [nodes, vaultNames]
  );
  const notesChannels = useMemo(
    () =>
      listInboxChannels(nodes).map((node) => ({
        id: node.id,
        name: channelDisplayName(node),
      })),
    [nodes]
  );
  const notesChannelKey = notesChannels
    .map((channel) => `${channel.id}:${channel.name}`)
    .join("|");
  const githubByNode = useMemo(() => {
    const map = new Map<string, GithubMapStatus>();
    for (const status of githubStatuses) {
      if (!status.stale) map.set(status.nodeId, status);
    }
    return map;
  }, [githubStatuses]);
  const [docTitles, setDocTitles] = useState<Map<string, string>>(
    () => new Map()
  );
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [resolverCopyId, setResolverCopyId] = useState<string | null>(null);
  const [dismissedConflictId, setDismissedConflictId] = useState<string | null>(
    null
  );
  const [documentReloadKey, setDocumentReloadKey] = useState(0);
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
  const pushbulletSessionRef = useRef<ReturnType<
    typeof startPushbulletCapture
  > | null>(null);
  const titlesRequestRef = useRef(0);
  const { status: syncStatus, label: syncLabel } = useSyncStatusLabel();
  const syncBanner = useStableSyncBanner(syncStatus);
  const dialog = useAppDialog();
  const {
    targets: panelTargets,
    register: registerPanelSlot,
    unregister: unregisterPanelSlot,
  } = usePanelTargets();
  const [accountName, setAccountName] = useState(displayName?.trim() ?? "");
  const [accountAvatarUrl, setAccountAvatarUrl] = useState<string | null>(
    initialAvatarUrl
  );
  const resolvedName =
    accountName.trim() ||
    displayName?.trim() ||
    (previewMode ? "Preview" : userEmail.split("@")[0] || "Account");
  const [quickOpen, setQuickOpen] = useState(false);
  // Ctrl/Cmd+P, as in other editors. Printing stays in the Publish menu.
  useEffect(() => {
    if (previewMode) return;
    function onKeyDown(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== "p") return;
      event.preventDefault();
      setQuickOpen((open) => !open);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [previewMode]);
  const activeNode = nodes.find((n) => n.id === activeNodeId) ?? null;
  const activeConflict = useMemo(
    () => (activeNode ? classifyConflict(activeNode) : null),
    [activeNode]
  );
  const resolverCopyNode =
    nodes.find((node) => node.id === resolverCopyId) ?? null;
  const resolverOriginNode = resolverCopyNode?.conflict_of
    ? nodes.find((node) => node.id === resolverCopyNode.conflict_of) ?? null
    : null;

  useEffect(() => {
    prefsRef.current = storedPrefs;
  }, [storedPrefs]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  useEffect(() => {
    activeNodeIdRef.current = activeNodeId;
  }, [activeNodeId]);

  useEffect(() => {
    if (previewMode) return;
    void tryRestoreVaultSession();
  }, [previewMode]);

  useEffect(() => {
    if (!vaultUnlocked) {
      const id = window.setTimeout(() => {
        setVaultNames(new Map());
        setVaultUrls(new Map());
      }, 0);
      return () => window.clearTimeout(id);
    }
    const keys = getVaultKeys();
    if (!keys) return;
    let cancelled = false;
    void Promise.all([
      decryptTreeNames(nodes, keys.dek),
      decryptTreeUrls(nodes, keys.dek),
    ]).then(([names, urls]) => {
      if (cancelled) return;
      setVaultNames(names);
      setVaultUrls(urls);
    });
    return () => {
      cancelled = true;
    };
  }, [vaultUnlocked, nodes]);

  const handleLockVault = useCallback(async () => {
    try {
      await lockVaultNow({
        nodes: nodesRef.current,
        email: userEmail,
        clearTitles: (ids) => {
          setDocTitles((prev) => {
            const next = new Map(prev);
            for (const id of ids) next.delete(id);
            return next;
          });
        },
      });
      setVaultNames(new Map());
      setVaultUrls(new Map());
      const list = nodesRef.current;
      setActiveNodeId((current) => {
        if (!current || !isInVault(current, list)) return current;
        const visible = list.filter(
          (n) =>
            n.kind === "document" &&
            !isInVault(n.id, list) &&
            !isInTrash(n.id, list)
        );
        return pickDefaultOpenDocument(visible) ?? null;
      });
    } catch (error) {
      showErrorToast(error, "Could not lock the vault.");
    }
  }, [userEmail, setDocTitles, setActiveNodeId]);

  const openCreateVault = useCallback(() => {
    setSettingsOpen(false);
    window.setTimeout(() => setCreateVaultOpen(true), 0);
  }, [setSettingsOpen, setCreateVaultOpen]);

  useEffect(() => {
    if (!vaultUnlocked) return;
    return startVaultIdleWatch(() => {
      void handleLockVault();
    });
  }, [vaultUnlocked, handleLockVault]);

  useEffect(() => {
    if (!vaultUnlocked) return;
    function onAct() {
      markVaultActivity();
    }
    window.addEventListener("pointerdown", onAct);
    window.addEventListener("keydown", onAct);
    return () => {
      window.removeEventListener("pointerdown", onAct);
      window.removeEventListener("keydown", onAct);
    };
  }, [vaultUnlocked]);

  useEffect(() => {
    if (previewMode) return;
    void hydrateAccountSecrets();
  }, [previewMode]);

  useEffect(() => {
    if (previewMode) return;
    const session = startPushbulletCapture(() => nodesRef.current);
    pushbulletSessionRef.current = session;
    const ntfy = startNtfyCapture();
    return () => {
      session.stop();
      ntfy.stop();
      pushbulletSessionRef.current = null;
    };
  }, [previewMode]);

  useEffect(() => {
    pushbulletSessionRef.current?.channelsChanged();
  }, [notesChannelKey]);

  useEffect(() => {
    function onNotesChanged() {
      setShellRefreshKey((k) => k + 1);
    }
    window.addEventListener(NOTES_CHANGED_EVENT, onNotesChanged);
    return () => {
      window.removeEventListener(NOTES_CHANGED_EVENT, onNotesChanged);
    };
  }, []);

  const refreshGithubStatuses = useCallback(async () => {
    if (previewMode) return;
    try {
      const settings = await loadGithubSettings({ cached: true });
      const statuses = await loadGithubMapStatuses({
        nodes: nodesRef.current,
        settings,
        token: loadGithubToken() || null,
      });
      setGithubStatuses(statuses);
    } catch {
      // Mapping badges are advisory; a failed check shouldn't block the editor.
    }
  }, [previewMode]);

  useEffect(() => {
    if (previewMode) return;
    const timer = window.setTimeout(() => {
      void refreshGithubStatuses();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [previewMode, nodes, githubEpoch, refreshGithubStatuses]);

  const bumpGithubEpoch = useCallback(() => setGithubEpoch((value) => value + 1), []);
  useGithubAutoBackup(!previewMode, bumpGithubEpoch);

  // Commits made outside BlogIDE: re-read GitHub when the tab comes back
  // into focus (at most once a minute) so the "new on GitHub" badge shows.
  useEffect(() => {
    if (previewMode) return;
    let last = Date.now();
    function onFocus() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - last < 60_000) return;
      last = Date.now();
      invalidateGithubTreeCache();
      void refreshGithubStatuses();
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [previewMode, refreshGithubStatuses]);

  const update = useCallback((patch: Partial<EditorPrefs>, persist = true) => {
    setPrefs((p) => {
      // Remerge defaults so newly added pref keys are never undefined on
      // long-lived state / older localStorage blobs (controlled inputs).
      const next = mergePrefs({ ...p, ...patch });
      if (persist) savePrefs(next);
      return next;
    });
  }, []);

  // Prefs were saved to the account but only ever read from this browser,
  // so a new device started blank. Pull the account copy once per sign-in.
  useEffect(() => {
    if (previewMode) return;
    let cancelled = false;
    void loadRemotePrefs().then((remote) => {
      if (cancelled || !remote) return;
      setPrefs((current) => {
        const next = mergePrefs(mergeRemotePrefs(current, remote));
        savePrefs(next);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [previewMode, userEmail]);

  useEffect(() => {
    notifyActiveSiteUrl();
  }, [prefs.siteUrl]);

  const panelLayout = prefs.panelLayout;

  const commitLayout = useCallback(
    (next: PanelLayout, persist = true) => {
      update(
        {
          panelLayout: next,
          leftWidth: next.sizes.left,
          rightWidth: next.sizes.right,
          shellHeight: next.sizes.bottom,
          leftOpen: next.visible.files,
          rightOpen: next.visible.ai,
          shellOpen: next.visible.shell,
        },
        persist
      );
    },
    [update]
  );

  /** Keep in-memory pin windows aligned with persisted layout.floating. */
  const syncFloatingPins = useCallback((layout: PanelLayout) => {
    for (const id of ["files", "ai", "shell", "library", "comments"] as PanelId[]) {
      const shouldFloat = layout.floating.includes(id);
      const open = isDockablePanelPinOpen(id);
      if (shouldFloat === open) continue;
      if (shouldFloat) {
        if (id === "shell") openShellPin();
        else openToolPanelPin(id, PANEL_LABELS[id]);
      } else {
        closeDockablePanelPin(id);
      }
    }
  }, []);

  const applyLayout = useCallback(
    (next: PanelLayout, persist = true) => {
      syncFloatingPins(next);
      commitLayout(next, persist);
    },
    [commitLayout, syncFloatingPins]
  );

  useEffect(() => {
    function onOpenLibraryCite() {
      if (isDockablePanelPinOpen("library")) {
        openToolPanelPin("library", PANEL_LABELS.library);
        return;
      }
      applyLayout(showPanel(prefsRef.current.panelLayout, "library"));
    }
    window.addEventListener(OPEN_LIBRARY_CITE_EVENT, onOpenLibraryCite);
    return () => {
      window.removeEventListener(OPEN_LIBRARY_CITE_EVENT, onOpenLibraryCite);
    };
  }, [applyLayout]);

  useEffect(() => {
    function onCommentsPanel(event: Event) {
      const action = (event as CustomEvent<CommentsPanelRequest>).detail;
      if (isMobile) {
        setMobileCommentsOpen((open) => (action === "show" ? true : !open));
        return;
      }
      if (isDockablePanelPinOpen("comments")) {
        openToolPanelPin("comments", PANEL_LABELS.comments);
        return;
      }
      const layout = prefsRef.current.panelLayout;
      if (action === "show") {
        const shown =
          layout.visible.comments &&
          layout.docks[layout.home.comments]?.includes("comments") &&
          layout.active[layout.home.comments] === "comments";
        if (!shown) applyLayout(showPanel(layout, "comments"));
        return;
      }
      applyLayout(togglePanel(layout, "comments"));
    }
    window.addEventListener(COMMENTS_PANEL_EVENT, onCommentsPanel);
    return () => window.removeEventListener(COMMENTS_PANEL_EVENT, onCommentsPanel);
  }, [applyLayout, isMobile]);

  // Prefs restore floating ids across refresh; pin windows are session-only
  // until this runs and re-opens them.
  const floatingKey = panelLayout.floating.join("|");
  useEffect(() => {
    syncFloatingPins(panelLayout);
    // Membership of floating panels only — not dock sizes / active tabs.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- floatingKey
  }, [floatingKey, syncFloatingPins]);

  const bumpShellRefresh = useCallback(() => {
    setShellRefreshKey((k) => k + 1);
  }, [setShellRefreshKey]);

  const showMobileSurface = useCallback((surface: MobileSurface) => {
    setMobileSurfaceState(surface);
    setVisitedSurfaces((prev) =>
      prev.has(surface) ? prev : new Set(prev).add(surface)
    );
    saveLastMobileSurface(surface);
  }, [setMobileSurfaceState, setVisitedSurfaces]);

  /**
   * Header switcher. Leaving the Editor pushes one history entry (swapped in
   * place between Notes / AI / Library), so Android Back returns to the
   * Editor instead of closing the app.
   */
  const switchMobileSurface = useCallback(
    (next: MobileSurface) => {
      setMobileLeftOpen(false);
      const state = (window.history.state ?? {}) as Record<string, unknown>;
      const current = historySurface(state);
      const onSurfaceEntry = current != null && current !== "editor";
      if (next === "editor") {
        // popstate below lands us on the Editor.
        if (onSurfaceEntry) window.history.back();
        else showMobileSurface("editor");
        return;
      }
      if (current === next) {
        showMobileSurface(next);
        return;
      }
      const entry = { ...state, [SURFACE_HISTORY_KEY]: next };
      if (onSurfaceEntry) window.history.replaceState(entry, "");
      else window.history.pushState(entry, "");
      showMobileSurface(next);
    },
    [setMobileLeftOpen, showMobileSurface]
  );

  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      showMobileSurface(historySurface(event.state) ?? "editor");
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [showMobileSurface]);

  // Once per load: home-screen shortcuts (?surface=notes), Android shares
  // (?url= / ?text=), then the Start-on preference. Launch params are
  // stripped so a reload doesn't re-save the link.
  const launchHandled = useRef(false);
  useEffect(() => {
    if (!hydrated || launchHandled.current) return;
    launchHandled.current = true;
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const hadParams = LAUNCH_PARAMS.some((key) => params.has(key));
    let requested = parseSurfaceParam(params.get(SURFACE_PARAM));
    const sharing = params.has("url") || params.has("text");
    if (sharing) {
      void saveSharedLink(new URLSearchParams(params));
      requested = "library";
    }
    const existing = historySurface(window.history.state);
    if (hadParams) {
      for (const key of LAUNCH_PARAMS) params.delete(key);
      const state = { ...(window.history.state ?? {}) } as Record<
        string,
        unknown
      >;
      delete state[SURFACE_HISTORY_KEY];
      window.history.replaceState(state, "", url.pathname + url.search + url.hash);
    }

    if (!getMobileViewport()) {
      if (requested && requested !== "editor") {
        const panel: PanelId = requested === "notes" ? "shell" : requested;
        applyLayout(showPanel(panelLayout, panel));
      }
      return;
    }

    // A reload keeps its history entry: stay on that surface.
    if (!hadParams && existing) {
      showMobileSurface(existing);
      return;
    }
    const start = resolveStartSurface({
      param: requested,
      start: prefs.mobileStartSurface,
      last: loadLastMobileSurface(),
    });
    if (start !== "editor") {
      window.history.pushState(
        { ...(window.history.state ?? {}), [SURFACE_HISTORY_KEY]: start },
        ""
      );
    }
    showMobileSurface(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- launch only
  }, [hydrated]);

  const handlePopInPanel = useCallback(
    (panelId: PanelId, side: DockSide) => {
      applyLayout(
        popInPanel(prefsRef.current.panelLayout, panelId, side)
      );
    },
    [applyLayout]
  );

  const handleFloatClosed = useCallback(
    (panelId: PanelId) => {
      commitLayout(closePanel(prefsRef.current.panelLayout, panelId));
    },
    [commitLayout]
  );

  const registerDeletedActions = useCallback(
    (actions: {
      restore: (id: string) => void;
      dismiss: (id: string) => void;
    }) => {
      restoreRef.current = actions.restore;
      dismissRef.current = actions.dismiss;
    },
    []
  );

  const sessionValue = useMemo(
    () => ({
      deletedFootnotes,
      restoreDeletedFootnote: (id: string) => restoreRef.current(id),
      dismissDeletedFootnote: (id: string) => dismissRef.current(id),
    }),
    [deletedFootnotes]
  );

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

  const handleExplorerTitleChange = useCallback(
    (nodeId: string, title: string) => {
      setDocTitles((prev) => {
        const next = new Map(prev);
        next.set(nodeId, title);
        return next;
      });
    },
    [setDocTitles]
  );

  const handleDocumentLoaded = useCallback(
    (markdown: string) => {
      if (!activeNodeId) return;
      setDocTitles((prev) => setTitleFromMarkdown(prev, activeNodeId, markdown));
    },
    [activeNodeId, setDocTitles]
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

  const restoringVaultNamesRef = useRef(false);
  useEffect(() => {
    if (previewMode || !vaultUnlocked) return;
    if (restoringVaultNamesRef.current) return;
    const overlay = new Map(vaultNames);
    const work: Array<{ node: WorkspaceNode; fileName: string }> = [];
    for (const item of nodes) {
      if (!isInVault(item.id, nodes) || item.system_key === "vault") continue;
      const stored = overlay.get(item.id) ?? item.name;
      const recovered = restoredVaultFileName(stored, docTitles.get(item.id));
      if (!recovered) continue;
      const named = nodesWithDisplayNames(nodes, overlay);
      const fileName = uniqueSiblingName(
        named,
        item.parent_id,
        recovered,
        item.id
      );
      work.push({ node: item, fileName });
      overlay.set(item.id, fileName);
    }
    if (work.length === 0) return;
    restoringVaultNamesRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        for (const item of work) {
          if (cancelled) return;
          await renameVaultDisplay(item.node, item.fileName, item.node.url);
        }
        if (!cancelled) await refreshTree();
      } finally {
        restoringVaultNamesRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    previewMode,
    vaultUnlocked,
    vaultNames,
    docTitles,
    nodes,
    refreshTree,
  ]);

  const vaultReconcileRef = useRef(false);
  useEffect(() => {
    if (!vaultUnlocked) {
      vaultReconcileRef.current = false;
      return;
    }
    if (previewMode || vaultReconcileRef.current) return;
    if (nodes.length === 0) return;
    vaultReconcileRef.current = true;
    void (async () => {
      const keys = getVaultKeys();
      if (!keys) return;
      try {
        const names = await decryptTreeNames(nodesRef.current, keys.dek);
        const messages = await reconcileVault(nodesRef.current, names);
        if (messages.length > 0) {
          await refreshTree();
          for (const message of messages.slice(0, 3)) {
            showToast({ tone: "info", message, replaceKey: "vault-reconcile" });
          }
        }
      } catch {
        vaultReconcileRef.current = false;
      }
    })();
  }, [vaultUnlocked, previewMode, nodes.length, refreshTree]);

  function handleReviewConflict(copyId: string) {
    setResolverCopyId(copyId);
  }

  const refreshedConflictRef = useRef<string | null>(null);
  useEffect(() => {
    const copyId = syncStatus.conflictCopyId;
    if (!copyId || refreshedConflictRef.current === copyId) return;
    refreshedConflictRef.current = copyId;
    void refreshTree();
  }, [syncStatus.conflictCopyId, refreshTree]);

  async function handleConflictResolved(result: ConflictResolutionSuccess) {
    setDismissedConflictId(result.copyId);
    if (result.resolution === "keep_both") {
      setActiveNodeId(result.copyId);
    } else {
      setActiveNodeId(result.originId);
      // Clean drafts fetch the authoritative RPC result; genuinely newer
      // local typing remains dirty and is never discarded by resolution UI.
      setDocumentReloadKey((key) => key + 1);
    }
    await refreshTree();
  }

  /** Revalidate auth after idle tabs (Firefox throttles token refresh). */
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

  // Anchor the header/toolbar: the app scrolls in inner panes, so lock the
  // page itself while the shell is mounted.
  useEffect(() => {
    document.documentElement.classList.add("app-shell-lock");
    return () => document.documentElement.classList.remove("app-shell-lock");
  }, []);

  // iOS ignores interactive-widget=resizes-content: when the keyboard opens
  // it pans the page instead, sliding the header off-screen. Track the
  // visual viewport height into --app-height (the shell root uses it) and
  // undo any pan, so the caret scrolls inside the editor pane instead.
  useEffect(() => {
    if (!isMobile) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    function apply() {
      if (!viewport) return;
      root.style.setProperty("--app-height", `${Math.round(viewport.height)}px`);
      if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
      // Space the keyboard covers at the bottom of the layout viewport, so
      // fixed bottom sheets (the footnote card) can sit above it.
      const inset = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop)
      );
      root.style.setProperty("--keyboard-inset", `${inset}px`);
    }
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--keyboard-inset");
    };
  }, [isMobile]);

  // Ask the browser to exempt this origin from storage eviction — Safari
  // purges script-writable storage (incl. IndexedDB drafts) after ~7 days
  // without a visit otherwise. Best-effort; browsers may ignore it.
  useEffect(() => {
    if (previewMode) return;
    try {
      void navigator.storage?.persist?.();
    } catch {
      // Older browsers without the Storage API.
    }
  }, [previewMode]);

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

  useEffect(() => {
    function onMove(e: PointerEvent) {
      if (!dragging.current) return;
      if (dragging.current === "left") {
        const w = Math.min(MAX_PANEL, Math.max(MIN_PANEL, e.clientX));
        setPrefs((p) => ({
          ...p,
          leftWidth: w,
          panelLayout: setDockSize(p.panelLayout, "left", w),
        }));
      } else if (dragging.current === "right") {
        const w = Math.min(
          MAX_PANEL,
          Math.max(MIN_PANEL, window.innerWidth - e.clientX)
        );
        setPrefs((p) => ({
          ...p,
          rightWidth: w,
          panelLayout: setDockSize(p.panelLayout, "right", w),
        }));
      } else if (dragging.current === "shell") {
        const h = Math.min(
          MAX_SHELL,
          Math.max(MIN_SHELL, window.innerHeight - e.clientY)
        );
        setPrefs((p) => ({
          ...p,
          shellHeight: h,
          panelLayout: setDockSize(p.panelLayout, "bottom", h),
        }));
      }
    }
    function onUp() {
      if (dragging.current) {
        dragging.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        savePrefs(prefsRef.current);
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  function startDrag(side: "left" | "right" | "shell") {
    dragging.current = side;
    document.body.style.cursor =
      side === "shell" ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";
  }

  async function signOut() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  async function exportAll() {
    if (previewMode) return;
    const choice = await dialog.confirmWithCheckbox({
      title: "Export all essays",
      message:
        "Downloads every essay outside the Trash as a .zip, in its folders, with the images you uploaded to BlogIDE. Links and images on your site (/writing/…) become full URLs on it.",
      checkbox: {
        label:
          "Also download images hosted on your site, so the zip has everything needed to host the essays somewhere else. Slower.",
      },
      confirmLabel: "Export",
    });
    if (!choice) return;
    if (choice.checked) {
      showToast({ tone: "info", message: "Downloading images…", replaceKey: "export-zip" });
    }
    try {
      const { fileCount: count, siteImagesFailed } = await downloadWorkspaceZip({
        siteUrl: prefs.siteUrl,
        includeSiteImages: choice.checked,
      });
      if (count === 0) {
        showToast({
          tone: "info",
          message: "No essays outside the Trash yet.",
          replaceKey: "export-zip",
        });
      } else {
        const failed = siteImagesFailed
          ? ` ${siteImagesFailed} image${siteImagesFailed === 1 ? "" : "s"} could not be downloaded from your site and stay as links.`
          : "";
        showSuccessToast(
          `Exported ${count} essay${count === 1 ? "" : "s"}.${failed}`,
          undefined,
          "export-zip"
        );
      }
    } catch (error) {
      showErrorToast(error, "Could not build the export archive.", "export-zip");
    }
  }

  async function importBackup() {
    if (previewMode) return;
    const file = await pickBackupZip();
    if (!file) return;
    let prepared: PreparedBackupImport;
    try {
      prepared = await prepareBackupImport(file);
    } catch (error) {
      showErrorToast(error, "Could not read that backup.", "import-backup");
      return;
    }
    const { create, copy, unchanged } = prepared.counts;
    if (create + copy === 0) {
      showToast({
        tone: "info",
        message: `All ${unchanged} essay${unchanged === 1 ? " is" : "s are"} already here, unchanged.`,
        replaceKey: "import-backup",
      });
      return;
    }
    const lines = [
      create ? `${create} new essay${create === 1 ? "" : "s"} will be added.` : "",
      copy
        ? `${copy} essay${copy === 1 ? " differs" : "s differ"} from the one at the same path; the backup version is added beside it as a copy. Nothing is overwritten.`
        : "",
      unchanged ? `${unchanged} already here, unchanged, will be skipped.` : "",
    ].filter(Boolean);
    const ok = await dialog.confirm({
      title: "Import backup",
      message: lines.join(" "),
      confirmLabel: "Import",
    });
    if (!ok) return;
    showToast({ tone: "info", message: "Importing backup…", replaceKey: "import-backup" });
    try {
      const result = await applyBackupImport(prepared);
      await refreshTree();
      bumpShellRefresh();
      const parts = [
        result.created ? `${result.created} added` : "",
        result.copies ? `${result.copies} added as copies` : "",
        result.unchanged ? `${result.unchanged} unchanged` : "",
        result.skippedVault ? `${result.skippedVault} skipped (unlock the Vault to import them)` : "",
        result.missingImages
          ? `${result.missingImages} image${result.missingImages === 1 ? "" : "s"} could not be restored`
          : "",
      ].filter(Boolean);
      showSuccessToast(`Imported backup: ${parts.join(", ")}.`, undefined, "import-backup");
    } catch (error) {
      await refreshTree();
      showErrorToast(error, "Could not finish the import. Essays added so far were kept.", "import-backup");
    }
  }

  async function handleNewDocument(parentId: string | null) {
    if (previewMode) return;
    const name = await dialog.prompt({
      title: "New essay",
      message: "Title for the essay (also used as the file name).",
      defaultValue: "Untitled",
      confirmLabel: "Create",
      secondaryLabel: "Import from file (.md, .txt, .docx)",
      tertiaryLabel: "Import from GitHub (.md link)",
    });
    if (name === PROMPT_SECONDARY) {
      await handleImportDocument(parentId);
      return;
    }
    if (name === PROMPT_TERTIARY) {
      await handleImportFromGithub(parentId);
      return;
    }
    if (!name?.trim()) return;
    const title = name.trim().replace(/\.md$/i, "");
    const named = nodesWithDisplayNames(nodes, vaultNames);
    const fileName = uniqueSiblingName(named, parentId, titleToFileName(title));
    const encrypt = Boolean(parentId && isInVault(parentId, nodes));
    if (encrypt && !isVaultUnlocked()) {
      showErrorToast("Unlock the vault to create an essay there.");
      return;
    }
    try {
      const id = await createWorkspaceNode({
        kind: "document",
        name: fileName,
        parentId,
        // Title lives in frontmatter + the Title field — not as Heading 1.
        markdown: newEssayFrontmatter(title),
        encrypt,
      });
      await refreshTree();
      setActiveNodeId(id);
    } catch (error) {
      showErrorToast(error, "Could not create document.");
    }
  }

  async function handleNewChannel() {
    if (previewMode) return;
    const inboxId = getInboxNode(nodes)?.id;
    if (!inboxId) {
      showToast({
        tone: "error",
        message: "Notes folder is not ready yet.",
      });
      return;
    }
    const name = await dialog.prompt({
      title: "New channel",
      message: "Name for this Notes channel (e.g. ideas, quotes).",
      defaultValue: "channel",
      confirmLabel: "Create",
    });
    if (!name?.trim()) return;
    const title = name.trim().replace(/\.md$/i, "");
    const fileName = uniqueSiblingName(nodes, inboxId, titleToFileName(title));
    try {
      await createWorkspaceNode({
        kind: "document",
        name: fileName,
        parentId: inboxId,
        markdown: `---\ntitle: ${title}\nstatus: draft\n---\n\n`,
      });
      await refreshTree();
      bumpShellRefresh();
      applyLayout(showPanel(panelLayout, "shell"));
    } catch (error) {
      showErrorToast(error, "Could not create channel.");
    }
  }

  function handleOpenChannelDoc(channelId: string) {
    setActiveNodeId(channelId);
    if (isMobile) switchMobileSurface("editor");
  }

  function handlePopOutDocument(nodeId: string) {
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || node.kind !== "document") return;
    openPopOut(
      nodeId,
      fileNameToTitle(vaultNames.get(nodeId) ?? docTitles.get(nodeId) ?? node.name)
    );
  }

  async function handleImportDocument(parentId: string | null) {
    if (previewMode) return;
    const picked = await pickEssayImportFile();
    if (!picked) return;
    const baseName = picked.name
      .replace(/\.(md|markdown|txt|docx|odt)$/i, "")
      .trim();
    const title = baseName || "Imported";
    const named = nodesWithDisplayNames(nodes, vaultNames);
    const fileName = uniqueSiblingName(named, parentId, titleToFileName(title));
    const encrypt = Boolean(parentId && isInVault(parentId, nodes));
    if (encrypt && !isVaultUnlocked()) {
      showErrorToast("Unlock the vault to import there.", undefined, "import-essay");
      return;
    }
    let markdown: string;
    if (picked.kind === "office") {
      if (encrypt) {
        showErrorToast(VAULT_SERVER_FEATURE_REASON, undefined, "import-essay");
        return;
      }
      try {
        markdown = await importPandocFile(picked.file);
      } catch (error) {
        showErrorToast(error, "Could not import Word file.", "import-essay");
        return;
      }
    } else {
      markdown = picked.markdown.replace(/^\uFEFF/, "");
    }
    if (!/^---\s*\n/.test(markdown)) {
      markdown = newEssayFrontmatter(title) + markdown;
    }
    try {
      const id = await createWorkspaceNode({
        kind: "document",
        name: fileName,
        parentId,
        markdown,
        encrypt,
      });
      await refreshTree();
      setActiveNodeId(id);
      showSuccessToast(`Imported “${title}”.`, undefined, "import-essay");
    } catch (error) {
      showErrorToast(error, "Could not import document.", "import-essay");
    }
  }

  /**
   * Create an essay from a GitHub .md link and map it to that exact file, so
   * Push / Pull / Diff work immediately. The markdown is stored verbatim (no
   * frontmatter added) so the new essay starts identical to GitHub.
   */
  async function handleImportFromGithub(parentId: string | null) {
    if (previewMode) return;
    const link = await dialog.prompt({
      title: "Import from GitHub",
      message: `${GITHUB_IMPORT_LINK_HINT}. The essay stays mapped to that file for Push and Pull.`,
      placeholder: "https://github.com/owner/repo/blob/main/path/essay.md",
      confirmLabel: "Import",
    });
    if (!link?.trim()) return;
    const encrypt = Boolean(parentId && isInVault(parentId, nodes));
    if (encrypt && !isVaultUnlocked()) {
      showErrorToast("Unlock the vault to import there.", undefined, "import-github");
      return;
    }
    let file: Awaited<ReturnType<typeof fetchGithubFileFromLink>>;
    let settings: Awaited<ReturnType<typeof loadGithubSettings>>;
    try {
      [file, settings] = await Promise.all([
        fetchGithubFileFromLink({ link, token: loadGithubToken() }),
        loadGithubSettings(),
      ]);
    } catch (error) {
      showErrorToast(githubErrorCopy(error), "Could not import from GitHub.", "import-github");
      return;
    }
    const already = resolveGithubBindings({
      nodes: nodesRef.current,
      maps: settings.maps,
      defaultRepo: settings.repo,
      defaultBranch: settings.branch,
    }).find(
      (binding) =>
        binding.kind === "document" &&
        binding.repo.toLowerCase() === file.repo.toLowerCase() &&
        binding.branch === file.branch &&
        binding.path === file.path
    );
    if (already) {
      const label = fileNameToTitle(
        vaultNames.get(already.nodeId) ??
          docTitles.get(already.nodeId) ??
          nodesRef.current.find((node) => node.id === already.nodeId)?.name ??
          "another essay"
      );
      const ok = await dialog.confirm({
        title: "Already mapped",
        message: `“${label}” is already mapped to ${file.path}. Importing again creates a second essay that pushes to the same file.`,
        confirmLabel: "Import anyway",
      });
      if (!ok) return;
    }
    const markdown = file.markdown.replace(/^\uFEFF/, "");
    const title =
      parseTitle(splitFrontmatter(markdown).frontmatter) ??
      fileNameToTitle(githubBasename(file.path));
    const named = nodesWithDisplayNames(nodes, vaultNames);
    const fileName = uniqueSiblingName(named, parentId, titleToFileName(title));
    let id: string;
    try {
      id = await createWorkspaceNode({
        kind: "document",
        name: fileName,
        parentId,
        markdown,
        encrypt,
      });
    } catch (error) {
      showErrorToast(error, "Could not import document.", "import-github");
      return;
    }
    try {
      await saveGithubSettings({
        ...settings,
        maps: [
          ...settings.maps.filter((m) => m.nodeId !== id),
          { nodeId: id, repo: file.repo, branch: file.branch, path: file.path },
        ],
      });
      setGithubEpoch((value) => value + 1);
      showSuccessToast(
        `Imported “${title}” from ${file.repo}. Mapped to ${file.path}.`,
        undefined,
        "import-github"
      );
    } catch (error) {
      showErrorToast(
        error,
        "Imported, but could not save the GitHub mapping. Map it from the file menu.",
        "import-github"
      );
    }
    await refreshTree();
    setActiveNodeId(id);
  }

  async function handleMapToGithub(nodeId: string) {
    if (previewMode) return;
    try {
      const settings = await loadGithubSettings();
      setGithubMapInitial({
        nodeId,
        existing: settings.maps.find((m) => m.nodeId === nodeId) ?? null,
        defaultRepo: settings.repo,
        defaultBranch: settings.branch,
      });
      setGithubMapOpen(true);
    } catch (error) {
      showErrorToast(error, "Could not load GitHub settings.");
    }
  }

  async function handleSaveGithubMap(map: GithubSyncMap) {
    try {
      const kind = githubMapNodes.find((node) => node.id === map.nodeId)?.kind;
      const path =
        kind === "document" ? requireGithubDocumentPath(map.path) : map.path;
      const settings = await loadGithubSettings();
      await saveGithubSettings({
        ...settings,
        maps: [
          ...settings.maps.filter((m) => m.nodeId !== map.nodeId),
          { ...map, path },
        ],
      });
      setGithubEpoch((value) => value + 1);
    } catch (error) {
      showErrorToast(error, "Could not save that GitHub mapping.");
    }
  }

  async function actuallyPush(scope: "workspace" | { nodeId: string }) {
    const results = await pushWorkspaceToGithubWithStatus({ scope });
    showGithubPushToast(results);
    setGithubEpoch((value) => value + 1);
  }

  async function handlePushToGithub(
    scope: "workspace" | { nodeId: string }
  ) {
    if (previewMode) return;
    await flushDocumentRef.current();
    try {
      const { issues, remoteAhead } = await inspectGithubPush({ scope });
      if (remoteAhead.length > 0) {
        const names = remoteAhead.map((row) => row.path.split("/").pop());
        const listed =
          names.length > 3
            ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
            : names.join(", ");
        const push = await dialog.confirm({
          title: "GitHub has changes you haven’t pulled",
          message: `${listed} changed on GitHub since BlogIDE last synced. Pushing replaces ${
            names.length === 1 ? "that file" : "those files"
          } with your BlogIDE version and drops those edits. Pull first to merge them.`,
          confirmLabel: "Push anyway",
          cancelLabel: "Pull first",
          danger: true,
        });
        if (!push) {
          await handlePullFromGithub(scope);
          return;
        }
      }
      if (issues.length > 0) {
        setPushScope(scope);
        setPushIssues(issues);
        setPushWarnOpen(true);
        return;
      }
      await actuallyPush(scope);
    } catch (error) {
      showErrorToast(error, "Could not push to GitHub.", "github-push");
    }
  }

  async function handlePushAnyway() {
    setPushBusy(true);
    try {
      setPushWarnOpen(false);
      await actuallyPush(pushScope);
    } catch (error) {
      showErrorToast(error, "Could not push to GitHub.", "github-push");
    } finally {
      setPushBusy(false);
    }
  }

  async function handleRemapAndPush(updates: GithubPushRemap[]) {
    setPushBusy(true);
    try {
      const settings = await loadGithubSettings();
      await saveGithubSettings({
        ...settings,
        maps: remapGithubMaps(settings.maps, updates),
      });
      setPushWarnOpen(false);
      await actuallyPush(pushScope);
    } catch (error) {
      showErrorToast(error, "Could not push to GitHub.", "github-push");
    } finally {
      setPushBusy(false);
    }
  }

  async function handlePullFromGithub(
    scope: "workspace" | { nodeId: string }
  ) {
    if (previewMode) return;
    await flushDocumentRef.current();
    setPullError(null);
    try {
      const token = loadGithubToken();
      if (!token) {
        throw new Error(
          "Add a GitHub personal access token in Settings. It stays on this device."
        );
      }
      const [settings, tree, bodies] = await Promise.all([
        loadGithubSettings(),
        Promise.resolve(nodesRef.current),
        collectGithubDocumentBodies(nodesRef.current),
      ]);
      const plan = await prepareGithubPull({
        nodes: tree,
        settings,
        token,
        localBodies: bodies,
        scope,
        withHistory: true,
      });
      const known = new Set(tree.map((node) => node.id));
      if (plan.files.some((file) => !known.has(file.nodeId))) {
        throw new Error(
          "Pull refused to touch an unknown essay. BlogIDE never creates files from GitHub."
        );
      }
      setPullFiles(plan.files);
      setPullUnmapped(plan.unmapped);
      setPullOpen(true);
    } catch (error) {
      showErrorToast(error, "Could not read from GitHub.", "github-pull");
    }
  }

  /** Read-only comparison of one essay with its mapped GitHub file. */
  async function handleDiffWithGithub(nodeId: string) {
    if (previewMode) return;
    if (diffNodeId !== nodeId) setDiffFile(null);
    setDiffNodeId(nodeId);
    setDiffError(null);
    setDiffLoading(true);
    try {
      await flushDocumentRef.current();
      const token = loadGithubToken();
      if (!token) {
        throw new Error(
          "Add a GitHub personal access token in Settings. It stays on this device."
        );
      }
      const [settings, bodies] = await Promise.all([
        loadGithubSettings(),
        collectGithubDocumentBodies(nodesRef.current),
      ]);
      const plan = await prepareGithubPull({
        nodes: nodesRef.current,
        settings,
        token,
        localBodies: bodies,
        scope: { nodeId },
      });
      setDiffFile(plan.files.find((file) => file.nodeId === nodeId) ?? null);
    } catch (error) {
      setDiffFile(null);
      setDiffError(
        error instanceof Error ? error.message : "Could not read from GitHub."
      );
    } finally {
      setDiffLoading(false);
    }
  }

  async function handleApplyGithubPull(result: GithubPullApply) {
    setPullBusy(true);
    setPullError(null);
    try {
      const mappingUpdates = result.files
        .filter((file) => file.updateMapping)
        .map((file) => ({
          nodeId: file.nodeId,
          path: file.pullPath,
          repo: file.repo,
          branch: file.branch,
        }));
      if (mappingUpdates.length > 0) {
        const settings = await loadGithubSettings();
        await saveGithubSettings({
          ...settings,
          maps: remapGithubMaps(settings.maps, mappingUpdates),
        });
      }
      for (const file of result.files) {
        await applyGithubPullToDocument({
          nodeId: file.nodeId,
          markdown: file.markdown,
          isOpen: file.nodeId === activeNodeId,
          nodes: nodesRef.current,
          applyMarkdown: applyMarkdownRef.current,
        });
        // GitHub's file is now the last version both sides agreed on.
        recordGithubSyncBases([
          {
            nodeId: file.nodeId,
            repo: file.repo,
            branch: file.branch,
            path: file.pullPath,
            blobSha: await gitBlobSha(file.remoteMarkdown),
          },
        ]);
      }
      setPullOpen(false);
      setGithubEpoch((value) => value + 1);
      refreshDocTitles(nodesRef.current);
    } catch (error) {
      setPullError(
        error instanceof Error ? error.message : "Could not apply GitHub file."
      );
    } finally {
      setPullBusy(false);
    }
  }

  async function handleNewFolder(parentId: string | null) {
    if (previewMode) return;
    const name = await dialog.prompt({
      title: "New folder",
      message: "Folder name in the workspace tree.",
      defaultValue: "notes",
      confirmLabel: "Create",
    });
    if (!name?.trim()) return;
    const named = nodesWithDisplayNames(nodes, vaultNames);
    const encrypt = Boolean(parentId && isInVault(parentId, nodes));
    if (encrypt && !isVaultUnlocked()) {
      showErrorToast("Unlock the vault to create a folder there.");
      return;
    }
    try {
      await createWorkspaceNode({
        kind: "folder",
        name: uniqueSiblingName(named, parentId, name.trim()),
        parentId,
        encrypt,
      });
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not create folder.");
    }
  }

  async function handleMoveTo(nodeId: string, parentId: string | null) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const trash = getTrashNode(nodes);
    const wasInTrash = isInTrash(nodeId, nodes);
    const toTrash = Boolean(parentId && trash && isInTrash(parentId, nodes));
    const fromTrash = wasInTrash;
    const toVault = Boolean(parentId && isInVault(parentId, nodes));
    const fromVault = isInVault(nodeId, nodes);
    if (crossesVaultBoundary(nodeId, parentId, nodes)) {
      const allowed =
        (fromVault && toTrash) || (fromTrash && toVault);
      if (!allowed) {
        showErrorToast(
          fromVault
            ? "Use Move out of vault to decrypt this item first."
            : "Use Move to vault to encrypt this item first."
        );
        return;
      }
    }
    try {
      await moveWorkspaceNode(nodeId, parentId);
      await refreshTree();
      showSuccessToast(
        workspaceMoveToastMessage({
          node,
          parentId,
          trashId: trash?.id,
          wasInTrash,
          nodes: nodesWithDisplayNames(nodes, vaultNames),
          titles: docTitles,
        }),
        undefined,
        "workspace-move"
      );
    } catch (error) {
      showErrorToast(error, "Could not move item.");
    }
  }

  async function handleUnlockVault() {
    if (previewMode) return;
    setSettingsOpen(false);
    try {
      const row = await fetchUserVault();
      if (!row) {
        window.setTimeout(() => setCreateVaultOpen(true), 0);
        return;
      }
      setVaultRow(row);
      window.setTimeout(() => setUnlockVaultOpen(true), 0);
    } catch (error) {
      showErrorToast(error, "Could not open the vault.");
    }
  }

  async function handleMoveToVault(nodeId: string) {
    if (previewMode) return;
    if (!isVaultUnlocked()) {
      await handleUnlockVault();
      return;
    }
    const ok = await dialog.confirm({
      title: "Move to vault?",
      message: VAULT_HISTORY_PURGE,
      confirmLabel: "Move to vault",
    });
    if (!ok) return;
    const names = new Map(vaultNames);
    for (const id of collectSubtreeIds(nodeId, nodes)) {
      const current = names.get(id);
      if (current && !isVaultNamePlaceholder(current)) continue;
      const moving = nodes.find((item) => item.id === id);
      if (moving) names.set(id, moving.name);
    }
    try {
      await moveSubtreeToVault({ nodeId, nodes, names });
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not move into the vault.");
    }
  }

  async function handleMoveOutOfVault(nodeId: string) {
    if (previewMode) return;
    if (!isVaultUnlocked()) {
      await handleUnlockVault();
      return;
    }
    const ok = await dialog.confirm({
      title: "Move out of the vault?",
      message: `${VAULT_HISTORY_PURGE} The essay will be stored as plaintext again.`,
      confirmLabel: "Move out",
    });
    if (!ok) return;
    try {
      await moveSubtreeOutOfVault({
        nodeId,
        nodes,
        names: vaultNames,
        urls: vaultUrls,
        targetParentId: null,
      });
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not move out of the vault.");
    }
  }

  async function handleMoveToTrash(nodeId: string) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || isSystemFolder(node)) return;
    const trash = getTrashNode(nodes);
    if (!trash) {
      showErrorToast("Trash folder is missing. Re-run supabase/schema.sql.");
      return;
    }
    await handleMoveTo(nodeId, trash.id);
  }

  async function handleRestore(nodeId: string, parentId: string | null) {
    await handleMoveTo(nodeId, parentId);
  }

  async function handleRename(nodeId: string) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || isSystemFolder(node)) return;

    const named = nodesWithDisplayNames(nodes, vaultNames);
    const currentTitle =
      node.kind === "document"
        ? docTitles.get(nodeId)?.trim() ||
          fileNameToTitle(vaultNames.get(nodeId) ?? node.name)
        : (vaultNames.get(nodeId) ?? node.name).replace(/\/$/, "");
    const next = await dialog.prompt({
      title: "Rename",
      message:
        node.kind === "document"
          ? "New title (also updates the file name)."
          : "New folder name.",
      defaultValue: currentTitle,
      confirmLabel: "Rename",
    });
    if (!next?.trim()) return;

    const typedTitle = next.trim().replace(/\.md$/i, "") || "Untitled";

    if (node.kind === "document") {
      const newName = uniqueSiblingName(
        named,
        node.parent_id,
        titleToFileName(typedTitle),
        node.id
      );
      try {
        // Write the exact typed title into frontmatter before renaming so the
        // open-editor filename→title effect does not collapse "Document: 2"
        // into "Document 2". Persist immediately so refreshDocTitles sees it.
        let markdown: string;
        let baseVersion: number;
        if (activeNodeId === nodeId) {
          const current = getMarkdownForAiRef.current();
          if (current != null) {
            markdown = current;
            const local = await getLocalDoc(nodeId);
            baseVersion = local?.baseVersion ?? 1;
          } else {
            const opened = await openDocument(nodeId);
            markdown = opened.markdown;
            baseVersion = opened.baseVersion;
          }
        } else {
          const opened = await openDocument(nodeId);
          markdown = opened.markdown;
          baseVersion = opened.baseVersion;
        }
        const split = splitFrontmatter(markdown);
        const nextMarkdown = joinFrontmatter({
          frontmatter: writeTitle(split.frontmatter, typedTitle),
          body: split.body,
        });
        if (nextMarkdown !== markdown) {
          await saveLocal(nodeId, nextMarkdown, baseVersion);
          void syncDocument(nodeId);
        }
        if (activeNodeId === nodeId) {
          applyMarkdownRef.current(nextMarkdown);
        }
        setDocTitles((prev) => {
          const nextMap = new Map(prev);
          nextMap.set(nodeId, typedTitle);
          return nextMap;
        });
        if (node.name !== newName || isInVault(nodeId, nodes)) {
          if (isInVault(nodeId, nodes)) {
            await renameVaultDisplay(node, newName, node.url);
          } else {
            await renameWorkspaceNode(nodeId, newName);
          }
        }
        await refreshTree();
      } catch (error) {
        showErrorToast(error, "Could not rename.");
      }
      return;
    }

    const newName = uniqueSiblingName(
      named,
      node.parent_id,
      next.trim(),
      node.id
    );
    try {
      if (isInVault(nodeId, nodes)) {
        await renameVaultDisplay(node, newName, node.url);
      } else {
        await renameWorkspaceNode(nodeId, newName);
      }
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not rename.");
    }
  }

  async function handleRenameDocument(
    nodeId: string,
    fileName: string
  ): Promise<string | void> {
    if (previewMode) return;
    if (isVaultNamePlaceholder(fileName)) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const named = nodesWithDisplayNames(nodes, vaultNames);
    const finalName = uniqueSiblingName(
      named,
      node.parent_id,
      fileName,
      node.id
    );
    if (node.name === finalName && !isInVault(nodeId, nodes)) return finalName;
    if (isInVault(nodeId, nodes)) {
      await renameVaultDisplay(node, finalName, node.url);
    } else {
      await renameWorkspaceNode(nodeId, finalName);
    }
    await refreshTree();
    return finalName;
  }

  async function handleTogglePin(nodeId: string, pinned: boolean) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || isSystemFolder(node)) return;
    try {
      await setWorkspaceNodePinned(nodeId, pinned);
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not update pin.");
    }
  }

  async function handleSetColor(nodeId: string, color: string | null) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || isSystemFolder(node)) return;
    try {
      await setWorkspaceNodeColor(nodeId, color);
      await refreshTree();
    } catch (error) {
      showErrorToast(error, "Could not update color.");
    }
  }

  async function handleDeleteForever(nodeId: string) {
    if (previewMode) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node || isSystemFolder(node)) return;
    // Only items already in the Trash can be destroyed permanently.
    if (!isInTrash(nodeId, nodes)) return;

    const label =
      node.kind === "folder" ? `${node.name}/ and its contents` : node.name;
    const ok = await dialog.confirm({
      title: "Delete permanently?",
      message: `“${label}” will be removed forever. This cannot be undone.`,
      confirmLabel: "Delete forever",
      danger: true,
    });
    if (!ok) return;

    const docIds = documentIdsInSubtree(nodeId, nodes);
    try {
      await deleteWorkspaceNode(nodeId);
      await Promise.all(docIds.map((id) => deleteLocalDoc(id)));
      if (activeNodeId && docIds.includes(activeNodeId)) {
        setActiveNodeId(null);
      } else if (activeNodeId === nodeId) {
        setActiveNodeId(null);
      }
      await refreshTree();
      showSuccessToast(
        workspaceDeleteToastMessage(node, docTitles),
        undefined,
        "workspace-delete"
      );
    } catch (error) {
      showErrorToast(error, "Could not delete item.");
    }
  }

  const unreadNotes = useUnreadNotes(nodes, shellRefreshKey);
  const phoneSurface: MobileSurface = isMobile ? mobileSurface : "editor";

  const bootLabel = formatWorkspaceBootLabel({
    inFlight: treeLoading,
    failedAttempts: bootAttempts,
    retryInSec,
    slow: bootSlow,
  });

  const fileExplorer = previewMode ? (
    <div className="p-3">
      <p className="mb-3 text-xs font-mono uppercase tracking-wider text-muted">
        Files
      </p>
      <ul className="space-y-0.5 text-sm">
        <li className="rounded bg-panel px-2 py-1.5 font-medium">
          scratchpad.md
          <span className="ml-2 text-[10px] font-mono uppercase text-muted">
            preview
          </span>
        </li>
      </ul>
      <p className="mt-6 text-xs leading-relaxed text-muted">
        Connect Supabase and sign in to persist your workspace tree.
      </p>
    </div>
  ) : (
    <FileExplorer
      nodes={nodes}
      activeNodeId={activeNodeId}
      docTitles={docTitles}
      onOpen={(nodeId) => {
        setActiveNodeId(nodeId);
        if (isMobile) switchMobileSurface("editor");
      }}
      onNewDocument={handleNewDocument}
      onPopOutDocument={handlePopOutDocument}
      onNewFolder={handleNewFolder}
      onMoveToTrash={handleMoveToTrash}
      onRestore={handleRestore}
      onMoveTo={handleMoveTo}
      onRename={handleRename}
      onTogglePin={handleTogglePin}
      onSetColor={handleSetColor}
      onDeleteForever={handleDeleteForever}
      onReviewConflict={handleReviewConflict}
      onSearch={previewMode ? undefined : () => setQuickOpen(true)}
      onExportAll={previewMode ? undefined : () => void exportAll()}
      onImportBackup={previewMode ? undefined : () => void importBackup()}
      onMapToGithub={previewMode ? undefined : (id) => void handleMapToGithub(id)}
      onPushToGithub={
        previewMode ? undefined : (id) => void handlePushToGithub({ nodeId: id })
      }
      onPullFromGithub={
        previewMode ? undefined : (id) => void handlePullFromGithub({ nodeId: id })
      }
      onDiffWithGithub={
        previewMode ? undefined : (id) => void handleDiffWithGithub(id)
      }
      githubByNode={githubByNode}
      loading={treeLoading || (retryInSec != null && nodes.length === 0)}
      loadingLabel={bootLabel}
      // Hard boot failures use WorkspaceConnectionDialog instead of a red blurb.
      error={
        treeError && nodes.length === 0 ? null : treeError
      }
      vaultUnlocked={vaultUnlocked}
      vaultNames={vaultNames}
      onCreateVault={openCreateVault}
      onUnlockVault={() => void handleUnlockVault()}
      onLockVault={() => void handleLockVault()}
      onMoveToVault={(id) => void handleMoveToVault(id)}
      onMoveOutOfVault={(id) => void handleMoveOutOfVault(id)}
      accountEmail={previewMode ? null : userEmail}
    />
  );

  const connectionBlocked =
    !previewMode &&
    !dismissedConnectionDialog &&
    shouldShowConnectionDialog(bootAttempts, nodes.length > 0);

  const libraryPanel = (
    <LibraryPanel
      onInserted={isMobile ? () => switchMobileSurface("editor") : undefined}
    />
  );

  const aiPanel = (
    <AiSidebar
      essayAvailable={Boolean(
        (previewMode || activeNodeId) &&
          !(activeNodeId && isInVault(activeNodeId, nodes))
      )}
      essayKey={previewMode ? "preview" : activeNodeId}
      essayLabel={
        activeNodeId
          ? docTitles.get(activeNodeId)?.trim() ||
            fileNameToTitle(
              nodes.find((node) => node.id === activeNodeId)?.name ?? ""
            ) ||
            null
          : null
      }
      getDocumentMarkdown={() => getMarkdownForAiRef.current()}
      getSelection={() => getSelectionForAiRef.current()}
      onApplyMarkdown={(markdown) => applyMarkdownRef.current(markdown)}
      onApplySelection={(markdown, selection) =>
        applySelectionForAiRef.current(markdown, selection)
      }
      onOpenSettings={() => {
        setSettingsTab("integrations");
        setSettingsOpen(true);
      }}
    />
  );


  const dockHandlers = {
    onSelectTab: (side: DockSide) => (id: PanelId) => {
      commitLayout(setActiveTab(panelLayout, side, id));
    },
    onMoveTo: (id: PanelId, side: DockSide) => {
      applyLayout(movePanel(panelLayout, id, side));
    },
    onPopOut: (id: PanelId) => {
      applyLayout(popOutPanel(panelLayout, id));
    },
    onClose: (id: PanelId) => {
      applyLayout(closePanel(panelLayout, id));
    },
  };

  const notesChat = (
    <ShellChat
      nodes={nodes}
      refreshKey={shellRefreshKey}
      onNotesChanged={bumpShellRefresh}
      compactMeta
      onNewChannel={() => void handleNewChannel()}
      onOpenChannelDoc={handleOpenChannelDoc}
      onRenameChannel={(id) => void handleRename(id)}
      onTrashChannel={(id) => void handleMoveToTrash(id)}
    />
  );

  return (
    <EditorPrefsProvider prefs={prefs} updatePrefs={update}>
      <DocumentSessionProvider value={sessionValue}>
        <div
          className="flex h-dvh flex-col"
          style={{ height: "var(--app-height, 100dvh)" }}
        >
          <header className="relative flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
            <div className="z-10 flex items-center gap-2">
              {!isMobile && <FullscreenButton />}
              {isMobile ? (
                <button
                  onClick={() => setMobileLeftOpen((v) => !v)}
                  title="Toggle Files"
                  className="rounded p-1.5 text-muted hover:bg-panel hover:text-foreground"
                >
                  <PanelIcon side="left" />
                </button>
              ) : (
                <PanelsMenu
                  layout={panelLayout}
                  onToggle={(id) => applyLayout(togglePanel(panelLayout, id))}
                />
              )}
              <ReloadButton
                onBeforeReload={async () => {
                  if (previewMode) return;
                  await flushDocumentRef.current();
                  // Best-effort push; a dirty draft left in IndexedDB is
                  // reopened and synced after the reload anyway.
                  await withTimeout(
                    flushSyncQueue(),
                    OPEN_DOC_FLUSH_TIMEOUT_MS
                  ).catch(() => 0);
                }}
              />
            </div>
            {isMobile ? (
              <div className="absolute inset-y-0 left-1/2 flex -translate-x-1/2 items-center">
                <MobileSurfaceSwitcher
                  value={mobileSurface}
                  onChange={switchMobileSurface}
                  unreadNotes={previewMode ? 0 : unreadNotes}
                />
              </div>
            ) : (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/icons/blogide.svg"
                  alt=""
                  width={22}
                  height={22}
                  className="size-[22px]"
                  draggable={false}
                />
                BlogIDE
              </span>
            </div>
            )}
            <div className="z-10 flex items-center gap-2 text-xs text-muted">
              <span
                className={`hidden items-center gap-1.5 sm:inline-flex ${
                  syncStatus.error ? "text-red-600 dark:text-red-400" : ""
                }`}
                title={syncStatus.error ?? syncStatus.message ?? undefined}
              >
                {previewMode ? "Preview mode · not synced" : syncLabel}
                {!previewMode && <SyncStateIcon status={syncStatus} />}
              </span>
              {!previewMode && (
                <span
                  className="inline-flex items-center sm:hidden"
                  title={syncStatus.error ?? syncLabel}
                  aria-label={syncStatus.error ?? syncLabel}
                  role="status"
                >
                  <SyncStateIcon status={syncStatus} />
                </span>
              )}
              <UserMenu
                displayName={resolvedName}
                email={previewMode ? "" : userEmail}
                avatarUrl={accountAvatarUrl}
                previewMode={previewMode}
                onAccountSettings={() => {
                  setSettingsTab("account");
                  setSettingsOpen(true);
                }}
                onHelp={() => setHelpOpen(true)}
                onSignOut={() => void signOut()}
              />
            </div>
          </header>

          {(treeStale || (bootAttempts > 0 && nodes.length > 0)) && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm"
            >
              <span>
                {bootAttempts > 0 && nodes.length > 0
                  ? `${bootLabel} Essays on this device are still here.`
                  : "Workspace files may be out of date after the tab was idle. Your open essay is still local. Retry before making tree changes."}
              </span>
              <button
                type="button"
                className="rounded border border-border px-2 py-0.5 text-xs hover:bg-panel"
                onClick={() =>
                  void (bootAttempts > 0 ? bootWorkspace() : recoverWorkspace())
                }
              >
                {treeLoading ? "Retrying…" : "Retry"}
              </button>
              <button
                type="button"
                className="rounded border border-border px-2 py-0.5 text-xs hover:bg-panel"
                onClick={() => window.location.reload()}
              >
                Reload app
              </button>
            </div>
          )}

          <div className="relative flex min-h-0 flex-1">
            {/* Floats over the editor toolbar instead of pushing the layout
                down; the conflict copy stays reachable from its own notice. */}
            {syncBanner &&
              syncBanner.conflictCopyId !== dismissedConflictId && (
              <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center px-4">
                <div
                  role="status"
                  className="pointer-events-auto flex max-w-2xl items-center gap-2 rounded-lg border border-amber-500/50 bg-background py-1.5 pl-3 pr-1.5 text-xs shadow-lg"
                >
                  <span
                    aria-hidden
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                  />
                  <span className="min-w-0">{syncBanner.message}</span>
                  {syncBanner.conflictCopyId && (
                    <>
                      <button
                        type="button"
                        className="shrink-0 rounded border border-border px-2 py-0.5 hover:bg-panel"
                        onClick={() => {
                          if (syncBanner.conflictCopyId) {
                            handleReviewConflict(syncBanner.conflictCopyId);
                          }
                        }}
                      >
                        Review
                      </button>
                      <button
                        type="button"
                        aria-label="Dismiss"
                        title="Dismiss"
                        className="shrink-0 rounded px-1.5 py-0.5 text-muted hover:bg-panel hover:text-foreground"
                        onClick={() =>
                          setDismissedConflictId(syncBanner.conflictCopyId)
                        }
                      >
                        ×
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            {/* Desktop left dock */}
            {!isMobile && dockHasVisiblePanels(panelLayout, "left") && (
              <>
                <aside
                  style={{ width: panelLayout.sizes.left }}
                  className="hidden min-h-0 shrink-0 flex-col border-r border-border md:flex"
                >
                  <DockRegion
                    side="left"
                    layout={panelLayout}
                    registerSlot={registerPanelSlot}
                    unregisterSlot={unregisterPanelSlot}
                    onSelectTab={dockHandlers.onSelectTab("left")}
                    onMoveTo={dockHandlers.onMoveTo}
                    onPopOut={dockHandlers.onPopOut}
                    onClose={dockHandlers.onClose}
                    className="min-h-0 flex-1"
                  />
                </aside>
                <div
                  onPointerDown={() => startDrag("left")}
                  className="hidden w-1 shrink-0 cursor-col-resize hover:bg-accent/40 md:block"
                />
              </>
            )}

            {/* Mobile left drawer */}
            {isMobile && mobileLeftOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close file tree"
                  className="absolute inset-0 z-30 bg-black/40 md:hidden"
                  onClick={() => setMobileLeftOpen(false)}
                />
                <aside
                  style={{ width: Math.min(prefs.leftWidth, 300) }}
                  className="absolute inset-y-0 left-0 z-40 overflow-y-auto border-r border-border bg-panel shadow-lg md:hidden"
                >
                  <p className="border-b border-border px-3 py-2 text-xs font-medium text-muted">
                    Files
                  </p>
                  {fileExplorer}
                </aside>
              </>
            )}

            <main
              className="relative min-h-0 min-w-0 flex-1"
              inert={phoneSurface !== "editor"}
            >
              {!previewMode &&
              !activeNodeId &&
              (treeLoading ||
                connectionBlocked ||
                retryInSec != null ||
                bootAttempts > 0) ? (
                <div className="absolute inset-0 z-10 bg-background">
                  <WorkspaceBootSplash
                    label={bootLabel}
                    retryInSec={retryInSec}
                  />
                </div>
              ) : null}
              <DocumentWorkspace
                key={`${previewMode ? "preview" : activeNodeId}-${documentReloadKey}`}
                nodeId={previewMode ? null : activeNodeId}
                documentName={
                  activeNode
                    ? editorFileNameForNode(
                        activeNode,
                        vaultNames,
                        isInVault(activeNode.id, nodes)
                      )
                    : null
                }
                inVault={Boolean(
                  activeNodeId && isInVault(activeNodeId, nodes)
                )}
                githubMapped={Boolean(
                  activeNodeId && githubByNode.has(activeNodeId)
                )}
                githubStatus={
                  activeNodeId
                    ? githubByNode.get(activeNodeId)
                    : undefined
                }
                githubSettingsEpoch={githubEpoch}
                onGithubSettingsChanged={() =>
                  setGithubEpoch((value) => value + 1)
                }
                onPullFromGithub={
                  previewMode || !activeNodeId
                    ? undefined
                    : () =>
                        void handlePullFromGithub({ nodeId: activeNodeId })
                }
                onDiffWithGithub={
                  previewMode || !activeNodeId
                    ? undefined
                    : () => void handleDiffWithGithub(activeNodeId)
                }
                conflict={activeConflict}
                onReviewConflict={
                  activeConflict?.resolvable && activeNodeId
                    ? () => handleReviewConflict(activeNodeId)
                    : undefined
                }
                previewMode={previewMode}
                onDeletedFootnotesChange={setDeletedFootnotes}
                registerDeletedActions={registerDeletedActions}
                onDocumentLoaded={handleDocumentLoaded}
                onExplorerTitleChange={handleExplorerTitleChange}
                onRequestTreeRefresh={requestTreeRefresh}
                onRenameDocument={handleRenameDocument}
                registerGetMarkdownForAi={(get) => {
                  getMarkdownForAiRef.current = get;
                }}
                registerApplyMarkdown={(apply) => {
                  applyMarkdownRef.current = apply;
                }}
                registerGetSelectionForAi={(get) => {
                  getSelectionForAiRef.current = get;
                }}
                registerApplySelectionForAi={(apply) => {
                  applySelectionForAiRef.current = apply;
                }}
                registerFlushDocument={(flush) => {
                  flushDocumentRef.current = flush;
                }}
                onPushToGithub={
                  previewMode || !activeNodeId
                    ? undefined
                    : () => void handlePushToGithub({ nodeId: activeNodeId })
                }
                shellDock={
                  !previewMode &&
                  !isMobile &&
                  dockHasVisiblePanels(panelLayout, "bottom") ? (
                    <DockRegion
                      side="bottom"
                      layout={panelLayout}
                      registerSlot={registerPanelSlot}
                      unregisterSlot={unregisterPanelSlot}
                      onSelectTab={dockHandlers.onSelectTab("bottom")}
                      onMoveTo={dockHandlers.onMoveTo}
                      onPopOut={dockHandlers.onPopOut}
                      onClose={dockHandlers.onClose}
                      onResizeStart={() => startDrag("shell")}
                      className="w-full shrink-0 border-t border-border bg-panel/95"
                      style={{ height: panelLayout.sizes.bottom }}
                    />
                  ) : null
                }
              />
            </main>

            {/* Phone: Notes / AI / Library, full screen over the Editor */}
            {isMobile && phoneSurface === "notes" && (
              <section
                aria-label="Notes"
                className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background"
              >
                {previewMode ? (
                  <p className="p-4 text-sm text-muted">
                    Sign in to capture notes to yourself.
                  </p>
                ) : (
                  notesChat
                )}
              </section>
            )}
            {isMobile && visitedSurfaces.has("ai") && (
              <section
                aria-label="AI Assistant"
                hidden={phoneSurface !== "ai"}
                className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background"
              >
                {aiPanel}
              </section>
            )}
            {isMobile && visitedSurfaces.has("library") && (
              <section
                aria-label="Library"
                hidden={phoneSurface !== "library"}
                className="absolute inset-0 z-20 min-h-0 overflow-y-auto bg-background"
              >
                {libraryPanel}
              </section>
            )}

            {/* Desktop right dock */}
            {!isMobile && dockHasVisiblePanels(panelLayout, "right") && (
              <>
                <div
                  onPointerDown={() => startDrag("right")}
                  className="hidden w-1 shrink-0 cursor-col-resize hover:bg-accent/40 md:block"
                />
                <aside
                  style={{ width: panelLayout.sizes.right }}
                  className="hidden min-h-0 shrink-0 flex-col border-l border-border md:flex"
                >
                  <DockRegion
                    side="right"
                    layout={panelLayout}
                    registerSlot={registerPanelSlot}
                    unregisterSlot={unregisterPanelSlot}
                    onSelectTab={dockHandlers.onSelectTab("right")}
                    onMoveTo={dockHandlers.onMoveTo}
                    onPopOut={dockHandlers.onPopOut}
                    onClose={dockHandlers.onClose}
                    className="min-h-0 flex-1"
                  />
                </aside>
              </>
            )}

          </div>

          <SettingsPanel
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            initialTab={settingsTab}
            email={previewMode ? "" : userEmail}
            displayName={resolvedName}
            avatarUrl={accountAvatarUrl}
            previewMode={previewMode}
            onDisplayNameChange={setAccountName}
            onAvatarUrlChange={setAccountAvatarUrl}
            githubMapNodes={githubMapNodes}
            githubMapStatuses={githubStatuses}
            githubSettingsEpoch={githubEpoch}
            onGithubSettingsChanged={() => setGithubEpoch((value) => value + 1)}
            onPushWorkspace={
              previewMode
                ? undefined
                : () => void handlePushToGithub("workspace")
            }
            onPullMapped={
              previewMode
                ? undefined
                : () => void handlePullFromGithub("workspace")
            }
            pushbulletChannels={notesChannels}
            onCreateVault={openCreateVault}
            onUnlockVault={() => void handleUnlockVault()}
            onLockVault={() => void handleLockVault()}
          />
          {quickOpen && (
            <QuickOpen
              nodes={nodes}
              docTitles={docTitles}
              vaultNames={vaultNames}
              vaultUnlocked={vaultUnlocked}
              onClose={() => setQuickOpen(false)}
              onOpen={(nodeId, find) => {
                if (find) requestEssayFind(nodeId, find);
                setActiveNodeId(nodeId);
                if (isMobile) switchMobileSurface("editor");
              }}
            />
          )}
          <WorkspaceConnectionDialog
            open={connectionBlocked}
            kind={treeErrorKind}
            detail={treeError}
            retrying={treeLoading}
            retryInSec={retryInSec}
            onContinueOffline={
              offlineEssayId
                ? () => {
                    setActiveNodeId(offlineEssayId);
                    setDismissedConnectionDialog(true);
                  }
                : null
            }
            onRetry={() => {
              void bootWorkspace();
            }}
          />
          <HelpPanel open={helpOpen} onClose={() => setHelpOpen(false)} />
          <GitHubMapDialog
            open={githubMapOpen}
            onClose={() => {
              setGithubMapOpen(false);
              setGithubMapInitial(null);
            }}
            nodes={githubMapNodes}
            initialNodeId={githubMapInitial?.nodeId}
            existing={githubMapInitial?.existing}
            defaultRepo={githubMapInitial?.defaultRepo ?? ""}
            defaultBranch={githubMapInitial?.defaultBranch ?? "main"}
            onSave={(map) => {
              void handleSaveGithubMap(map);
            }}
          />
          <GitHubPullDialog
            open={pullOpen}
            files={pullFiles}
            unmapped={pullUnmapped}
            busy={pullBusy}
            error={pullError}
            onClose={() => {
              if (!pullBusy) setPullOpen(false);
            }}
            onApply={(result) => {
              void handleApplyGithubPull(result);
            }}
          />
          <GitHubDiffDialog
            open={diffNodeId != null}
            file={diffFile}
            loading={diffLoading}
            error={diffError}
            onClose={() => setDiffNodeId(null)}
            onRefresh={() => {
              if (diffNodeId) void handleDiffWithGithub(diffNodeId);
            }}
            onPush={() => {
              const id = diffNodeId;
              setDiffNodeId(null);
              if (id) void handlePushToGithub({ nodeId: id });
            }}
            onPull={() => {
              const id = diffNodeId;
              setDiffNodeId(null);
              if (id) void handlePullFromGithub({ nodeId: id });
            }}
          />
          <GitHubPushWarningDialog
            open={pushWarnOpen}
            issues={pushIssues}
            busy={pushBusy}
            onClose={() => {
              if (!pushBusy) setPushWarnOpen(false);
            }}
            onPushAnyway={() => {
              void handlePushAnyway();
            }}
            onRemapAndPush={(updates) => {
              void handleRemapAndPush(updates);
            }}
          />
          <VaultCreateDialog
            open={createVaultOpen}
            onClose={() => setCreateVaultOpen(false)}
            onCreated={() => {
              void refreshTree();
            }}
          />
          <VaultUnlockDialog
            open={unlockVaultOpen}
            row={vaultRow}
            onClose={() => setUnlockVaultOpen(false)}
            onUnlocked={() => {
              void refreshTree();
            }}
          />
          <UploadStatusBar />
          <ConflictResolverPanel
            open={Boolean(resolverCopyId)}
            copyNode={resolverCopyNode}
            originNode={resolverOriginNode}
            onClose={() => setResolverCopyId(null)}
            onResolved={handleConflictResolved}
          />
          {isMobile && <MobilePinViewer />}
          {isMobile && mobileCommentsOpen && (
            <div className="comments-sheet-owner" role="dialog" aria-label="Comments">
              <OwnerCommentsPanel onClose={() => setMobileCommentsOpen(false)} />
            </div>
          )}
          {!isMobile && (
            <>
              <PersistentPanel
                target={panelTargets.files}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                {fileExplorer}
              </PersistentPanel>
              <PersistentPanel target={panelTargets.ai}>
                {aiPanel}
              </PersistentPanel>
              <PersistentPanel target={panelTargets.shell}>
                {notesChat}
              </PersistentPanel>
              <PersistentPanel
                target={panelTargets.library}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                {libraryPanel}
              </PersistentPanel>
              <PersistentPanel target={panelTargets.comments}>
                <OwnerCommentsPanel />
              </PersistentPanel>
              <PopOutLayer
                onOpenInEditor={setActiveNodeId}
                onPopInPanel={handlePopInPanel}
                onFloatClosed={handleFloatClosed}
                registerPanelSlot={registerPanelSlot}
                unregisterPanelSlot={unregisterPanelSlot}
              />
            </>
          )}
        </div>
      </DocumentSessionProvider>
    </EditorPrefsProvider>
  );
}

function CheckCircle({ className }: { className: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden className={className}>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path
        d="M4.8 8.2l2.2 2.2 4.2-4.6"
        fill="none"
        stroke="var(--background)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Sync state at a glance (mobile badge + desktop label suffix):
 * gray check = edits saved locally, cloud push pending;
 * spinner = pushing; accent check = synced; red = error.
 */
function SyncStateIcon({ status }: { status: SyncStatus }) {
  if (!status.focusNodeId) return null;

  if (status.error) {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        aria-hidden
        className="text-red-600 dark:text-red-400"
      >
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path
          d="M8 4.5v4.2M8 11.4v.2"
          stroke="var(--background)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (status.syncing) {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        aria-hidden
        className="animate-spin text-muted"
      >
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          opacity="0.25"
        />
        <path
          d="M14 8a6 6 0 0 0-6-6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Typing / debounce window: saved locally, cloud copy now stale.
  if (status.dirty) {
    return <CheckCircle className="text-muted/70" />;
  }

  if (status.syncedAt) {
    return <CheckCircle className="text-accent" />;
  }

  return null;
}

function PanelIcon({ side }: { side: "left" | "right" }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect
        x="1.5"
        y="2.5"
        width="13"
        height="11"
        rx="1.5"
        stroke="currentColor"
      />
      <line
        x1={side === "left" ? 5.5 : 10.5}
        y1="2.5"
        x2={side === "left" ? 5.5 : 10.5}
        y2="13.5"
        stroke="currentColor"
      />
    </svg>
  );
}

