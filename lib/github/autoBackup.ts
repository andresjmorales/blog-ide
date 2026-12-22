/**
 * Automatic GitHub backup, for people who turn it on. The token lives in
 * this browser, so the backup runs here, while BlogIDE is open.
 *
 * Nobody is watching it, so it is stricter than Push: anything Push would
 * ask about is skipped and reported instead. It never overwrites commits
 * BlogIDE hasn't pulled, and never guesses about moved files.
 */
import { fetchGithubTreeIndex, githubErrorCopy, invalidateGithubTreeCache } from "@/lib/github/client";
import { prepareGithubPush, pushGithubPlan } from "@/lib/github/push";
import { githubRemoteAhead } from "@/lib/github/remoteAhead";
import { assertSafeGithubPushFiles, inspectPushFiles } from "@/lib/github/status";
import type { GithubFile } from "@/lib/github/types";

const STORAGE_KEY = "blogide.github.autoBackup.v1";
const LOCK = "blogide-github-backup";

/** Wait for a pause in writing, so one sitting isn't twenty commits. */
export const QUIET_MS = 3 * 60_000;
/** ...but back up a long sitting along the way. */
export const LONGEST_WAIT_MS = 30 * 60_000;
export const SHORTEST_GAP_MS = 10 * 60_000;

/** `changed`: GitHub has unpulled commits. `moved`: same name, other path. `blocked`: a folder is in the way. */
export type SkipReason = "changed" | "moved" | "blocked";
export type SkippedEssay = { nodeId: string; path: string; repo: string; reason: SkipReason };

export type AutoBackupState = {
  enabled: boolean;
  /** Last attempt, whether or not it worked (ms). */
  triedAt: number;
  /** Last attempt that finished (ms); 0 before the first. */
  finishedAt: number;
  error: string | null;
  skipped: SkippedEssay[];
};

const OFF: AutoBackupState = {
  enabled: false,
  triedAt: 0,
  finishedAt: 0,
  error: null,
  skipped: [],
};

let cachedRaw: string | null = null;
let cachedState = OFF;
const listeners = new Set<() => void>();

export function getAutoBackup(): AutoBackupState {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return OFF;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      cachedState = raw ? { ...OFF, ...(JSON.parse(raw) as Partial<AutoBackupState>) } : OFF;
    } catch {
      cachedState = OFF;
    }
  }
  return cachedState;
}

export const getServerAutoBackup = () => OFF;

function save(patch: Partial<AutoBackupState>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...getAutoBackup(), ...patch }));
  } catch {
    // Storage blocked: the switch simply stays off.
  }
  for (const listener of listeners) listener();
}

