/**
 * Thin GitHub REST + Git Data API client. Runs in the browser with a
 * user-supplied PAT (Contents/Git scopes). CORS is supported by api.github.com.
 */

import { parseGithubRepo, type GithubRepoRef } from "@/lib/github/repo";
import type {
  GithubFile,
  GithubPushResult,
  GithubTreeIndex,
} from "@/lib/github/types";
import { gitBlobSha } from "@/lib/github/blobSha";

const API = "https://api.github.com";
const VERSION = "2022-11-28";

export class GithubApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GithubApiError";
    this.status = status;
  }
}

export function githubErrorCopy(error: unknown): string {
  if (error instanceof GithubApiError) {
    if (error.status === 401 || /bad credentials/i.test(error.message)) {
      return "GitHub rejected the token. Create a fine-grained PAT with Contents: Read and write on the target repo, and paste it under Settings.";
    }
    if (error.status === 403) {
      return "GitHub forbade that request (permissions or rate limit). Check the token scopes and try again in a few minutes.";
    }
    if (error.status === 404) {
      return "Repo not found. Check owner/repo, that the token can see it, and that the branch name is right.";
    }
    return error.message;
  }
  if (error instanceof Error) return error.message;
  // Supabase errors are plain objects: the essays couldn't be read.
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message) {
    return `Could not read your essays from the cloud (${message}).`;
  }
  return "GitHub request failed.";
}

async function githubFetch<T>(
  token: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/vnd.github+json");
  // No token: anonymous request (public repos only, lower rate limit).
  if (token) headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-GitHub-Api-Version", VERSION);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  // GitHub sends `Cache-Control: max-age=60` on reads, so the browser would
  // serve the branch as it was before a push for up to a minute (a stale
  // sha makes the Pull badge think GitHub changed). "no-cache" revalidates
  // with the ETag instead; a 304 is cheap and doesn't count against the
  // rate limit.
  const response = await fetch(`${API}${path}`, {
    cache: "no-cache",
    ...init,
    headers,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { message: text };
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "message" in body
        ? String((body as { message: string }).message)
        : `GitHub ${response.status}`;
    throw new GithubApiError(response.status, message);
  }
  return body as T;
}

export async function githubWhoAmI(
  token: string
): Promise<{ login: string }> {
  return githubFetch(token, "/user");
}

export async function githubRepoIsPrivate(
  token: string,
  repo: string
): Promise<boolean> {
  const parsed = parseGithubRepo(repo);
  if (!parsed) {
    throw new Error('Repo must look like "owner/repo".');
  }
  const info = await githubFetch<{ private?: boolean }>(
    token,
    `/repos/${parsed.owner}/${parsed.repo}`
  );
  return Boolean(info.private);
}

const TREE_TTL_MS = 20_000;
const treeCache = new Map<
  string,
  { expires: number; index: GithubTreeIndex }
>();

export function invalidateGithubTreeCache(
  repo?: string,
  branch?: string
): void {
  if (!repo) {
    treeCache.clear();
    return;
  }
  const parsed = parseGithubRepo(repo);
  const ownerRepo = parsed ? `${parsed.owner}/${parsed.repo}` : repo.trim();
  if (!branch) {
    for (const key of [...treeCache.keys()]) {
      if (key.startsWith(`${ownerRepo}#`)) treeCache.delete(key);
    }
    return;
  }
  treeCache.delete(`${ownerRepo}#${branch}`);
}

function encodeGithubContentPath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

/** Decode a GitHub Contents API payload (base64, possibly wrapped). */
export function decodeGithubFileContent(
  content: string,
  encoding?: string
): string {
  if (encoding && encoding !== "base64") return content;
  const raw = content.replace(/\s+/g, "");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8").decode(bytes);
}

type GitTreePayload = {
  sha: string;
  truncated?: boolean;
  tree?: Array<{ path?: string; type?: string; sha?: string }>;
};

export async function fetchGithubTreeIndex(input: {
  token: string;
  repo: string;
  branch: string;
}): Promise<GithubTreeIndex> {
  const parsed = parseGithubRepo(input.repo);
  if (!parsed) {
    throw new Error('Repo must look like "owner/repo".');
  }
  const branch = (input.branch || "main").trim() || "main";
  const cacheKey = `${parsed.owner}/${parsed.repo}#${branch}`;
  const cached = treeCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.index;

  const base = `/repos/${parsed.owner}/${parsed.repo}`;
  const ref = await githubFetch<GitRef>(
    input.token,
    `${base}/git/ref/heads/${encodeURIComponent(branch)}`
  );
  const commit = await githubFetch<GitCommit>(
    input.token,
    `${base}/git/commits/${ref.object.sha}`
  );
  const tree = await githubFetch<GitTreePayload>(
    input.token,
    `${base}/git/trees/${commit.tree.sha}?recursive=1`
  );
  const index: GithubTreeIndex = {
    blobs: [],
    trees: [],
    truncated: Boolean(tree.truncated),
  };
  const blobShas: Record<string, string> = {};
  for (const item of tree.tree ?? []) {
    if (!item.path) continue;
    if (item.type === "blob") {
      index.blobs.push(item.path);
      if (item.sha) blobShas[item.path] = item.sha;
    } else if (item.type === "tree") {
      index.trees.push(item.path);
    }
  }
  index.blobShas = blobShas;
  treeCache.set(cacheKey, { expires: Date.now() + TREE_TTL_MS, index });
  return index;
}

type ContentPayload = {
  type: string;
  encoding?: string;
  content?: string;
  path: string;
};

export async function fetchGithubFileContent(input: {
  token: string;
  repo: string;
  branch: string;
  path: string;
}): Promise<string | null> {
  const parsed = parseGithubRepo(input.repo);
  if (!parsed) {
    throw new Error('Repo must look like "owner/repo".');
  }
  const branch = (input.branch || "main").trim() || "main";
  const path = encodeGithubContentPath(input.path);
  if (!path) return null;
  const base = `/repos/${parsed.owner}/${parsed.repo}`;
  try {
    const data = await githubFetch<ContentPayload>(
      input.token,
      `${base}/contents/${path}?ref=${encodeURIComponent(branch)}`
    );
    if (data.type !== "file" || typeof data.content !== "string") return null;
    return decodeGithubFileContent(data.content, data.encoding);
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 404) return null;
    throw error;
  }
}

