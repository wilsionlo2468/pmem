import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TIMEOUT_MS = 10_000;

export interface GitInfo {
  isRepo: boolean;
  /** Remote origin URL, null when none configured. */
  url: string | null;
  /** Current branch, null when detached or unknown. */
  branch: string | null;
  /** Date (YYYY-MM-DD) of the first commit, null when no commits. */
  firstCommitDate: string | null;
  /** Suggested name: directory basename. */
  suggestedName: string;
}

async function git(dir: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["-C", dir, ...args], { timeout: TIMEOUT_MS });
    return stdout.trim();
  } catch {
    return null;
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Probe the directory with git. Never throws; missing facts are null. */
export async function inspectGit(dir: string): Promise<GitInfo> {
  const inside = await git(dir, ["rev-parse", "--is-inside-work-tree"]);
  const isRepo = inside === "true";
  if (!isRepo) {
    return { isRepo: false, url: null, branch: null, firstCommitDate: null, suggestedName: basename(dir) };
  }
  const url = await git(dir, ["remote", "get-url", "origin"]);
  const branch = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const log = await git(dir, ["log", "--reverse", "--format=%cs"]);
  const firstCommitDate = log ? (log.split(/\r?\n/).find((line) => line.length > 0) ?? null) : null;
  return { isRepo: true, url, branch: branch === "HEAD" ? null : branch, firstCommitDate, suggestedName: basename(dir) };
}

/** Fallback start date when git history is unavailable. */
export function defaultStartDate(gitInfo: GitInfo): string {
  return gitInfo.firstCommitDate ?? today();
}

export interface GitState {
  /** Changed files in the worktree (porcelain entries, untracked included). */
  dirtyFiles: number | null;
  /** Commits ahead of the upstream branch, null when no upstream. */
  ahead: number | null;
  /** Commits behind of the upstream branch, null when no upstream. */
  behind: number | null;
  /** Date (YYYY-MM-DD) of HEAD. */
  lastCommitDate: string | null;
  /** Subject of HEAD. */
  lastCommitSubject: string | null;
}

export const EMPTY_GIT_STATE: GitState = {
  dirtyFiles: null,
  ahead: null,
  behind: null,
  lastCommitDate: null,
  lastCommitSubject: null,
};

/** Stable identity of a worktree (case-folded on Windows) for dedup. */
export async function gitToplevel(dir: string): Promise<string | null> {
  const toplevel = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (toplevel === null) return null;
  const resolved = toplevel.replace(/\//g, process.platform === "win32" ? "\\" : "/");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Absolute root of the worktree containing `dir`, in git's own casing; null outside a worktree. */
export async function gitWorktreeRoot(dir: string): Promise<string | null> {
  return git(dir, ["rev-parse", "--show-toplevel"]);
}

/** Origin URL of the worktree containing `dir`; null when no origin is configured. */
export async function gitOriginUrl(dir: string): Promise<string | null> {
  return git(dir, ["remote", "get-url", "origin"]);
}

/** Live worktree state for a registered repo. Nulls mean "unknown". */
export async function inspectGitState(dir: string): Promise<GitState> {
  const status = await git(dir, ["status", "--porcelain"]);
  const dirtyFiles = status === null ? null : status.split(/\r?\n/).filter((line) => line.length > 0).length;

  const counts = await git(dir, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]);
  let ahead: number | null = null;
  let behind: number | null = null;
  if (counts !== null) {
    const parts = counts.split(/\s+/);
    if (parts.length === 2) {
      const parsedBehind = Number.parseInt(parts[0]!, 10);
      const parsedAhead = Number.parseInt(parts[1]!, 10);
      behind = Number.isNaN(parsedBehind) ? null : parsedBehind;
      ahead = Number.isNaN(parsedAhead) ? null : parsedAhead;
    }
  }

  const last = await git(dir, ["log", "-1", "--format=%cs%x1f%s"]);
  let lastCommitDate: string | null = null;
  let lastCommitSubject: string | null = null;
  if (last) {
    const separator = last.indexOf("\u001f");
    if (separator >= 0) {
      lastCommitDate = last.slice(0, separator);
      lastCommitSubject = last.slice(separator + 1);
    }
  }

  return { dirtyFiles, ahead, behind, lastCommitDate, lastCommitSubject };
}