export function subscribeAutoBackup(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function setAutoBackupEnabled(enabled: boolean): void {
  save(enabled ? { ...OFF, enabled } : { enabled, error: null, skipped: [] });
}

/** Is a backup due? `savedAt` is the last cloud save not backed up yet. */
export function backupDue(input: {
  now: number;
  savedAt: number | null;
  /** When the oldest save since the last backup happened. */
  waitingSince: number | null;
  triedAt: number;
}): boolean {
  const { now, savedAt, waitingSince, triedAt } = input;
  if (savedAt == null || now - triedAt < SHORTEST_GAP_MS) return false;
  return now - savedAt >= QUIET_MS || now - (waitingSince ?? savedAt) >= LONGEST_WAIT_MS;
}

/** What a backup may write without asking, and what it must leave alone. */
async function sortFiles(
  plan: { repo: string; branch: string; files: GithubFile[] },
  token: string
): Promise<{ files: GithubFile[]; expected: Map<string, string | undefined>; skipped: SkippedEssay[] }> {
  invalidateGithubTreeCache(plan.repo, plan.branch);
  const index = await fetchGithubTreeIndex({ token, repo: plan.repo, branch: plan.branch });
  if (index.truncated) {
    throw new Error(`${plan.repo} is too large to check for changes. Use Push instead.`);
  }
  const moved = new Set(
    inspectPushFiles(plan.files, plan.repo, plan.branch, index).map((issue) => issue.plannedPath)
  );
  const files: GithubFile[] = [];
  const expected = new Map<string, string | undefined>();
  const skipped: SkippedEssay[] = [];
  for (const file of plan.files) {
    if (!file.nodeId) continue;
    const path = file.path.replace(/^\/+/, "");
    const skip = (reason: SkipReason) =>
      skipped.push({ nodeId: file.nodeId!, path, repo: plan.repo, reason });
    if (moved.has(path)) {
      skip("moved");
      continue;
    }
    try {
      assertSafeGithubPushFiles([file], index);
    } catch {
      skip("blocked");
      continue;
    }
    const remoteSha = index.blobShas?.[path];
    const ahead = await githubRemoteAhead({
      nodeId: file.nodeId,
      repo: plan.repo,
      branch: plan.branch,
      path,
      remoteSha,
      localMarkdown: file.content,
    });
    if (ahead) {
      skip("changed");
      continue;
    }
    expected.set(path, remoteSha);
    files.push(file);
  }
  return { files, expected, skipped };
}

async function backUp(): Promise<{ changed: number; skipped: SkippedEssay[] }> {
  const { token, plans } = await prepareGithubPush("workspace", { unattended: true });
  let changed = 0;
  const skipped: SkippedEssay[] = [];
  for (const plan of plans) {
    const sorted = await sortFiles(plan, token);
    skipped.push(...sorted.skipped);
    if (sorted.files.length === 0) continue;
    const result = await pushGithubPlan(
      token,
      { ...plan, files: sorted.files },
      sorted.expected
    );
    changed += result.fileCount;
  }
  return { changed, skipped };
}

export type AutoBackupOutcome =
  | { ok: true; changed: number; skipped: SkippedEssay[]; newlySkipped: boolean }
  | { ok: false; error: string; repeated: boolean };

/** Back up now. Null when another tab is already doing it. */
export async function runAutoBackup(): Promise<AutoBackupOutcome | null> {
  const run = async (): Promise<AutoBackupOutcome> => {
    const before = getAutoBackup();
    save({ triedAt: Date.now() });
    try {
      const { changed, skipped } = await backUp();
      const known = new Set(before.skipped.map((row) => `${row.nodeId}:${row.reason}`));
      save({ finishedAt: Date.now(), error: null, skipped });
      return {
        ok: true,
        changed,
        skipped,
        newlySkipped: skipped.some((row) => !known.has(`${row.nodeId}:${row.reason}`)),
      };
    } catch (err) {
      const error = githubErrorCopy(err);
      save({ error });
      return { ok: false, error, repeated: before.error === error };
    }
  };
  if (!navigator.locks) return run();
  return navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? run() : null));
}

/** Repos a backup writes to, for the person to check before turning it on. */
export async function autoBackupTargets(): Promise<{ token: string; repos: string[] }> {
  const { token, plans } = await prepareGithubPush("workspace", { unattended: true });
  return { token, repos: [...new Set(plans.map((plan) => plan.repo))] };
}

/** "3 essays skipped" in words, one line per reason. */
export function describeSkipped(skipped: SkippedEssay[]): string[] {
  const names = (reason: SkipReason) => {
    const rows = skipped.filter((row) => row.reason === reason);
    const list = rows.slice(0, 3).map((row) => row.path.split("/").pop());
    if (rows.length === 0) return null;
    return rows.length > 3 ? `${list.join(", ")} and ${rows.length - 3} more` : list.join(", ");
  };
  const lines: string[] = [];
  const changed = names("changed");
  if (changed) lines.push(`Changed on GitHub, so not overwritten: ${changed}. Pull to merge.`);
  const moved = names("moved");
  if (moved) {
    lines.push(`Not on GitHub at the mapped path, but a file with that name is elsewhere: ${moved}. Use Push to choose.`);
  }
  const blocked = names("blocked");
  if (blocked) lines.push(`A folder or file is in the way on GitHub: ${blocked}. Change the mapping.`);
  return lines;
}