type GitRef = { object: { sha: string } };
type GitCommit = { sha: string; tree: { sha: string }; html_url?: string };
type GitBlob = { sha: string };
type GitTree = { sha: string };
type RepoInfo = { default_branch: string; html_url: string };

export async function pushFilesToGithub(input: {
  token: string;
  repo: string;
  branch: string;
  files: GithubFile[];
  /** A function receives only the files that changed (unchanged are skipped). */
  message: string | ((files: GithubFile[]) => string);
  /**
   * The version of each path the caller checked (undefined: no file). A path
   * that has changed since is left alone.
   */
  expectedShas?: Map<string, string | undefined>;
}): Promise<GithubPushResult> {
  if (input.files.length === 0) {
    throw new Error("Nothing to push.");
  }
  const parsed = parseGithubRepo(input.repo);
  if (!parsed) {
    throw new Error('Repo must look like "owner/repo".');
  }
  const branch = (input.branch || "main").trim() || "main";
  const { owner, repo } = parsed;
  const base = `/repos/${owner}/${repo}`;

  const repoInfo = await githubFetch<RepoInfo>(input.token, base);

  let parentSha: string | null = null;
  let baseTree: string | null = null;
  try {
    const ref = await githubFetch<GitRef>(
      input.token,
      `${base}/git/ref/heads/${encodeURIComponent(branch)}`
    );
    parentSha = ref.object.sha;
  } catch (error) {
    if (!(error instanceof GithubApiError) || error.status !== 404) {
      throw error;
    }
    // Branch missing: try default branch as parent, then create this branch.
    if (repoInfo.default_branch && repoInfo.default_branch !== branch) {
      try {
        const ref = await githubFetch<GitRef>(
          input.token,
          `${base}/git/ref/heads/${encodeURIComponent(repoInfo.default_branch)}`
        );
        parentSha = ref.object.sha;
      } catch {
        parentSha = null;
      }
    }
  }

  if (parentSha) {
    const commit = await githubFetch<GitCommit>(
      input.token,
      `${base}/git/commits/${parentSha}`
    );
    baseTree = commit.tree.sha;
  }

  const leftAlone: string[] = [];
  const unchangedResult = (): GithubPushResult => ({
    leftAlone,
    owner,
    repo,
    branch,
    commitSha: parentSha ?? "",
    fileCount: 0,
    unchanged: true,
    htmlUrl: `https://github.com/${owner}/${repo}/tree/${encodeURIComponent(branch)}`,
  });

  // Upload only files whose content differs from the branch tip.
  let files = input.files;
  if (baseTree) {
    const remote = await githubFetch<GitTreePayload>(
      input.token,
      `${base}/git/trees/${baseTree}?recursive=1`
    );
    if (remote.truncated && input.expectedShas) {
      throw new Error(`${owner}/${repo} is too large to check for changes.`);
    }
    if (!remote.truncated) {
      const remoteShas = new Map<string, string>();
      for (const item of remote.tree ?? []) {
        if (item.type === "blob" && item.path && item.sha) {
          remoteShas.set(item.path, item.sha);
        }
      }
      const changed: GithubFile[] = [];
      for (const file of files) {
        const path = file.path.replace(/^\/+/, "");
        if (
          input.expectedShas &&
          input.expectedShas.get(path) !== remoteShas.get(path)
        ) {
          leftAlone.push(path);
          continue;
        }
        if (remoteShas.get(path) !== (await gitBlobSha(file.content))) {
          changed.push(file);
        }
      }
      files = changed;
    }
  }
  if (parentSha && files.length === 0) return unchangedResult();

  const treeItems: Array<{
    path: string;
    mode: "100644";
    type: "blob";
    sha: string;
  }> = [];

  for (const file of files) {
    const blob = await githubFetch<GitBlob>(input.token, `${base}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({
        content: file.content,
        encoding: "utf-8",
      }),
    });
    treeItems.push({
      path: file.path.replace(/^\/+/, ""),
      mode: "100644",
      type: "blob",
      sha: blob.sha,
    });
  }

  const tree = await githubFetch<GitTree>(input.token, `${base}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      ...(baseTree ? { base_tree: baseTree } : {}),
      tree: treeItems,
    }),
  });

  // Trees are content-addressed: the same sha means nothing changed.
  if (parentSha && baseTree && tree.sha === baseTree) return unchangedResult();

  const commit = await githubFetch<GitCommit>(
    input.token,
    `${base}/git/commits`,
    {
      method: "POST",
      body: JSON.stringify({
        message:
          typeof input.message === "function"
            ? input.message(files)
            : input.message,
        tree: tree.sha,
        parents: parentSha ? [parentSha] : [],
      }),
    }
  );

  if (parentSha) {
    try {
      await githubFetch(input.token, `${base}/git/refs/heads/${encodeURIComponent(branch)}`, {
        method: "PATCH",
        body: JSON.stringify({ sha: commit.sha }),
      });
    } catch (error) {
      if (!(error instanceof GithubApiError) || error.status !== 404) {
        throw error;
      }
      await githubFetch(input.token, `${base}/git/refs`, {
        method: "POST",
        body: JSON.stringify({
          ref: `refs/heads/${branch}`,
          sha: commit.sha,
        }),
      });
    }
  } else {
    await githubFetch(input.token, `${base}/git/refs`, {
      method: "POST",
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      }),
    });
  }

  invalidateGithubTreeCache(`${owner}/${repo}`, branch);

  return {
    owner,
    repo,
    branch,
    commitSha: commit.sha,
    fileCount: files.length,
    leftAlone,
    htmlUrl:
      commit.html_url ||
      `https://github.com/${owner}/${repo}/commit/${commit.sha}`,
  };
}

