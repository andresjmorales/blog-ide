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
  formatWorkspaceBootLabel,
  shouldShowConnectionDialog,
} from "@/lib/workspace/bootPolicy";
import { OPEN_DOC_FLUSH_TIMEOUT_MS, withTimeout } from "@/lib/net/timeout";
import { UserMenu } from "@/components/UserMenu";
import { AiSidebar } from "@/components/AiSidebar";
import type { AiSelection } from "@/lib/ai/selection";
import { EditorPrefsProvider } from "@/components/EditorPrefsContext";
import { DocumentSessionProvider } from "@/components/DocumentSessionContext";
import { FileExplorer } from "@/components/FileExplorer";
import { UploadStatusBar } from "@/components/UploadStatusBar";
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
import { setTitleFromMarkdown } from "@/lib/workspace/docTitles";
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
import { resolveGithubBindings } from "@/lib/github/files";
import { githubErrorCopy } from "@/lib/github/client";
import {
  fetchGithubFileFromLink,
  GITHUB_IMPORT_LINK_HINT,
} from "@/lib/github/importUrl";
import { githubBasename } from "@/lib/github/repo";
import {
  loadGithubSettings,
  saveGithubSettings,
} from "@/lib/github/settings";
import { loadGithubToken } from "@/lib/github/token";
import { startPushbulletCapture } from "@/lib/pushbullet/runtime";
import { startNtfyCapture } from "@/lib/ntfy/runtime";
import { hydrateAccountSecrets } from "@/lib/secrets/client";
import { NOTES_CHANGED_EVENT } from "@/lib/capture/seen";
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
import type { WorkspaceNode } from "@/lib/workspace/types";
import { classifyConflict } from "@/lib/workspace/conflicts";
import {
  flushSyncQueue,
  openDocument,
  saveLocal,
  syncDocument,
} from "@/lib/sync/engine";
import { openPopOut } from "@/lib/pins/popOutStore";
import { PopOutLayer } from "@/components/pins/PopOutLayer";
import { MobilePinViewer } from "@/components/mobile/MobilePinViewer";
import { MobileSurfaceSwitcher } from "@/components/mobile/MobileSurfaceSwitcher";
import { ShellChat } from "@/components/shell/ShellChat";
import { useAppFrame } from "@/components/shell/useAppFrame";
import { useGithubBackup } from "@/components/shell/useGithubBackup";
import { useIsMobileViewport } from "@/components/shell/useIsMobileViewport";
import { useMobileSurface } from "@/components/shell/useMobileSurface";
import { useWorkspaceTree } from "@/components/shell/useWorkspaceTree";
import {
  SyncStateIcon,
  useStableSyncBanner,
  useSyncStatusLabel,
} from "@/components/shell/SyncState";
import { useUnreadNotes } from "@/components/shell/useUnreadNotes";
import type { MobileSurface } from "@/lib/mobile/surface";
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
  getLibraryServerSnapshot,
  hydrateLibraryFromCloud,
  listLibraryEntries,
  subscribeLibrary,
} from "@/lib/library/sessionLibrary";
import { chatPdfPart } from "@/lib/ai/pdfs";
import {
  COMMENTS_PANEL_EVENT,
  type CommentsPanelRequest,
} from "@/lib/comments/panelBridge";

const MIN_PANEL = 180;
const MAX_PANEL = 480;
const MIN_SHELL = 140;
const MAX_SHELL = 480;


const noopSubscribe = () => () => {};

