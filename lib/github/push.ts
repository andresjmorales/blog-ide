import {
  beginUploadStatus,
  updateUploadStatus,
} from "@/lib/assets/uploadStatus";
import { getLocalDoc } from "@/lib/db/indexed";
import { githubErrorCopy, fetchGithubTreeIndex, githubRepoIsPrivate, pushFilesToGithub } from "@/lib/github/client";
import { buildGithubPushPlans, type GithubTarget } from "@/lib/github/files";
import {
  assertSafeGithubPushFiles,
  inspectPushFiles,
  type GithubPushIssue,
} from "@/lib/github/status";
import { githubPushCommitMessage } from "@/lib/github/commitMessage";
import { gitBlobSha } from "@/lib/github/blobSha";
import { recordGithubSyncBases } from "@/lib/github/syncBase";
import { githubRemoteAhead } from "@/lib/github/remoteAhead";
import { loadGithubSettings } from "@/lib/github/settings";
import { loadGithubToken } from "@/lib/github/token";
import { showToast } from "@/lib/ui/toast";
import type { GithubPushResult } from "@/lib/github/types";
import { decryptTreeNames, nodesWithDisplayNames } from "@/lib/vault/names";
import { getVaultNode, vaultSubtreeIds } from "@/lib/vault/membership";
import { loadGithubIncludeVault } from "@/lib/vault/prefs";
import { getVaultKeys } from "@/lib/vault/session";
import { listAllDocumentBodies, listWorkspaceNodes } from "@/lib/workspace/api";
import type { WorkspaceNode } from "@/lib/workspace/types";

export type GithubPushProgress = {
  phase: "collect" | "upload" | "done";
  message: string;
  repo?: string;
  fileCount?: number;
};

export async function collectGithubDocumentBodies(
  nodes: WorkspaceNode[]
): Promise<Map<string, string>> {
  const remote = await listAllDocumentBodies();
  const bodies = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind !== "document") continue;
    const local = await getLocalDoc(node.id);
    const markdown = local?.dirty
      ? local.markdown
      : (remote.get(node.id) ?? local?.markdown);
    if (markdown != null) bodies.set(node.id, markdown);
  }
  return bodies;
}

/**
 * `unattended` is for automatic backup: only what is saved in the cloud, and
 * a locked vault is left out instead of being an error.
 */
export async function prepareGithubPush(
  scope: "workspace" | { nodeId: string },
  options?: { unattended?: boolean }
) {
  const token = loadGithubToken();
  if (!token) {
    throw new Error(
      "Add a GitHub personal access token in Settings. It stays on this device."
    );
  }
  const [settings, nodes] = await Promise.all([
    loadGithubSettings(),
    listWorkspaceNodes(),
  ]);
  const vault = getVaultNode(nodes);
  const keys = getVaultKeys();
  const includeVault =
    loadGithubIncludeVault() && !(options?.unattended && vault && !keys);
  if (includeVault && vault && !keys) {
    throw new Error("Unlock the vault before pushing vault essays.");
  }
  const names = keys ? await decryptTreeNames(nodes, keys.dek) : new Map();
  const displayNodes = nodesWithDisplayNames(nodes, names);
  const bodies = options?.unattended
    ? await listAllDocumentBodies()
    : await collectGithubDocumentBodies(displayNodes);
  const plans = buildGithubPushPlans({
    nodes: displayNodes,
    bodies,
    defaultRepo: settings.repo,
    defaultBranch: settings.branch,
    defaultPath: settings.path,
    maps: settings.maps,
    scope,
    includeVault,
  });
  // No body means it couldn't be read, not that the essay is empty.
  for (const plan of plans) {
    plan.files = plan.files.filter((file) => !file.nodeId || bodies.has(file.nodeId));
  }
  if (includeVault && vault) {
    const vaultIds = vaultSubtreeIds(nodes, vault.id);
    const usesVault = plans.some((plan) =>
      plan.files.some((file) => Boolean(file.nodeId && vaultIds.has(file.nodeId)))
    );
    if (usesVault) {
      for (const plan of plans) {
        const isPrivate = await githubRepoIsPrivate(token, plan.repo);
        if (!isPrivate) {
          throw new Error(
            `Vault essays can only be pushed to a private repo (${plan.repo} is public).`
          );
        }
      }
    }
  }
  return { token, settings, nodes: displayNodes, plans };
}