export function requireRepoRef(repo: string): GithubRepoRef {
  const parsed = parseGithubRepo(repo);
  if (!parsed) {
    throw new Error('Repo must look like "owner/repo".');
  }
  return parsed;
}

export type GithubPathCommit = {
  sha: string;
  /** First line of the commit message. */
  subject: string;
  author: string;
  /** ISO committer date. */
  date: string;
  htmlUrl: string;
};

/** Newest-first commits on `branch` that touched `path`. */
export async function fetchGithubPathCommits(input: {
  token: string;
  repo: string;
  branch: string;
  path: string;
  limit?: number;
}): Promise<GithubPathCommit[]> {
  const { owner, repo } = requireRepoRef(input.repo);
  const branch = (input.branch || "main").trim() || "main";
  const params = new URLSearchParams({
    sha: branch,
    path: input.path.replace(/^\/+/, ""),
    per_page: String(input.limit ?? 10),
  });
  const rows = await githubFetch<
    Array<{
      sha: string;
      html_url?: string;
      author?: { login?: string } | null;
      commit?: {
        message?: string;
        author?: { name?: string; date?: string } | null;
        committer?: { date?: string } | null;
      };
    }>
  >(input.token, `/repos/${owner}/${repo}/commits?${params}`);
  return (rows ?? []).map((row) => ({
    sha: row.sha,
    subject: (row.commit?.message ?? "").split("\n")[0] ?? "",
    author: row.author?.login || row.commit?.author?.name || "",
    date: row.commit?.committer?.date || row.commit?.author?.date || "",
    htmlUrl:
      row.html_url || `https://github.com/${owner}/${repo}/commit/${row.sha}`,
  }));
}

/** A file at any ref (branch or commit sha) with its git blob sha. */
export async function fetchGithubFileAtRef(input: {
  token: string;
  repo: string;
  ref: string;
  path: string;
}): Promise<{ sha: string; content: string } | null> {
  const { owner, repo } = requireRepoRef(input.repo);
  const path = encodeGithubContentPath(input.path);
  if (!path) return null;
  try {
    const data = await githubFetch<ContentPayload & { sha?: string }>(
      input.token,
      `/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(input.ref)}`
    );
    if (data.type !== "file" || typeof data.content !== "string" || !data.sha) {
      return null;
    }
    return {
      sha: data.sha,
      content: decodeGithubFileContent(data.content, data.encoding),
    };
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 404) return null;
    throw error;
  }
}

/** A blob by sha (e.g. the last version BlogIDE synced), or null if gone. */
export async function fetchGithubBlob(input: {
  token: string;
  repo: string;
  sha: string;
}): Promise<string | null> {
  const { owner, repo } = requireRepoRef(input.repo);
  try {
    const data = await githubFetch<{ content?: string; encoding?: string }>(
      input.token,
      `/repos/${owner}/${repo}/git/blobs/${encodeURIComponent(input.sha)}`
    );
    if (typeof data.content !== "string") return null;
    return decodeGithubFileContent(data.content, data.encoding);
  } catch (error) {
    if (error instanceof GithubApiError && (error.status === 404 || error.status === 422)) {
      return null;
    }
    throw error;
  }
}
