"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/core";
import { DocumentEditor } from "@/components/DocumentEditor";
import {
  EditorOverflowMenu,
  type OverflowItem,
} from "@/components/EditorOverflowMenu";
import { useEditorPrefs } from "@/components/EditorPrefsContext";
import {
  absolutizeSiteRelativeHtml,
  absolutizeSiteRelativeMarkdown,
  ESSAY_SITE_FRONTMATTER_KEY,
  notifyActiveSiteUrl,
  resolveEssaySiteUrl,
  setEssaySiteOverride,
} from "@/lib/siteRelative";
import {
  buildPublicationDocument,
  openPublicationPreviewTab,
  openPublicationPrintTab,
} from "@/lib/preview/publicationHtml";
import { openBiblePin } from "@/lib/pins/pinStore";
import {
  CopyeditDialog,
  type CopyeditTab,
} from "@/components/CopyeditDialog";
import { PublishDialog } from "@/components/PublishDialog";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import { parseFrontmatterField } from "@/lib/markdown/yamlFields";
import { CommentsToolbarButton } from "@/components/comments/OwnerComments";
import { GitHubBehindBadge } from "@/components/GitHubBehindBadge";
import {
  clearCommentSession,
  loadComments,
  refreshComments,
} from "@/lib/comments/store";
import { DiffViewer, LineDiffRows } from "@/components/DiffViewer";
import { compactDiff, unifiedLineDiff } from "@/lib/markdown/diff";
import {
  isLossy,
  normalize,
  previewRoundTrip,
  serializeBody,
} from "@/lib/markdown/pipeline";
import type { DeletedFootnote } from "@/lib/markdown/deletedFootnotes";
import { getLocalDoc } from "@/lib/db/indexed";
import { BOOT_SLOW_HINT_MS, OPEN_DOC_FLUSH_TIMEOUT_MS, withTimeout } from "@/lib/net/timeout";
import {
  fastForwardDocument,
  flushSyncQueue,
  openDocument,
  saveLocal,
  setSyncFocus,
  subscribeCrossTabConflict,
  subscribeRemoteUpdate,
  subscribeSyncStatus,
  syncDocument,
} from "@/lib/sync/engine";
import { rebaseDraft } from "@/lib/sync/reconcile";
import { restoreDocumentRevision } from "@/lib/workspace/api";
import { EDITOR_WORK_MS } from "@/lib/editor/workSchedule";
import {
  RestoreMessage,
  VersionHistoryPanel,
} from "@/components/VersionHistoryPanel";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import {
  parseSpellcheckLangs,
  parseSpellcheckOverride,
  primaryLang,
  resolveSpellcheckEnabled,
  writeSpellcheckLangs,
  writeSpellcheckOverride,
  type SpellcheckOverride,
} from "@/lib/markdown/spellcheckFrontmatter";
import {
  fileNameMatchesTitle,
  fileNameToTitle,
  parseTitle,
  titleToFileName,
  writeTitle,
} from "@/lib/markdown/titleFrontmatter";
import { normalizeEssayTitle } from "@/lib/markdown/docTitle";
import {
  migrateLegacySubtitle,
  parseSubtitle,
  writeSubtitle,
} from "@/lib/markdown/subtitle";
import { parseAuthor, writeAuthor } from "@/lib/markdown/author";
import { writeSubstackIntro } from "@/lib/markdown/substackIntro";
import {
  parsePublication,
  writePublication,
} from "@/lib/markdown/publication";
import { EssaySettingsPanel, type EssayTab } from "@/components/EssaySettingsPanel";
import { EssayTitleBlock } from "@/components/EssayTitleBlock";
import { KebabIcon } from "@/components/icons";
import { MarkdownSplitView } from "@/components/MarkdownSplitView";
import { convertMarkdownFootnoteLinks } from "@/lib/import/footnotePaste";
import { getActiveProvider, loadAiKeys } from "@/lib/ai/keys";
import { chatCompletion, IMPORT_CLEANUP_SYSTEM, unwrapMarkdownReply } from "@/lib/ai/client";
import {
  getSourceSelection,
  getWysiwygSelection,
  replaceSourceRange,
  replaceWysiwygRange,
  type AiSelection,
} from "@/lib/ai/selection";
import { useAppDialog } from "@/components/AppDialog";
import { showCopiedToast, showErrorToast, showSuccessToast } from "@/lib/ui/toast";
import {
  copyDocumentForPaste,
  copyMarkdownToClipboard,
  downloadHtmlDocument,
  downloadMarkdown,
} from "@/lib/export/document";
import { htmlForPublishTarget, type PublishCopyTarget } from "@/lib/export/clipboardHtml";
import {
  richTextFromEditor,
  richTextFromMarkdown,
} from "@/lib/export/richTextClipboard";
import {
  exportMarkdownAsDocx,
  exportMarkdownAsPdf,
} from "@/lib/pandoc/client";
import {
  pushWorkspaceToGithubWithStatus,
  showGithubPushToast,
} from "@/lib/github/push";
import { githubActionMenuItems } from "@/lib/github/menu";
import type { GithubMapStatus } from "@/lib/github/types";
import { bodyStartPos } from "@/lib/editor/bodyStart";
import { openPopOut } from "@/lib/pins/popOutStore";
import {
  formatConflictTimestamp,
  type ConflictPresentation,
} from "@/lib/workspace/conflicts";
import { VAULT_SERVER_FEATURE_REASON } from "@/lib/vault/copy";
import { isVaultNamePlaceholder } from "@/lib/vault/names";

/**
 * Browser "Leave site?" prompt, armed only while a draft exists that has not
 * reached IndexedDB yet (a sub-second window after typing, or longer if the
 * local write is failing). Added/removed on demand so an idle page keeps its
 * back/forward-cache eligibility.
 */
function warnUnsavedDraft(event: BeforeUnloadEvent) {
  event.preventDefault();
  // Legacy browsers only show the prompt when returnValue is set.
  event.returnValue = "";
}

const SAMPLE_DOC = `---
title: Welcome to BlogIDE
status: draft
---

This is preview mode. Connect Supabase to persist documents.
`;

function unpackDocument(
  markdown: string,
  fallbackFileName?: string | null
) {
  const normalized = normalizeEssayTitle(markdown, fallbackFileName);
  const legacy = migrateLegacySubtitle(normalized.body);
  let frontmatter = normalized.frontmatter;
  let subtitle = parseSubtitle(frontmatter);
  if (!subtitle && legacy.subtitle) {
    subtitle = legacy.subtitle;
    frontmatter = writeSubtitle(frontmatter, subtitle);
  }
  const author = parseAuthor(frontmatter);
  const publication = parsePublication(frontmatter);
  // Whitespace-only bodies render identically to empty ones but defeat the
  // editor's is-empty detection (placeholder missing, stray caret line).
  const body = legacy.body.trim() === "" ? "" : legacy.body;
  const changed =
    normalized.changed ||
    frontmatter !== normalized.frontmatter ||
    legacy.body !== normalized.body ||
    body !== legacy.body;
  return {
    frontmatter,
    subtitle,
    author,
    publication,
    body,
    title: normalized.title,
    changed,
  };
}

function packDocument(
  frontmatter: string,
  subtitle: string,
  author: string,
  publication: string,
  body: string
): string {
  const fm = writePublication(
    writeAuthor(writeSubtitle(frontmatter, subtitle), author),
    publication
  );
  if (!fm) return body;
  // Blank line between the closing --- and the essay content.
  return `${fm}\n${body.replace(/^\n+/, "")}`;
}

/**
 * Rewrite only the frontmatter block of a raw markdown buffer, leaving the
 * body byte-for-byte as typed.
 */
function replaceSourceFrontmatter(
  source: string,
  transform: (frontmatter: string) => string
): string {
  const { frontmatter, body } = splitFrontmatter(source);
  const next = transform(frontmatter);
  if (next === frontmatter) return source;
  if (!frontmatter && next && body && !body.startsWith("\n")) {
    return `${next}\n${body}`;
  }
  return next + body;
}

type Mode = "wysiwyg" | "split" | "source";

function isMarkdownCanonical(mode: Mode): boolean {
  return mode === "split" || mode === "source";
}

function preferMarkdownOnlyPane(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 767px)").matches
  );
}