/** Commit one repo's files and remember what GitHub now has. */
export async function pushGithubPlan(
  token: string,
  plan: GithubTarget,
  expectedShas?: Map<string, string | undefined>
): Promise<GithubPushResult> {
  const result = await pushFilesToGithub({
    token,
    repo: plan.repo,
    branch: plan.branch,
    files: plan.files,
    message: (changed) => githubPushCommitMessage(changed),
    expectedShas,
  });
  // GitHub now has exactly these bodies: the next pull's merge base.
  const synced = [];
  for (const file of plan.files) {
    const path = file.path.replace(/^\/+/, "");
    if (!file.nodeId || result.leftAlone?.includes(path)) continue;
    synced.push({
      nodeId: file.nodeId,
      repo: plan.repo,
      branch: plan.branch,
      path,
      blobSha: await gitBlobSha(file.content),
    });
  }
  recordGithubSyncBases(synced);
  return result;
}

export async function pushWorkspaceToGithub(input: {
  scope: "workspace" | { nodeId: string };
  onProgress?: (progress: GithubPushProgress) => void;
}): Promise<GithubPushResult[]> {
  input.onProgress?.({
    phase: "collect",
    message: "Collecting essays…",
  });

  const { token, plans } = await prepareGithubPush(input.scope);

  const results: GithubPushResult[] = [];
  for (const plan of plans) {
    input.onProgress?.({
      phase: "upload",
      message: `Pushing ${plan.files.length} file${
        plan.files.length === 1 ? "" : "s"
      } to ${plan.repo}…`,
      repo: plan.repo,
      fileCount: plan.files.length,
    });
    try {
      const index = await fetchGithubTreeIndex({
        token,
        repo: plan.repo,
        branch: plan.branch,
      });
      assertSafeGithubPushFiles(plan.files, index);
      results.push(await pushGithubPlan(token, plan));
    } catch (error) {
      throw new Error(githubErrorCopy(error));
    }
  }

  input.onProgress?.({
    phase: "done",
    message: githubPushSummary(results),
  });
  return results;
}

/** Toast for a finished push: success, or info when nothing changed. */
export function showGithubPushToast(
  results: GithubPushResult[],
  replaceKey = "github-push"
): void {
  const unchanged = results.every((r) => r.unchanged);
  showToast({
    tone: unchanged ? "info" : "success",
    message: githubPushSummary(results),
    replaceKey,
  });
}

/** Toast copy for a finished push; says so when nothing changed. */
export function githubPushSummary(results: GithubPushResult[]): string {
  const changed = results.filter((r) => !r.unchanged);
  if (changed.length === 0) {
    return "Nothing to push. GitHub already matches.";
  }
  const files = changed.reduce((n, r) => n + r.fileCount, 0);
  return `Pushed ${files} file${files === 1 ? "" : "s"} to GitHub.`;
}

export type GithubPushInspection = {
  issues: GithubPushIssue[];
  /** Essays where GitHub has commits BlogIDE never pulled; a push overwrites them. */
  remoteAhead: Array<{ nodeId: string; repo: string; path: string }>;
};

/** Flag mapped files that disappeared from GitHub but still exist under another name/path. */
export async function inspectGithubPush(input: {
  scope: "workspace" | { nodeId: string };
}): Promise<GithubPushInspection> {
  const { token, plans } = await prepareGithubPush(input.scope);

  const issues: GithubPushIssue[] = [];
  const remoteAhead: GithubPushInspection["remoteAhead"] = [];
  for (const plan of plans) {
    try {
      const index = await fetchGithubTreeIndex({
        token,
        repo: plan.repo,
        branch: plan.branch,
      });
      assertSafeGithubPushFiles(plan.files, index);
      issues.push(
        ...inspectPushFiles(plan.files, plan.repo, plan.branch, index)
      );
      for (const file of plan.files) {
        if (!file.nodeId) continue;
        const path = file.path.replace(/^\/+/, "");
        const ahead = await githubRemoteAhead({
          nodeId: file.nodeId,
          repo: plan.repo,
          branch: plan.branch,
          path,
          remoteSha: index.blobShas?.[path],
          localMarkdown: file.content,
        });
        if (ahead) remoteAhead.push({ nodeId: file.nodeId, repo: plan.repo, path });
      }
    } catch (error) {
      throw new Error(githubErrorCopy(error));
    }
  }
  return { issues, remoteAhead };
}

/** Push with the shared upload-status toast. */
export async function pushWorkspaceToGithubWithStatus(input: {
  scope: "workspace" | { nodeId: string };
}): Promise<GithubPushResult[]> {
  const statusId = beginUploadStatus("uploading", "Collecting essays…");
  try {
    const results = await pushWorkspaceToGithub({
      scope: input.scope,
      onProgress: (progress) => {
        updateUploadStatus(statusId, {
          phase: progress.phase === "done" ? "done" : "uploading",
          message: progress.message,
        });
      },
    });
    return results;
  } catch (error) {
    updateUploadStatus(statusId, {
      phase: "error",
      message:
        error instanceof Error ? error.message : "GitHub push failed.",
    });
    throw error;
  }
}
