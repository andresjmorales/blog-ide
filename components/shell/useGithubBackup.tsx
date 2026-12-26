import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { useGithubAutoBackup } from "@/components/useGithubAutoBackup";
import { GitHubMapDialog } from "@/components/GitHubMapDialog";
import { useAppDialog } from "@/components/AppDialog";
import { nodesWithDisplayNames } from "@/lib/vault/names";
import { showErrorToast } from "@/lib/ui/toast";
import { listGithubMapNodes } from "@/lib/github/files";
import { invalidateGithubTreeCache } from "@/lib/github/client";
import {
  collectGithubDocumentBodies,
  GITHUB_PUSH_TOAST,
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
import { requireGithubDocumentPath } from "@/lib/github/repo";
import { remapGithubMaps, type GithubPushIssue } from "@/lib/github/status";
import { loadGithubSettings, saveGithubSettings } from "@/lib/github/settings";
import { loadGithubToken } from "@/lib/github/token";
import type { GithubMapStatus, GithubSyncMap } from "@/lib/github/types";
import { GitHubPullDialog, type GithubPullApply } from "@/components/GitHubPullDialog";
import { gitBlobSha } from "@/lib/github/blobSha";
import { recordGithubSyncBases } from "@/lib/github/syncBase";
import { GitHubDiffDialog } from "@/components/GitHubDiffDialog";
import {
  GitHubPushWarningDialog,
  type GithubPushRemap,
} from "@/components/GitHubPushWarningDialog";
import type { WorkspaceNode } from "@/lib/workspace/types";

/** The shell state GitHub backup works on. Refs are read when an action runs. */
type Input = {
  previewMode: boolean;
  nodes: WorkspaceNode[];
  nodesRef: RefObject<WorkspaceNode[]>;
  vaultNames: Map<string, string>;
  activeNodeId: string | null;
  flushDocumentRef: RefObject<() => Promise<void>>;
  applyMarkdownRef: RefObject<(markdown: string) => void>;
  /** Essay text changed under the tree's titles. */
  onPulled: () => void;
};

/**
 * GitHub backup in the workspace: mapping badges, Push, Pull, Compare and
 * their dialogs. Render `dialogs` once.
 */
export function useGithubBackup({
  previewMode,
  nodes,
  nodesRef,
  vaultNames,
  activeNodeId,
  flushDocumentRef,
  applyMarkdownRef,
  onPulled,
}: Input) {
  const dialog = useAppDialog();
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
  const githubMapNodes = useMemo(
    () => listGithubMapNodes(nodesWithDisplayNames(nodes, vaultNames)),
    [nodes, vaultNames]
  );
  const githubByNode = useMemo(() => {
    const map = new Map<string, GithubMapStatus>();
    for (const status of githubStatuses) {
      if (!status.stale) map.set(status.nodeId, status);
    }
    return map;
  }, [githubStatuses]);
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
  }, [previewMode, nodesRef]);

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
      bumpGithubEpoch();
    } catch (error) {
      showErrorToast(error, "Could not save that GitHub mapping.");
    }
  }

  async function actuallyPush(scope: "workspace" | { nodeId: string }) {
    const results = await pushWorkspaceToGithubWithStatus({ scope });
    showGithubPushToast(results);
    bumpGithubEpoch();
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
      showErrorToast(error, "Could not push to GitHub.", GITHUB_PUSH_TOAST);
    }
  }

  async function handlePushAnyway() {
    setPushBusy(true);
    try {
      setPushWarnOpen(false);
      await actuallyPush(pushScope);
    } catch (error) {
      showErrorToast(error, "Could not push to GitHub.", GITHUB_PUSH_TOAST);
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
      showErrorToast(error, "Could not push to GitHub.", GITHUB_PUSH_TOAST);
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
      bumpGithubEpoch();
      onPulled();
    } catch (error) {
      setPullError(
        error instanceof Error ? error.message : "Could not apply GitHub file."
      );
    } finally {
      setPullBusy(false);
    }
  }

  const dialogs = (
    <>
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
    </>
  );

  return {
    dialogs,
    mapNodes: githubMapNodes,
    statuses: githubStatuses,
    byNode: githubByNode,
    /** Changes when settings, maps or pushes may have changed a badge. */
    epoch: githubEpoch,
    refresh: bumpGithubEpoch,
    map: handleMapToGithub,
    push: handlePushToGithub,
    pull: handlePullFromGithub,
    compare: handleDiffWithGithub,
  };
}