type Props = {
  nodeId: string | null;
  /** Current workspace file name for the open document (e.g. essay.md). */
  documentName?: string | null;
  /** When false, title edits won't rename the file. */
  canRenameDocument?: boolean;
  conflict?: ConflictPresentation | null;
  onReviewConflict?: () => void;
  previewMode?: boolean;
  onDeletedFootnotesChange: (deleted: DeletedFootnote[]) => void;
  registerDeletedActions: (actions: {
    restore: (id: string) => void;
    dismiss: (id: string) => void;
  }) => void;
  onDocumentLoaded?: (markdown: string) => void;
  /** Keep the Files tab label in sync when the essay title changes. */
  onExplorerTitleChange?: (nodeId: string, title: string) => void;
  onRequestTreeRefresh?: () => void;
  onRenameDocument?: (
    nodeId: string,
    fileName: string
  ) => Promise<string | void>;
  githubMapped?: boolean;
  githubStatus?: GithubMapStatus;
  githubSettingsEpoch?: number;
  onGithubSettingsChanged?: () => void;
  onPullFromGithub?: () => void;
  onDiffWithGithub?: () => void;
  onPushToGithub?: () => void;
  /** Pull current essay markdown when the AI sidebar sends / cleans. */
  registerGetMarkdownForAi?: (get: () => string | null) => void;
  registerApplyMarkdown?: (apply: (markdown: string) => void) => void;
  registerGetSelectionForAi?: (get: () => AiSelection | null) => void;
  registerApplySelectionForAi?: (
    apply: (markdown: string, selection: AiSelection) => boolean
  ) => void;
  /** Flush the open essay to IndexedDB (GitHub push, etc.). */
  registerFlushDocument?: (flush: () => Promise<void>) => void;
  /** Docked under the prose column (between Outline and sidenotes). */
  shellDock?: ReactNode;
  /** Vault essays skip server features (Pandoc, AI cleanup, link check). */
  inVault?: boolean;
};