/** False during SSR and the hydration render, true afterwards. */
function useHydrated() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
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
  const [shellRefreshKey, setShellRefreshKey] = useState(0);
  const getMarkdownForAiRef = useRef<() => string | null>(() => null);
  const applyMarkdownRef = useRef<(markdown: string) => void>(() => {});
  const getSelectionForAiRef = useRef<() => AiSelection | null>(() => null);
  const applySelectionForAiRef = useRef<
    (markdown: string, selection: AiSelection) => boolean
  >(() => false);
  const flushDocumentRef = useRef<() => Promise<void>>(async () => {});
  const [deletedFootnotes, setDeletedFootnotes] = useState<DeletedFootnote[]>(
    []
  );
  const restoreRef = useRef<(id: string) => void>(() => {});
  const dismissRef = useRef<(id: string) => void>(() => {});

  const {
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
  } = useWorkspaceTree(previewMode, userEmail);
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
  const notesChannels = useMemo(
    () =>
      listInboxChannels(nodes).map((node) => ({
        id: node.id,
        name: channelDisplayName(node),
      })),
    [nodes]
  );
  const libraryEntries = useSyncExternalStore(
    subscribeLibrary,
    listLibraryEntries,
    getLibraryServerSnapshot
  );
  const libraryPdfs = useMemo(
    () =>
      libraryEntries
        .filter((entry) => entry.kind === "pdf")
        .map((entry) => ({ id: entry.id, name: entry.name })),
    [libraryEntries]
  );
  // The chat's @ picker lists Library PDFs before the Library panel opens.
  useEffect(() => {
    void hydrateLibraryFromCloud();
  }, []);
  const notesChannelKey = notesChannels
    .map((channel) => `${channel.id}:${channel.name}`)
    .join("|");
  const [resolverCopyId, setResolverCopyId] = useState<string | null>(null);
  const [dismissedConflictId, setDismissedConflictId] = useState<string | null>(
    null
  );
  const [documentReloadKey, setDocumentReloadKey] = useState(0);
  const pushbulletSessionRef = useRef<ReturnType<
    typeof startPushbulletCapture
  > | null>(null);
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
  }, [userEmail, setDocTitles, setActiveNodeId, nodesRef]);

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
  }, [previewMode, nodesRef]);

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

  const closeMobileFiles = useCallback(
    () => setMobileLeftOpen(false),
    [setMobileLeftOpen]
  );
  const { mobileSurface, visitedSurfaces, switchMobileSurface } = useMobileSurface({
    hydrated,
    start: prefs.mobileStartSurface,
    onSwitch: closeMobileFiles,
    onDesktopLaunch: (panel) => applyLayout(showPanel(panelLayout, panel)),
  });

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

  const github = useGithubBackup({
    previewMode,
    nodes,
    nodesRef,
    vaultNames,
    activeNodeId,
    flushDocumentRef,
    applyMarkdownRef,
    onPulled: () => refreshDocTitles(nodesRef.current),
  });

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
  }, [vaultUnlocked, previewMode, nodes.length, refreshTree, nodesRef]);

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

  useAppFrame(isMobile);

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
      github.refresh();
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
      onMapToGithub={previewMode ? undefined : (id) => void github.map(id)}
      onPushToGithub={
        previewMode ? undefined : (id) => void github.push({ nodeId: id })
      }
      onPullFromGithub={
        previewMode ? undefined : (id) => void github.pull({ nodeId: id })
      }
      onDiffWithGithub={
        previewMode ? undefined : (id) => void github.compare(id)
      }
      githubByNode={github.byNode}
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
      notesChannels={previewMode ? [] : notesChannels}
      loadChannelMarkdown={async (channelId) =>
        (await openDocument(channelId)).markdown
      }
      libraryPdfs={libraryPdfs}
      loadPdfPart={async (pdfId, options) => {
        const entry = listLibraryEntries().find((item) => item.id === pdfId);
        if (!entry) throw new Error("That PDF is no longer in your Library.");
        return chatPdfPart(entry, options);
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
                  activeNodeId && github.byNode.has(activeNodeId)
                )}
                githubStatus={
                  activeNodeId
                    ? github.byNode.get(activeNodeId)
                    : undefined
                }
                githubSettingsEpoch={github.epoch}
                onGithubSettingsChanged={github.refresh}
                onPullFromGithub={
                  previewMode || !activeNodeId
                    ? undefined
                    : () =>
                        void github.pull({ nodeId: activeNodeId })
                }
                onDiffWithGithub={
                  previewMode || !activeNodeId
                    ? undefined
                    : () => void github.compare(activeNodeId)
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
                    : () => void github.push({ nodeId: activeNodeId })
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
            githubMapNodes={github.mapNodes}
            githubMapStatuses={github.statuses}
            githubSettingsEpoch={github.epoch}
            onGithubSettingsChanged={github.refresh}
            onPushWorkspace={
              previewMode
                ? undefined
                : () => void github.push("workspace")
            }
            onPullMapped={
              previewMode
                ? undefined
                : () => void github.pull("workspace")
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
          {github.dialogs}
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

