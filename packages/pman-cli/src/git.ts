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