export function DocumentWorkspace({
  nodeId,
  documentName = null,
  canRenameDocument = true,
  conflict = null,
  onReviewConflict,
  previewMode = false,
  onDeletedFootnotesChange,
  registerDeletedActions,
  onDocumentLoaded,
  onExplorerTitleChange,
  onRequestTreeRefresh,
  onRenameDocument,
  githubMapped = false,
  githubStatus,
  githubSettingsEpoch = 0,
  onGithubSettingsChanged,
  onPullFromGithub,
  onDiffWithGithub,
  onPushToGithub,
  registerGetMarkdownForAi,
  registerApplyMarkdown,
  registerGetSelectionForAi,
  registerApplySelectionForAi,
  registerFlushDocument,
  shellDock,
  inVault = false,
}: Props) {
  const dialog = useAppDialog();
  const [{ frontmatter, subtitle, author, publication, body }, setDoc] =
    useState(() => {
      const unpacked = unpackDocument(SAMPLE_DOC);
      return {
        frontmatter: unpacked.frontmatter,
        subtitle: unpacked.subtitle,
        author: unpacked.author,
        publication: unpacked.publication,
        body: unpacked.body,
      };
    });
  const documentNameRef = useRef(documentName);
  const [mode, setMode] = useState<Mode>("wysiwyg");
  const modeRef = useRef(mode);
  const [sourceText, setSourceText] = useState("");
  const sourceTextRef = useRef(sourceText);
  useEffect(() => {
    sourceTextRef.current = sourceText;
  }, [sourceText]);
  const [outlineOpen, setOutlineOpen] = useState(true);
  /** Outline/sidenotes before entering split/source — restored on exit. */
  const [railsSnapshot, setRailsSnapshot] = useState<{
    outlineOpen: boolean;
    sidenotes: boolean;
  } | null>(null);
  /** Apply sidenotes restore after render (avoid updatePrefs during render). */
  const [pendingSidenotesRestore, setPendingSidenotesRestore] = useState<
    boolean | null
  >(null);
  const [lossyDiffOpen, setLossyDiffOpen] = useState(false);
  const [essaySettingsOpen, setEssaySettingsOpen] = useState(false);
  const [essaySettingsTab, setEssaySettingsTab] = useState<EssayTab>("general");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupTab, setCleanupTab] = useState<CopyeditTab>("check");
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSnapshot, setPublishSnapshot] = useState("");
  const [cleanupEditor, setCleanupEditor] = useState<Editor | null>(null);
  const [loading, setLoading] = useState(false);
  const [openingSlow, setOpeningSlow] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baseVersion, setBaseVersion] = useState(1);
  const editorRef = useRef<Editor | null>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const flushMarkdownRef = useRef<(() => void) | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Markdown handed to persistMarkdown but not yet written to IndexedDB. */
  const pendingLocalRef = useRef<{ nodeId: string; markdown: string } | null>(
    null
  );
  /** Last markdown written locally — skip no-op saves from flush paths. */
  const lastPersistedRef = useRef<string | null>(null);
  const baseVersionRef = useRef(1);
  /** IndexedDB draft writes started but not yet committed. */
  const localWritesInFlightRef = useRef(0);
  const nodeIdRef = useRef(nodeId);
  const syncingNameRef = useRef(false);
  const prevDocumentNameRef = useRef<string | null | undefined>(documentName);
  const { prefs, updatePrefs } = useEditorPrefs();
  const persistEnabled = isSupabaseConfigured() && !previewMode && !!nodeId;
  // Vault essays can't be shared, so they never carry comment threads.
  const commentNodeId = persistEnabled && !inVault ? nodeId : null;

  // Comment threads from people this essay is shared with. Re-checked when
  // the tab comes back and every few minutes while it is visible (there is
  // no realtime channel; the rail also has a refresh button).
  useEffect(() => {
    if (!commentNodeId) {
      clearCommentSession();
      return;
    }
    void loadComments(commentNodeId);
    function onVisible() {
      if (document.visibilityState === "visible") void refreshComments();
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshComments();
    }, 3 * 60 * 1000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [commentNodeId]);
  useEffect(() => () => clearCommentSession(), []);
  // Split/source: the raw buffer is canonical and `doc` is only refreshed on
  // the way back to rich text, so settings read the buffer's frontmatter.
  const liveFrontmatter = isMarkdownCanonical(mode)
    ? splitFrontmatter(sourceText).frontmatter
    : frontmatter;
  const documentLanguages = parseSpellcheckLangs(liveFrontmatter);
  const spellcheckOverride = parseSpellcheckOverride(liveFrontmatter);
  const spellcheckEnabled = resolveSpellcheckEnabled(
    spellcheckOverride,
    prefs.spellcheckEnabled
  );
  const spellcheckLanguages =
    documentLanguages.length > 0
      ? documentLanguages
      : prefs.spellcheckLanguages;
  const spellcheckLang = primaryLang(spellcheckLanguages);
  const essayTitle =
    parseTitle(liveFrontmatter) ??
    (documentName ? fileNameToTitle(documentName) : "Untitled");
  const persistMarkdownRef = useRef<(full: string) => void>(() => {});
  const onRenameRef = useRef(onRenameDocument);
  // Mirror of doc state so event-time flushes can pack markdown without
  // waiting on a React render (setState updaters run async).
  // An essay hosted somewhere else can name its own site in `main_site:`;
  // otherwise site-relative paths use the account's Main site.
  const essayMainSite = parseFrontmatterField(
    frontmatter,
    ESSAY_SITE_FRONTMATTER_KEY
  );
  const essaySiteUrl = resolveEssaySiteUrl(essayMainSite, prefs.siteUrl);
  // Set during render (silently) so the editor below draws links with it.
  setEssaySiteOverride(essayMainSite);
  useEffect(() => {
    // Re-set here too: the previous cleanup runs after this render's set.
    setEssaySiteOverride(essayMainSite);
    notifyActiveSiteUrl();
    return () => {
      setEssaySiteOverride("");
      notifyActiveSiteUrl();
    };
  }, [essayMainSite]);

  const docRef = useRef({ frontmatter, subtitle, author, publication, body });
  useEffect(() => {
    docRef.current = { frontmatter, subtitle, author, publication, body };
  });

  /**
   * In split/source, apply a frontmatter edit (Essay settings, Files rename)
   * to the raw buffer and return it; null in rich text. Packing from `doc`
   * there would save the body as it was when split view opened, silently
   * discarding everything typed since.
   */
  const rewriteSourceFrontmatter = useCallback(
    (
      transform: (frontmatter: string) => string,
      { persist = true }: { persist?: boolean } = {}
    ): string | null => {
      if (!isMarkdownCanonical(modeRef.current)) return null;
      const current = sourceTextRef.current;
      const next = replaceSourceFrontmatter(current, transform);
      if (next !== current) {
        sourceTextRef.current = next;
        setSourceText(next);
        if (persist) persistMarkdownRef.current(next);
      }
      return next;
    },
    []
  );

  // Reset during render when switching docs so the previous essay never paints /
  // autosaves under the new id (avoids setState-in-effect).
  const [docNodeId, setDocNodeId] = useState(nodeId);
  if (docNodeId !== nodeId) {
    setDocNodeId(nodeId);
    setDoc({
      frontmatter: "---\ntitle: Untitled\nstatus: draft\n---\n",
      subtitle: "",
      author: "",
      publication: "",
      body: "",
    });
    // Clear the previous document's raw markdown so a source-mode switch can
    // never render (and then autosave) the old essay under the new id. The
    // loader repopulates it once the new document arrives.
    setSourceText("");
    // Always open the new document in rich text, even if the previous one
    // was being viewed as raw markdown.
    setMode("wysiwyg");
    if (railsSnapshot) {
      setOutlineOpen(railsSnapshot.outlineOpen);
      setPendingSidenotesRestore(railsSnapshot.sidenotes);
      setRailsSnapshot(null);
    }
    setLoading(Boolean(persistEnabled && nodeId));
    setOpeningSlow(false);
    setLoadError(null);
  }

  useEffect(() => {
    if (pendingSidenotesRestore === null) return;
    const sidenotes = pendingSidenotesRestore;
    const timer = window.setTimeout(() => {
      updatePrefs({ sidenotes });
      setPendingSidenotesRestore(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingSidenotesRestore, updatePrefs]);

  useEffect(() => {
    onRenameRef.current = onRenameDocument;
  }, [onRenameDocument]);

  useEffect(() => {
    documentNameRef.current = documentName;
  }, [documentName]);

  useEffect(() => {
    baseVersionRef.current = baseVersion;
  }, [baseVersion]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    nodeIdRef.current = nodeId;
    // Seed with this render's name so a newly opened doc isn't treated as a rename.
    prevDocumentNameRef.current = documentName;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when switching documents
  }, [nodeId]);

  // Status bar describes this essay only (inbox/pop-out opens won't clobber it).
  useEffect(() => {
    setSyncFocus(nodeId);
    return () => {
      setSyncFocus(null);
    };
  }, [nodeId]);

  // Browser tab names the essay being edited.
  useEffect(() => {
    const title = essayTitle.trim();
    document.title =
      title && title !== "Untitled"
        ? `${title} · BlogIDE Editor`
        : "BlogIDE Editor";
    return () => {
      document.title = "BlogIDE";
    };
  }, [essayTitle]);

  const restoreDeletedFootnote = useCallback((id: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.chain().focus("end").restoreDeletedFootnote(id).run();
  }, []);

  const dismissDeletedFootnote = useCallback((id: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.commands.dismissDeletedFootnote(id);
  }, []);

  useEffect(() => {
    registerDeletedActions({
      restore: restoreDeletedFootnote,
      dismiss: dismissDeletedFootnote,
    });
  }, [
    registerDeletedActions,
    restoreDeletedFootnote,
    dismissDeletedFootnote,
  ]);

  useEffect(() => {
    if (isMarkdownCanonical(mode)) onDeletedFootnotesChange([]);
  }, [mode, onDeletedFootnotesChange]);

  const syncUnloadGuard = useCallback(() => {
    if (pendingLocalRef.current || localWritesInFlightRef.current > 0) {
      window.addEventListener("beforeunload", warnUnsavedDraft);
    } else {
      window.removeEventListener("beforeunload", warnUnsavedDraft);
    }
  }, []);

  useEffect(
    () => () => window.removeEventListener("beforeunload", warnUnsavedDraft),
    []
  );

  /**
   * Write one draft to IndexedDB. If the write fails (storage full, blocked,
   * evicted) the draft goes back into pendingLocalRef — unless newer typing
   * already replaced it — so the next blur / hide / 60s flush retries it
   * instead of silently dropping it.
   */
  const writeLocalDraft = useCallback(
    async (pending: { nodeId: string; markdown: string }): Promise<void> => {
      localWritesInFlightRef.current += 1;
      syncUnloadGuard();
      try {
        await saveLocal(pending.nodeId, pending.markdown, baseVersionRef.current);
      } catch (error) {
        if (!pendingLocalRef.current) pendingLocalRef.current = pending;
        if (lastPersistedRef.current === pending.markdown) {
          lastPersistedRef.current = null;
        }
        throw error;
      } finally {
        localWritesInFlightRef.current -= 1;
        syncUnloadGuard();
      }
    },
    [syncUnloadGuard]
  );

  /**
   * Write any debounced-but-unsaved draft to IndexedDB right now. Called on
   * blur / hide / doc switch so a fast tab close can't drop the last ~1s of
   * typing that was still sitting in the autosave timer.
   */
  const commitPendingLocal = useCallback((): Promise<void> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const pending = pendingLocalRef.current;
    if (!pending) return Promise.resolve();
    pendingLocalRef.current = null;
    lastPersistedRef.current = pending.markdown;
    return writeLocalDraft(pending);
  }, [writeLocalDraft]);

  useEffect(() => {
    if (!loading) return;
    const id = window.setTimeout(() => setOpeningSlow(true), BOOT_SLOW_HINT_MS);
    return () => window.clearTimeout(id);
  }, [loading]);

  // Load document when node changes.
  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!persistEnabled || !nodeId) {
        const unpacked = unpackDocument(SAMPLE_DOC);
        setDoc({
          frontmatter: unpacked.frontmatter,
          subtitle: unpacked.subtitle,
          author: unpacked.author,
          publication: unpacked.publication,
          body: unpacked.body,
        });
        setBaseVersion(1);
        setLoadError(null);
        return;
      }

      setLoading(true);
      setLoadError(null);
      try {
        // Don't let a hung sync queue block opening the local copy.
        await withTimeout(flushSyncQueue(), OPEN_DOC_FLUSH_TIMEOUT_MS).catch(
          () => undefined
        );
        const opened = await openDocument(nodeId);
        if (cancelled) return;
        pendingLocalRef.current = null;
        syncUnloadGuard();
        lastPersistedRef.current = opened.markdown;
        const unpacked = unpackDocument(
          opened.markdown,
          documentNameRef.current
        );
        setDoc({
          frontmatter: unpacked.frontmatter,
          subtitle: unpacked.subtitle,
          author: unpacked.author,
          publication: unpacked.publication,
          body: unpacked.body,
        });
        setBaseVersion(opened.baseVersion);
        const packed = packDocument(
          unpacked.frontmatter,
          unpacked.subtitle,
          unpacked.author,
          unpacked.publication,
          unpacked.body
        );
        // Keep the source view showing THIS document. Without this, switching
        // essays while in markdown mode left the previous essay's text in the
        // textarea, and a keystroke would save it over the new document.
        if (isMarkdownCanonical(modeRef.current)) {
          setSourceText(packed);
        }
        if (unpacked.changed) {
          // Persist migration of legacy `# Title` out of the body.
          persistMarkdownRef.current(packed);
        }
        onDocumentLoaded?.(packed);
        if (opened.dirty) {
          void syncDocument(nodeId).then(() => onRequestTreeRefresh?.());
        }
      } catch (error) {
        if (cancelled) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not open document."
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
          setOpeningSlow(false);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
      if (syncTimer.current) clearTimeout(syncTimer.current);
      // Persist any draft still sitting in the autosave debounce before the
      // editor for this doc goes away (doc switch / unmount).
      const pending = pendingLocalRef.current;
      void commitPendingLocal()
        .then(() => {
          if (pending) void syncDocument(pending.nodeId);
        })
        .catch(() => {
          // Draft kept in memory; the status badge shows the local-save error.
        });
    };
  }, [
    nodeId,
    persistEnabled,
    onDocumentLoaded,
    onRequestTreeRefresh,
    commitPendingLocal,
    syncUnloadGuard,
  ]);

  const syncFilenameFromTitle = useCallback(
    async (fullMarkdown: string) => {
      if (
        !persistEnabled ||
        !nodeId ||
        !canRenameDocument ||
        conflict?.unresolved ||
        !onRenameRef.current ||
        syncingNameRef.current
      ) {
        return;
      }
      const title = parseTitle(splitFrontmatter(fullMarkdown).frontmatter);
      if (!title || !documentName) return;
      if (isVaultNamePlaceholder(documentName) || isVaultNamePlaceholder(title)) {
        return;
      }
      if (fileNameMatchesTitle(documentName, title)) return;
      const desired = titleToFileName(title);
      syncingNameRef.current = true;
      try {
        const finalName = await onRenameRef.current(nodeId, desired);
        prevDocumentNameRef.current = finalName || desired;
      } finally {
        syncingNameRef.current = false;
      }
    },
    [
      persistEnabled,
      nodeId,
      canRenameDocument,
      conflict?.unresolved,
      documentName,
    ]
  );

  const persistMarkdown = useCallback(
    (fullMarkdown: string) => {
      if (!persistEnabled || !nodeId) return;
      if (fullMarkdown === lastPersistedRef.current) return;
      pendingLocalRef.current = { nodeId, markdown: fullMarkdown };
      syncUnloadGuard();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        const pending = pendingLocalRef.current;
        if (!pending || pending.nodeId !== nodeId) return;
        pendingLocalRef.current = null;
        lastPersistedRef.current = pending.markdown;
        void writeLocalDraft(pending).then(
          () => {
            void syncFilenameFromTitle(pending.markdown);
            if (syncTimer.current) clearTimeout(syncTimer.current);
            syncTimer.current = setTimeout(() => {
              void syncDocument(nodeId).then(async () => {
                const local = await getLocalDoc(nodeId);
                if (local && nodeIdRef.current === nodeId) {
                  setBaseVersion(local.baseVersion);
                }
                onRequestTreeRefresh?.();
              });
            }, EDITOR_WORK_MS.cloudSync);
          },
          () => {
            // Draft kept in memory for the next flush to retry.
          }
        );
      }, EDITOR_WORK_MS.localPersist);
    },
    [
      persistEnabled,
      nodeId,
      onRequestTreeRefresh,
      syncFilenameFromTitle,
      setBaseVersion,
      syncUnloadGuard,
      writeLocalDraft,
    ]
  );

  useEffect(() => {
    persistMarkdownRef.current = persistMarkdown;
  }, [persistMarkdown]);

  const getMarkdownForAi = useCallback(() => {
    flushMarkdownRef.current?.();
    if (isMarkdownCanonical(mode)) return sourceText || null;
    const editor = editorRef.current;
    const nextBody = editor ? serializeBody(editor.getJSON()) : body;
    return packDocument(
      frontmatter,
      subtitle,
      author,
      publication,
      nextBody
    );
  }, [mode, sourceText, frontmatter, subtitle, author, publication, body]);

  const applyMarkdown = useCallback(
    (markdown: string) => {
      const unpacked = unpackDocument(markdown, documentName);
      const packed = packDocument(
        unpacked.frontmatter,
        unpacked.subtitle,
        unpacked.author,
        unpacked.publication,
        unpacked.body
      );
      setDoc({
        frontmatter: unpacked.frontmatter,
        subtitle: unpacked.subtitle,
        author: unpacked.author,
        publication: unpacked.publication,
        body: unpacked.body,
      });
      if (isMarkdownCanonical(mode)) setSourceText(packed);
      persistMarkdownRef.current(packed);
    },
    [documentName, mode]
  );

  useEffect(() => {
    registerGetMarkdownForAi?.(getMarkdownForAi);
  }, [registerGetMarkdownForAi, getMarkdownForAi]);

  useEffect(() => {
    registerApplyMarkdown?.(applyMarkdown);
  }, [registerApplyMarkdown, applyMarkdown]);

  useEffect(() => {
    registerFlushDocument?.(() => {
      flushMarkdownRef.current?.();
      return commitPendingLocal().catch(() => {
        // Draft stays pending; the status badge shows the local-save error.
      });
    });
  }, [registerFlushDocument, commitPendingLocal]);

  const getSelectionForAi = useCallback((): AiSelection | null => {
    if (isMarkdownCanonical(mode)) {
      const el = sourceTextareaRef.current;
      if (!el) return null;
      return getSourceSelection(
        sourceText,
        el.selectionStart,
        el.selectionEnd
      );
    }
    const editor = editorRef.current;
    if (!editor) return null;
    return getWysiwygSelection(editor);
  }, [mode, sourceText]);

  const applySelectionForAi = useCallback(
    (markdown: string, selection: AiSelection): boolean => {
      if (selection.mode === "wysiwyg" && !isMarkdownCanonical(mode)) {
        const editor = editorRef.current;
        if (!editor) return false;
        const live = getWysiwygSelection(editor);
        if (live && live.text === selection.text) {
          return replaceWysiwygRange(editor, live.from, live.to, markdown);
        }
        if (selection.from >= 0 && selection.to >= selection.from) {
          return replaceWysiwygRange(
            editor,
            selection.from,
            selection.to,
            markdown
          );
        }
        return false;
      }

      const full = isMarkdownCanonical(mode)
        ? sourceText
        : packDocument(frontmatter, subtitle, author, publication, body);

      let from = selection.from;
      let to = selection.to;
      if (
        from < 0 ||
        to < from ||
        full.slice(from, to) !== selection.text
      ) {
        const index = full.indexOf(selection.text);
        if (index === -1) return false;
        from = index;
        to = index + selection.text.length;
      }
      const next = replaceSourceRange(full, from, to, markdown);
      if (next == null) return false;
      applyMarkdown(next);
      return true;
    },
    [
      mode,
      sourceText,
      frontmatter,
      subtitle,
      author,
      publication,
      body,
      applyMarkdown,
    ]
  );

  useEffect(() => {
    registerGetSelectionForAi?.(getSelectionForAi);
  }, [registerGetSelectionForAi, getSelectionForAi]);

  useEffect(() => {
    registerApplySelectionForAi?.(applySelectionForAi);
  }, [registerApplySelectionForAi, applySelectionForAi]);

  const runAiImportCleanup = useCallback(async () => {
    if (inVault) {
      await dialog.confirm({
        title: "Unavailable in the vault",
        message: VAULT_SERVER_FEATURE_REASON,
        confirmLabel: "OK",
        cancelLabel: "Close",
      });
      return;
    }
    const full = isMarkdownCanonical(mode)
      ? sourceText
      : packDocument(frontmatter, subtitle, author, publication, body);
    const provider = getActiveProvider(loadAiKeys());
    if (!provider) {
      await dialog.confirm({
        title: "Add an API key",
        message: "Save an Anthropic or OpenAI key under Settings → Integrations to clean imports with AI.",
        confirmLabel: "OK",
        cancelLabel: "Close",
      });
      return;
    }
    try {
      const reply = await chatCompletion({
        messages: [
          {
            role: "user",
            content: `Clean up this pasted essay for BlogIDE:\n\n${full}`,
          },
        ],
        system: IMPORT_CLEANUP_SYSTEM,
        provider,
      });
      const cleaned = unwrapMarkdownReply(reply);
      if (!cleaned) throw new Error("The model returned an empty document.");
      applyMarkdown(cleaned);
    } catch (error) {
      showErrorToast(error, "Could not clean import.", "ai-import-cleanup");
    }
  }, [
    mode,
    sourceText,
    frontmatter,
    subtitle,
    author,
    publication,
    body,
    applyMarkdown,
    dialog,
    inVault,
  ]);

  const convertFootnoteLinks = useCallback(async () => {
    const full = isMarkdownCanonical(mode)
      ? sourceText
      : packDocument(frontmatter, subtitle, author, publication, body);
    const { markdown, converted } = convertMarkdownFootnoteLinks(full);
    if (converted > 0) {
      applyMarkdown(markdown);
      return;
    }

    const provider = getActiveProvider(loadAiKeys());
    if (provider) {
      const ok = await dialog.confirm({
        title: "Clean with AI?",
        message:
          "No simple footnote links were found. Run AI cleanup for footnotes, headings, and quote-like indentation?",
        confirmLabel: "Clean with AI",
      });
      if (!ok) return;
      await runAiImportCleanup();
      return;
    }

    await dialog.confirm({
      title: "Nothing to convert",
      message:
        "No Substack-style footnote links or split note blocks matched. Re-paste from Substack, or add an API key and use Copyedit → Import fixes → Clean with AI.",
      confirmLabel: "OK",
      cancelLabel: "Close",
    });
  }, [
    mode,
    sourceText,
    frontmatter,
    subtitle,
    author,
    publication,
    body,
    applyMarkdown,
    dialog,
    runAiImportCleanup,
  ]);

  // External rename (Files panel) → update frontmatter title.
  // Queue the write so we don't setState synchronously inside the effect body.
  // Skip while loading: otherwise a new doc can briefly inherit the previous body
  // and autosave it under the new node id (looks like "New document" cloned the open essay).
  // Skip when the new file name is only the sanitized/uniquified form of the
  // current title (title-driven rename) so "Document: 1" is not stomped to
  // "Document 1".
  useEffect(() => {
    if (
      loading ||
      !documentName ||
      syncingNameRef.current ||
      conflict?.unresolved
    ) {
      return;
    }
    if (isVaultNamePlaceholder(documentName)) return;
    if (prevDocumentNameRef.current === documentName) return;
    const prev = prevDocumentNameRef.current;
    prevDocumentNameRef.current = documentName;
    // Vault overlay arriving is not a Files rename. Do not copy "encrypted"
    // into the title, and do not copy the filename stem over a real title.
    if (
      inVault &&
      (prev == null || prev === "" || isVaultNamePlaceholder(prev))
    ) {
      return;
    }
    const fromFile = fileNameToTitle(documentName);
    const timer = window.setTimeout(() => {
      if (loading) return;
      const retitled = (fm: string) => {
        const current = parseTitle(fm);
        if (current === fromFile) return fm;
        if (current && fileNameMatchesTitle(documentName, current)) return fm;
        return writeTitle(fm, fromFile);
      };
      if (rewriteSourceFrontmatter(retitled) != null) return;
      setDoc((prev) => {
        const nextFrontmatter = retitled(prev.frontmatter);
        if (nextFrontmatter === prev.frontmatter) return prev;
        const next = {
          frontmatter: nextFrontmatter,
          subtitle: prev.subtitle,
          author: prev.author,
          publication: prev.publication,
          body: prev.body,
        };
        persistMarkdownRef.current(
          packDocument(
            next.frontmatter,
            next.subtitle,
            next.author,
            next.publication,
            next.body
          )
        );
        return next;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    documentName,
    loading,
    conflict?.unresolved,
    inVault,
    rewriteSourceFrontmatter,
  ]);

  const setDocumentLanguages = useCallback((languages: string[]) => {
    if (
      rewriteSourceFrontmatter((fm) => writeSpellcheckLangs(fm, languages)) !=
      null
    ) {
      return;
    }
    setDoc((current) => {
      const nextFrontmatter = writeSpellcheckLangs(
        current.frontmatter,
        languages
      );
      const next = {
        frontmatter: nextFrontmatter,
        subtitle: current.subtitle,
        author: current.author,
        publication: current.publication,
        body: current.body,
      };
      persistMarkdownRef.current(
        packDocument(
          next.frontmatter,
          next.subtitle,
          next.author,
          next.publication,
          next.body
        )
      );
      return next;
    });
  }, [rewriteSourceFrontmatter]);

  const setSpellcheckOverride = useCallback((override: SpellcheckOverride) => {
    if (
      rewriteSourceFrontmatter((fm) => writeSpellcheckOverride(fm, override)) !=
      null
    ) {
      return;
    }
    setDoc((current) => {
      const nextFrontmatter = writeSpellcheckOverride(
        current.frontmatter,
        override
      );
      const next = {
        frontmatter: nextFrontmatter,
        subtitle: current.subtitle,
        author: current.author,
        publication: current.publication,
        body: current.body,
      };
      persistMarkdownRef.current(
        packDocument(
          next.frontmatter,
          next.subtitle,
          next.author,
          next.publication,
          next.body
        )
      );
      return next;
    });
  }, [rewriteSourceFrontmatter]);

  const setEssayTitle = useCallback(
    (title: string) => {
      const cleaned = title.trim() || "Untitled";
      // Saved directly below (not debounced), so don't queue a persist here.
      let packed = rewriteSourceFrontmatter(
        (fm) => writeTitle(fm, cleaned),
        { persist: false }
      );
      if (packed == null) {
        const current = docRef.current;
        const nextFrontmatter = writeTitle(current.frontmatter, cleaned);
        const next = {
          frontmatter: nextFrontmatter,
          subtitle: current.subtitle,
          author: current.author,
          publication: current.publication,
          body: current.body,
        };
        packed = packDocument(
          next.frontmatter,
          next.subtitle,
          next.author,
          next.publication,
          next.body
        );
        setDoc(next);
        docRef.current = next;
      }
      const savedMarkdown = packed;
      if (nodeId) onExplorerTitleChange?.(nodeId, cleaned);

      if (!persistEnabled || !nodeId) return;

      // Flush the title into IndexedDB before rename→refreshTree so
      // loadDocumentTitles cannot re-paint the previous frontmatter title over
      // the new filename (and so a newly opened tab sees the updated label).
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      pendingLocalRef.current = null;
      lastPersistedRef.current = savedMarkdown;

      void (async () => {
        await saveLocal(nodeId, savedMarkdown, baseVersionRef.current);

        if (
          canRenameDocument &&
          !conflict?.unresolved &&
          onRenameRef.current &&
          documentNameRef.current &&
          !isVaultNamePlaceholder(documentNameRef.current) &&
          !isVaultNamePlaceholder(cleaned) &&
          !fileNameMatchesTitle(documentNameRef.current, cleaned)
        ) {
          const desired = titleToFileName(cleaned);
          syncingNameRef.current = true;
          try {
            const finalName = await onRenameRef.current(nodeId, desired);
            prevDocumentNameRef.current = finalName || desired;
          } finally {
            syncingNameRef.current = false;
          }
        }

        if (syncTimer.current) clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(() => {
          void syncDocument(nodeId).then(async () => {
            const local = await getLocalDoc(nodeId);
            if (local && nodeIdRef.current === nodeId) {
              setBaseVersion(local.baseVersion);
            }
            onRequestTreeRefresh?.();
          });
        }, 1500);
      })();
    },
    [
      persistEnabled,
      nodeId,
      canRenameDocument,
      conflict?.unresolved,
      onExplorerTitleChange,
      onRequestTreeRefresh,
      setBaseVersion,
      rewriteSourceFrontmatter,
    ]
  );

  const commitSubtitle = useCallback((next: string) => {
    setDoc((current) => {
      if (current.subtitle === next) return current;
      const nextFrontmatter = writeSubtitle(current.frontmatter, next);
      const updated = {
        frontmatter: nextFrontmatter,
        subtitle: next,
        author: current.author,
        publication: current.publication,
        body: current.body,
      };
      persistMarkdownRef.current(
        packDocument(
          updated.frontmatter,
          updated.subtitle,
          updated.author,
          updated.publication,
          updated.body
        )
      );
      return updated;
    });
  }, []);

  const commitFrontmatter = useCallback((nextFrontmatter: string) => {
    setDoc((current) => {
      if (current.frontmatter === nextFrontmatter) return current;
      const updated = {
        frontmatter: nextFrontmatter,
        subtitle: parseSubtitle(nextFrontmatter),
        author: parseAuthor(nextFrontmatter),
        publication: parsePublication(nextFrontmatter),
        body: current.body,
      };
      persistMarkdownRef.current(
        packDocument(
          updated.frontmatter,
          updated.subtitle,
          updated.author,
          updated.publication,
          updated.body
        )
      );
      return updated;
    });
  }, []);

  const saveSubstackIntro = useCallback(
    (intro: string) => {
      const transform = (fm: string) => writeSubstackIntro(fm, intro);
      if (rewriteSourceFrontmatter(transform) === null) {
        commitFrontmatter(transform(docRef.current.frontmatter));
      }
    },
    [rewriteSourceFrontmatter, commitFrontmatter]
  );

  const conflictNotice = conflict ? (
    <div
      role={conflict.unresolved ? "status" : undefined}
      className={`mb-3 flex flex-wrap items-center gap-2 rounded border px-3 py-2 text-xs ${
        conflict.badge === "Conflict"
          ? "border-amber-500/50 bg-amber-500/10"
          : "border-border bg-panel/70"
      }`}
      title={`${documentName ?? "Document"} · ${formatConflictTimestamp(
        conflict.createdAt
      )}`}
    >
      <strong>
        {conflict.badge === "Conflict" ? "Conflict copy" : "Local copy"}
      </strong>
      <span className="text-muted">
        {formatConflictTimestamp(conflict.createdAt)}
      </span>
      {conflict.resolvable && onReviewConflict && (
        <button
          type="button"
          className="ml-auto rounded border border-border bg-background px-2 py-0.5 font-medium hover:border-accent hover:text-accent"
          onClick={onReviewConflict}
        >
          Review
        </button>
      )}
    </div>
  ) : null;

  const titleField = (
    <>
      {conflictNotice}
      <EssayTitleBlock
        title={essayTitle}
        subtitle={subtitle}
        frontmatter={frontmatter}
        onTitleCommit={setEssayTitle}
        onSubtitleCommit={commitSubtitle}
        onFrontmatterChange={commitFrontmatter}
        onFocusBody={() => {
          const editor = editorRef.current;
          if (!editor) return;
          editor.commands.focus(bodyStartPos(editor.state.doc) ?? "start");
        }}
        titleDisabled={!canRenameDocument && Boolean(nodeId) && !previewMode}
      />
    </>
  );

  /** Load fresh markdown into editor state (fast-forward / restore). */
  const applyOpenedMarkdown = useCallback(
    (markdown: string, version: number) => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (syncTimer.current) {
        clearTimeout(syncTimer.current);
        syncTimer.current = null;
      }
      pendingLocalRef.current = null;
      syncUnloadGuard();
      lastPersistedRef.current = markdown;
      baseVersionRef.current = version;
      const unpacked = unpackDocument(markdown, documentNameRef.current);
      setDoc({
        frontmatter: unpacked.frontmatter,
        subtitle: unpacked.subtitle,
        author: unpacked.author,
        publication: unpacked.publication,
        body: unpacked.body,
      });
      setBaseVersion(version);
      if (isMarkdownCanonical(modeRef.current)) {
        setSourceText(
          packDocument(
            unpacked.frontmatter,
            unpacked.subtitle,
            unpacked.author,
            unpacked.publication,
            unpacked.body
          )
        );
      }
    },
    [setBaseVersion, syncUnloadGuard]
  );

  // After a conflict resolution, clear stale debounces and reload the
  // canonical remote once per conflict copy (not on every later status emit).
  const handledConflictRef = useRef<string | null>(null);
  useEffect(() => {
    handledConflictRef.current = null;
  }, [nodeId]);
  useEffect(() => {
    if (!persistEnabled || !nodeId) return;
    return subscribeSyncStatus((status) => {
      if (!status.conflictCopyId || !status.message) return;
      if (handledConflictRef.current === status.conflictCopyId) return;
      handledConflictRef.current = status.conflictCopyId;
      void openDocument(nodeId).then((opened) => {
        if (nodeIdRef.current !== nodeId) return;
        applyOpenedMarkdown(opened.markdown, opened.baseVersion);
      });
    });
  }, [persistEnabled, nodeId, applyOpenedMarkdown]);

  // The engine settled a stale draft against a newer cloud version without a
  // conflict copy. Load the result, carrying over typing that hadn't reached
  // IndexedDB yet (it was made on top of the replaced draft).
  useEffect(() => {
    if (!persistEnabled || !nodeId) return;
    return subscribeRemoteUpdate((event) => {
      if (event.nodeId !== nodeId || nodeIdRef.current !== nodeId) return;
      flushMarkdownRef.current?.();
      const pending = pendingLocalRef.current;
      if (!pending || pending.markdown === event.draftMarkdown) {
        applyOpenedMarkdown(event.markdown, event.version);
        return;
      }
      const rebased = rebaseDraft(
        event.draftMarkdown,
        pending.markdown,
        event.markdown
      );
      applyOpenedMarkdown(rebased, event.version);
      if (rebased === event.markdown) return;
      void writeLocalDraft({ nodeId, markdown: rebased })
        .then(() => syncDocument(nodeId))
        .catch(() => {
          // Draft is back in pendingLocalRef; the next flush retries.
        });
    });
  }, [persistEnabled, nodeId, applyOpenedMarkdown, writeLocalDraft]);

  // A sibling tab may resolve the same shared IndexedDB draft first. Reload
  // when our pending text is already preserved; keep genuinely different
  // typing dirty so it receives its own conflict review.
  useEffect(() => {
    if (!persistEnabled || !nodeId) return;
    return subscribeCrossTabConflict((event) => {
      if (event.originId !== nodeId || nodeIdRef.current !== nodeId) return;
      const pending = pendingLocalRef.current;
      if (
        pending &&
        normalize(pending.markdown) !== normalize(event.localMarkdown)
      ) {
        void commitPendingLocal()
          .then(() => syncDocument(nodeId))
          .catch(() => {});
        return;
      }
      applyOpenedMarkdown(event.remoteMarkdown, event.remoteVersion);
    });
  }, [
    persistEnabled,
    nodeId,
    applyOpenedMarkdown,
    commitPendingLocal,
  ]);

  // On tab wake: if this doc is clean locally but remote advanced (edited on
  // another device while the tab slept), silently fast-forward the editor
  // instead of waiting for the next keystroke to manufacture a conflict copy.
  useEffect(() => {
    if (!persistEnabled || !nodeId) return;
    const docId = nodeId;
    let timer: number | null = null;
    // Each check downloads the whole essay, so a plain window focus (the tab
    // never left the screen) checks at most every 30s.
    let wasHidden = false;
    let lastCheckAt = Date.now();

    function scheduleFastForward() {
      if (document.visibilityState !== "visible") {
        wasHidden = true;
        return;
      }
      if (!wasHidden && Date.now() - lastCheckAt < 30_000) return;
      wasHidden = false;
      lastCheckAt = Date.now();
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        // Never clobber typing that is still debouncing toward IndexedDB —
        // including keystrokes still inside the editor's serialize debounce.
        flushMarkdownRef.current?.();
        if (pendingLocalRef.current || saveTimer.current) return;
        void fastForwardDocument(docId).then((updated) => {
          if (!updated || nodeIdRef.current !== docId) return;
          flushMarkdownRef.current?.();
          if (pendingLocalRef.current || saveTimer.current) return;
          applyOpenedMarkdown(updated.markdown, updated.baseVersion);
        });
      }, 200);
    }

    document.addEventListener("visibilitychange", scheduleFastForward);
    window.addEventListener("focus", scheduleFastForward);
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", scheduleFastForward);
      window.removeEventListener("focus", scheduleFastForward);
    };
  }, [persistEnabled, nodeId, applyOpenedMarkdown]);

  /**
   * Restore an older snapshot. Outstanding edits are flushed and pushed
   * first, so the pre-restore state is itself snapshotted server-side.
   */
  const restoreRevision = useCallback(
    async (version: number) => {
      if (!persistEnabled || !nodeId) throw new Error("Not connected.");
      flushMarkdownRef.current?.();
      await commitPendingLocal();
      await syncDocument(nodeId);
      const result = await restoreDocumentRevision(nodeId, version);
      if (!result.ok) {
        throw new RestoreMessage(
          result.reason === "quota"
            ? "Restore blocked: storage is full. Free up space, then try again."
            : result.reason === "revision_not_found"
              ? "That version is no longer in the history."
              : result.reason === "conflict"
                ? "The essay changed on another device while restoring. Reopen version history and try again."
                : `Couldn't restore version ${version} (${result.reason}). Your current essay wasn't changed.`
        );
      }
      const opened = await openDocument(nodeId);
      if (nodeIdRef.current !== nodeId) return;
      applyOpenedMarkdown(opened.markdown, opened.baseVersion);
      onRequestTreeRefresh?.();
    },
    [
      persistEnabled,
      nodeId,
      commitPendingLocal,
      applyOpenedMarkdown,
      onRequestTreeRefresh,
    ]
  );

  // Flush on blur / hide / offline reconnect.
  useEffect(() => {
    if (!persistEnabled || !nodeId) return;

    function flush() {
      // Serialize any keystrokes still in the editor's emit debounce, then
      // commit the pending local draft before pushing the queue. Ordering
      // matters: on pagehide the IDB write is what actually protects data.
      flushMarkdownRef.current?.();
      void commitPendingLocal()
        .then(() => flushSyncQueue())
        .then((attempted) => {
          // The 60s tick and every window blur land here; only refetch the
          // tree when something was actually pushed.
          if (attempted > 0) onRequestTreeRefresh?.();
        })
        .catch(() => {
          // Draft stays pending; the status badge shows the local-save error.
        });
    }

    function onVisibility() {
      if (document.visibilityState === "hidden") flush();
    }

    window.addEventListener("blur", flush);
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", flush);
    document.addEventListener("visibilitychange", onVisibility);
    const interval = window.setInterval(flush, 60_000);

    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(interval);
    };
  }, [persistEnabled, nodeId, onRequestTreeRefresh, commitPendingLocal]);

  function collapseRailsForMarkdown() {
    if (railsSnapshot) return;
    setRailsSnapshot({
      outlineOpen,
      sidenotes: prefs.sidenotes,
    });
    setOutlineOpen(false);
    if (prefs.sidenotes) updatePrefs({ sidenotes: false });
  }

  function restoreRailsFromMarkdown() {
    if (!railsSnapshot) return;
    setOutlineOpen(railsSnapshot.outlineOpen);
    updatePrefs({ sidenotes: railsSnapshot.sidenotes });
    setRailsSnapshot(null);
  }

  /** Flush WYSIWYG → packed markdown buffer (shared by split / source). */
  function flushEditorIntoSourceBuffer() {
    flushMarkdownRef.current?.();
    const editor = editorRef.current;
    const nextBody = editor ? serializeBody(editor.getJSON()) : body;
    const packed = packDocument(
      frontmatter,
      subtitle,
      author,
      publication,
      nextBody
    );
    if (nextBody !== body) {
      setDoc((current) => ({
        frontmatter: current.frontmatter,
        subtitle: current.subtitle,
        author: current.author,
        publication: current.publication,
        body: nextBody,
      }));
    }
    setSourceText(packed);
    return packed;
  }

  function toSplit() {
    if (mode === "wysiwyg") flushEditorIntoSourceBuffer();
    collapseRailsForMarkdown();
    setLossyDiffOpen(false);
    setMode("split");
  }

  function toSource() {
    if (mode === "wysiwyg") flushEditorIntoSourceBuffer();
    collapseRailsForMarkdown();
    setLossyDiffOpen(false);
    setMode("source");
  }

  /** Apply markdown buffer into WYSIWYG — no blocking lossy gate. */
  function toWysiwyg() {
    setLossyDiffOpen(false);
    const unpacked = unpackDocument(sourceText, documentName);
    setDoc({
      frontmatter: unpacked.frontmatter,
      subtitle: unpacked.subtitle,
      author: unpacked.author,
      publication: unpacked.publication,
      body: unpacked.body,
    });
    restoreRailsFromMarkdown();
    setMode("wysiwyg");
    persistMarkdown(
      packDocument(
        unpacked.frontmatter,
        unpacked.subtitle,
        unpacked.author,
        unpacked.publication,
        unpacked.body
      )
    );
  }

  // Markdown-only view's banner. Split view runs its own (debounced) check,
  // so don't re-parse the whole essay here on every split keystroke.
  const sourceLossy = useMemo(
    () => mode === "source" && isLossy(sourceText),
    [mode, sourceText]
  );
  const lossyDiffLines = useMemo(
    () =>
      sourceLossy && lossyDiffOpen
        ? compactDiff(
            unifiedLineDiff(sourceText, previewRoundTrip(sourceText)),
            2
          )
        : [],
    [sourceLossy, lossyDiffOpen, sourceText]
  );

  function currentMarkdown(): string {
    flushMarkdownRef.current?.();
    const editor = editorRef.current;
    const nextBody = editor ? serializeBody(editor.getJSON()) : body;
    return isMarkdownCanonical(mode)
      ? sourceText
      : packDocument(frontmatter, subtitle, author, publication, nextBody);
  }

  /**
   * The essay as it leaves BlogIDE (copy, export, preview): site-relative
   * links and images point at the writer's main site, when one is set.
   */
  function outboundMarkdown(): string {
    return absolutizeSiteRelativeMarkdown(currentMarkdown(), essaySiteUrl);
  }

  async function exportMarkdownFile() {
    downloadMarkdown(
      outboundMarkdown(),
      documentName ?? `${essayTitle}.md`
    );
    showSuccessToast("Downloaded markdown.", undefined, "export-file");
  }

  async function copyForExport() {
    try {
      await copyMarkdownToClipboard(outboundMarkdown());
      showCopiedToast("Copied markdown.");
    } catch {
      showErrorToast(
        "Could not write to the clipboard. Try downloading .md instead.",
        "Could not copy.",
        "copy-export"
      );
    }
  }

  async function copyForRichText() {
    try {
      const editor = editorRef.current;
      const { html, plain } =
        editor && !isMarkdownCanonical(mode)
          ? richTextFromEditor(editor)
          : richTextFromMarkdown(outboundMarkdown());
      await copyDocumentForPaste({
        html: absolutizeSiteRelativeHtml(html, essaySiteUrl),
        plain,
      });
      showCopiedToast("Copied rich text.");
    } catch {
      showErrorToast(
        "Could not write to the clipboard. Try Copy → Markdown or Export → HTML.",
        "Could not copy.",
        "copy-export"
      );
    }
  }

  async function copyForPublish(target: PublishCopyTarget) {
    const markdown = outboundMarkdown();
    const { html, plain } = htmlForPublishTarget(markdown, target);
    try {
      await copyDocumentForPaste({ html, plain });
      showCopiedToast(
        target === "html"
          ? "Copied HTML."
          : target === "markers"
            ? "Copied bracketed numbers [1]."
            : "Copied superscript numbers."
      );
    } catch {
      showErrorToast(
        "Could not write to the clipboard. Try downloading .md or HTML instead.",
        "Could not copy.",
        "copy-export"
      );
    }
  }

  async function exportHtmlFile() {
    downloadHtmlDocument(
      buildPublicationDocument(outboundMarkdown(), {
        fetchBible: prefs.fetchBibleEnabled,
      }),
      documentName ?? `${essayTitle}.html`
    );
    showSuccessToast("Downloaded HTML.", undefined, "export-file");
  }

  function exportPdfPrint() {
    try {
      openPublicationPrintTab(outboundMarkdown(), {
        fetchBible: prefs.fetchBibleEnabled,
      });
    } catch (err) {
      showErrorToast(
        err,
        "Could not open the print preview. Allow pop-ups, then try again.",
        "export-file"
      );
    }
  }

  async function exportPdfPandoc() {
    if (inVault) {
      showErrorToast(VAULT_SERVER_FEATURE_REASON, undefined, "export-file");
      return;
    }
    try {
      await exportMarkdownAsPdf(outboundMarkdown(), essayTitle);
      showSuccessToast("Downloaded PDF.", undefined, "export-file");
    } catch (error) {
      showErrorToast(error, "Could not convert this essay to PDF.", "export-file");
    }
  }

  async function exportDocx() {
    if (inVault) {
      showErrorToast(VAULT_SERVER_FEATURE_REASON, undefined, "export-file");
      return;
    }
    try {
      await exportMarkdownAsDocx(outboundMarkdown(), essayTitle);
      showSuccessToast("Downloaded Word file.", undefined, "export-file");
    } catch (error) {
      showErrorToast(error, "Could not convert this essay to Word.", "export-file");
    }
  }

  async function pushCurrentToGithub() {
    if (onPushToGithub) {
      onPushToGithub();
      return;
    }
    if (!nodeId) return;
    flushMarkdownRef.current?.();
    await commitPendingLocal();
    try {
      const results = await pushWorkspaceToGithubWithStatus({
        scope: { nodeId },
      });
      showGithubPushToast(results);
    } catch (error) {
      showErrorToast(error, "Could not push to GitHub.", "github-push");
    }
  }

  function openCleanup(tab: CopyeditTab = "check") {
    setCleanupEditor(mode === "wysiwyg" ? editorRef.current : null);
    setCleanupTab(tab);
    setCleanupOpen(true);
  }

  function openEssaySettings(tab: EssayTab = "general") {
    setEssaySettingsTab(tab);
    setEssaySettingsOpen(true);
  }

  function viewRawMarkdown() {
    // Full-pane source only when the Editor setting allows it (and on narrow
    // viewports). Otherwise always open split.
    if (prefs.allowMarkdownOnly && preferMarkdownOnlyPane()) toSource();
    else toSplit();
  }

  const showMarkdownOnly = prefs.allowMarkdownOnly;

  const overflowItems: OverflowItem[] = [
    // View
    ...(mode === "wysiwyg"
      ? [
          {
            id: "mode-raw",
            label: "View raw markdown",
            onSelect: () => viewRawMarkdown(),
          },
          ...(showMarkdownOnly && !preferMarkdownOnlyPane()
            ? [
                {
                  id: "mode-md-only",
                  label: "Markdown only",
                  onSelect: () => toSource(),
                },
              ]
            : []),
        ]
      : [
          {
            id: "mode-rich",
            label: "Rich text editor",
            onSelect: () => toWysiwyg(),
          },
        ]),
    ...(mode === "split" && showMarkdownOnly
      ? [
          {
            id: "mode-md-only",
            label: "Markdown only",
            onSelect: () => toSource(),
          },
        ]
      : []),
    ...(mode === "source"
      ? [
          {
            id: "mode-split",
            label: "Split view",
            onSelect: () => toSplit(),
          },
        ]
      : []),
    {
      id: "preview",
      label: "Preview in new tab",
      onSelect: () => {
        try {
          openPublicationPreviewTab(outboundMarkdown(), {
            fetchBible: prefs.fetchBibleEnabled,
          });
        } catch (err) {
          showErrorToast(err, "Could not open the preview tab.", "preview-tab");
        }
      },
    },
    ...(prefs.fetchBibleEnabled
      ? [
          {
            id: "open-bible",
            label: "Open Bible",
            onSelect: () => openBiblePin(),
          },
        ]
      : []),
    { kind: "separator", id: "sep-export" },
    {
      kind: "submenu",
      id: "copy",
      label: "Copy",
      items: [
        {
          id: "copy-rich",
          label: "Rich text",
          onSelect: () => {
            void copyForRichText();
          },
        },
        {
          id: "copy-md",
          label: "Markdown",
          onSelect: () => {
            void copyForExport();
          },
        },
        {
          id: "copy-html",
          label: "HTML",
          onSelect: () => {
            void copyForPublish("html");
          },
        },
      ],
    },
    {
      id: "prepare-publish",
      label: "Prepare publish",
      onSelect: () => {
        setPublishSnapshot(currentMarkdown());
        setPublishOpen(true);
      },
    },
    {
      kind: "submenu",
      id: "export",
      label: "Export",
      items: [
        {
          id: "export-md",
          label: "Markdown",
          onSelect: () => {
            void exportMarkdownFile();
          },
        },
        {
          id: "export-html",
          label: "HTML",
          onSelect: () => {
            exportHtmlFile();
          },
        },
        {
          id: "export-pdf-print",
          label: "PDF (print)",
          onSelect: () => {
            exportPdfPrint();
          },
        },
        {
          id: "export-docx",
          label: "Word (.docx)",
          disabled: inVault,
          onSelect: () => {
            void exportDocx();
          },
        },
        {
          id: "export-pdf-pandoc",
          label: "PDF (Pandoc)",
          disabled: inVault,
          onSelect: () => {
            void exportPdfPandoc();
          },
        },
      ],
    },
    ...(persistEnabled && nodeId
      ? [
          {
            kind: "submenu" as const,
            id: "github",
            label: "GitHub",
            items: githubActionMenuItems({
              mapped: githubMapped,
              includePull: Boolean(onPullFromGithub),
              includePush: true,
              includeDiff: Boolean(onDiffWithGithub),
            }).map((item) => ({
              id: item.id,
              label: item.label,
              disabled: item.disabled,
              onSelect: () => {
                if (item.id === "map-github") openEssaySettings("github");
                else if (item.id === "pull-github") onPullFromGithub?.();
                else if (item.id === "diff-github") onDiffWithGithub?.();
                else void pushCurrentToGithub();
              },
            })),
          },
        ]
      : []),
    { kind: "separator", id: "sep-settings" },
    ...(persistEnabled && nodeId
      ? [
          {
            id: "history",
            label: "Version history",
            onSelect: () => setHistoryOpen(true),
          },
        ]
      : []),
    ...(persistEnabled && nodeId && !inVault
      ? [
          {
            id: "share",
            label: "Share…",
            onSelect: () => openEssaySettings("sharing"),
          },
        ]
      : []),
    {
      id: "essay-settings",
      label: "Essay settings",
      onSelect: () => openEssaySettings("general"),
    },
  ];

  function toggleMarkdownView() {
    if (isMarkdownCanonical(mode)) toWysiwyg();
    else viewRawMarkdown();
  }

  const toggleMarkdownViewRef = useRef(toggleMarkdownView);
  useEffect(() => {
    toggleMarkdownViewRef.current = toggleMarkdownView;
  });

  // Ctrl/Cmd+\ toggles raw markdown (split) ↔ rich text from any mode.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key !== "\\" && event.code !== "Backslash") return;
      event.preventDefault();
      toggleMarkdownViewRef.current();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const toolbarActions = (
    <>
      {conflict &&
        (conflict.resolvable && onReviewConflict ? (
          <button
            type="button"
            onClick={onReviewConflict}
            className="blogide-chrome-btn border-amber-500/50 text-amber-700 dark:text-amber-300"
            title="Compare the cloud and local conflict versions"
          >
            Review conflict
          </button>
        ) : (
          <span
            className="rounded border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300"
            title={`${documentName ?? "Document"} · ${formatConflictTimestamp(
              conflict.createdAt
            )}`}
          >
            {conflict.badge === "Conflict" ? "Conflict copy" : "Local copy"}
          </span>
        ))}
      {isMarkdownCanonical(mode) && (
        <button
          type="button"
          onClick={() => toWysiwyg()}
          className="blogide-chrome-btn"
          title="Return to rich text editor (Ctrl+\\)"
        >
          Rich text
        </button>
      )}
      {nodeId && !previewMode && (
        <button
          type="button"
          onClick={() => {
            flushMarkdownRef.current?.();
            openPopOut(nodeId, essayTitle);
          }}
          className="blogide-chrome-btn"
          title="Pop out this essay in a floating window"
        >
          Pop out
        </button>
      )}
      {!previewMode && (
        <GitHubBehindBadge
          nodeId={nodeId}
          status={githubStatus}
          epoch={githubSettingsEpoch}
          getMarkdown={getMarkdownForAi}
          onPull={onPullFromGithub}
        />
      )}
      <CommentsToolbarButton nodeId={commentNodeId} />
      <EditorOverflowMenu
        items={overflowItems}
        trigger={<KebabIcon />}
      />
    </>
  );

  if (loading) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center px-6 text-center text-sm text-muted"
        role="status"
        aria-live="polite"
      >
        <p>{openingSlow ? "Still opening…" : "Opening document…"}</p>
        {openingSlow ? (
          <p className="mt-2 max-w-sm text-xs">
            If the cloud does not respond, BlogIDE will use the copy on this
            device.
          </p>
        ) : null}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-red-600 dark:text-red-400">
        {loadError}
      </div>
    );
  }

  if (!nodeId && !previewMode && isSupabaseConfigured()) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        Select a document from the Files panel.
      </div>
    );
  }

  const markdownChrome = (
    <>
      <EssaySettingsPanel
        open={essaySettingsOpen}
        onClose={() => setEssaySettingsOpen(false)}
        title={essayTitle}
        onTitleChange={setEssayTitle}
        documentLanguages={documentLanguages}
        onDocumentLanguagesChange={setDocumentLanguages}
        spellcheckOverride={spellcheckOverride}
        onSpellcheckOverrideChange={setSpellcheckOverride}
        canEditTitle={canRenameDocument}
        initialTab={essaySettingsTab}
        nodeId={persistEnabled ? nodeId : null}
        documentName={documentName}
        previewMode={previewMode}
        githubStatus={githubStatus}
        githubSettingsEpoch={githubSettingsEpoch}
        onGithubSettingsChanged={onGithubSettingsChanged}
        inVault={inVault}
        onOpenHistory={
          persistEnabled && nodeId ? () => setHistoryOpen(true) : undefined
        }
      />
      <VersionHistoryPanel
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        nodeId={nodeId}
        onRestore={restoreRevision}
        getCurrentMarkdown={currentMarkdown}
      />
      <CopyeditDialog
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        editor={cleanupEditor}
        initialTab={cleanupTab}
        getMarkdown={currentMarkdown}
        applyMarkdown={applyMarkdown}
        onFixFootnotes={() => void convertFootnoteLinks()}
        onAiCleanup={inVault ? undefined : () => void runAiImportCleanup()}
        allowAi={!inVault}
      />
      <PublishDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        getMarkdown={currentMarkdown}
        snapshot={publishSnapshot}
        siteUrl={essaySiteUrl}
        title={essayTitle}
        subtitle={subtitle}
        allowServerChecks={!inVault}
        onSubstackIntroChange={saveSubstackIntro}
      />
    </>
  );

  if (mode === "split") {
    return (
      <>
        <MarkdownSplitView
          sourceText={sourceText}
          onSourceChange={(next) => {
            setSourceText(next);
            persistMarkdown(next);
          }}
          sourceTextareaRef={sourceTextareaRef}
          toolbarExtra={toolbarActions}
          shellDock={shellDock}
          spellcheckEnabled={false}
          spellcheckLang={spellcheckLang}
          documentName={documentName}
        />
        {markdownChrome}
      </>
    );
  }

  if (mode === "source") {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1.5">
          <span className="text-xs font-mono uppercase tracking-wider text-muted">
            Markdown source
          </span>
          <span className="flex items-center gap-1">{toolbarActions}</span>
        </div>

        {sourceLossy && (
          <div
            role="status"
            className="border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm"
          >
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Rich text will show a normalized form of this markdown.
              </span>
              <button
                type="button"
                onClick={() => setLossyDiffOpen((open) => !open)}
                className="rounded border border-border px-2.5 py-1 text-xs hover:bg-panel ml-auto"
              >
                {lossyDiffOpen ? "Hide normalization" : "Show normalization"}
              </button>
            </div>
            {lossyDiffOpen && (
              <div className="mt-2">
                {lossyDiffLines.length === 0 ? (
                  <p className="text-xs text-muted">
                    No line-level changes detected.
                  </p>
                ) : (
                  <DiffViewer title="Rich-text normalization">
                    <LineDiffRows lines={lossyDiffLines} />
                  </DiffViewer>
                )}
              </div>
            )}
          </div>
        )}

        <textarea
          ref={sourceTextareaRef}
          value={sourceText}
          onChange={(e) => {
            setSourceText(e.target.value);
            persistMarkdown(e.target.value);
          }}
          spellCheck={false}
          lang={spellcheckLang}
          aria-label="Markdown source"
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-4 font-mono text-base md:px-6 md:py-6 md:text-sm leading-relaxed outline-none"
        />
        {shellDock}
        {markdownChrome}
      </div>
    );
  }

  return (
    <>
      <DocumentEditor
        key={`${nodeId ?? "preview"}-${prefs.markdownTypingShortcuts}-${prefs.typography}`}
        markdown={body}
        onChange={(md) => {
          const current = docRef.current;
          // Persist synchronously (not inside the setDoc updater): the
          // pagehide flush relies on this running before the tab dies.
          persistMarkdownRef.current(
            packDocument(
              current.frontmatter,
              current.subtitle,
              current.author,
              current.publication,
              md
            )
          );
          setDoc((prev) => ({
            frontmatter: prev.frontmatter,
            subtitle: prev.subtitle,
            author: prev.author,
            publication: prev.publication,
            body: md,
          }));
        }}
        onDeletedFootnotesChange={onDeletedFootnotesChange}
        editorRef={editorRef}
        flushMarkdownRef={flushMarkdownRef}
        titleSlot={titleField}
        shellDock={shellDock}
        spellcheckEnabled={spellcheckEnabled}
        spellcheckLanguages={spellcheckLanguages}
        toolbarExtra={toolbarActions}
        cleanupOpen={cleanupOpen}
        onOpenCleanup={() => openCleanup("check")}
        outlineOpen={outlineOpen}
        onOutlineOpenChange={setOutlineOpen}
        inVault={inVault}
        commentNodeId={commentNodeId}
      />
      <EssaySettingsPanel
        open={essaySettingsOpen}
        onClose={() => setEssaySettingsOpen(false)}
        title={essayTitle}
        onTitleChange={setEssayTitle}
        documentLanguages={documentLanguages}
        onDocumentLanguagesChange={setDocumentLanguages}
        spellcheckOverride={spellcheckOverride}
        onSpellcheckOverrideChange={setSpellcheckOverride}
        canEditTitle={canRenameDocument}
        initialTab={essaySettingsTab}
        nodeId={persistEnabled ? nodeId : null}
        documentName={documentName}
        previewMode={previewMode}
        githubStatus={githubStatus}
        githubSettingsEpoch={githubSettingsEpoch}
        onGithubSettingsChanged={onGithubSettingsChanged}
        inVault={inVault}
        onOpenHistory={
          persistEnabled && nodeId ? () => setHistoryOpen(true) : undefined
        }
      />
      <VersionHistoryPanel
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        nodeId={nodeId}
        onRestore={restoreRevision}
        getCurrentMarkdown={currentMarkdown}
      />
      <CopyeditDialog
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        editor={cleanupEditor}
        initialTab={cleanupTab}
        getMarkdown={currentMarkdown}
        applyMarkdown={applyMarkdown}
        onFixFootnotes={() => void convertFootnoteLinks()}
        onAiCleanup={inVault ? undefined : () => void runAiImportCleanup()}
        allowAi={!inVault}
      />
      <PublishDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        getMarkdown={currentMarkdown}
        snapshot={publishSnapshot}
        siteUrl={essaySiteUrl}
        title={essayTitle}
        subtitle={subtitle}
        allowServerChecks={!inVault}
        onSubstackIntroChange={saveSubstackIntro}
      />
    </>
  );
}
