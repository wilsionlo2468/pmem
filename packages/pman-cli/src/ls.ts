import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { listProjects, listReposByProject, listTasksByProject, listSpecsByProject, type ProjectRow, type RepoRow } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { inspectGitState, gitToplevel } from "./git.js";
import { computeSpecStatuses } from "./specs.js";

export const OUTPUT_SCHEMA_VERSION = 1 as const;

export interface LsJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "ls";
  query?: string;
  projects: {
    name: string;
    description: string;
    startDate: string;
    status: string;
    repos: { name: string; url: string | null; branch: string | null; path: string; registeredAt: string }[];
  }[];
  summary: { projectCount: number; repoCount: number };
}

function filterForQuery(
  project: ProjectRow,
  repos: RepoRow[],
  query: string | undefined,
): { keep: boolean; repos: RepoRow[] } {
  if (query === undefined || query.length === 0) return { keep: true, repos };
  const q = query.toLowerCase();
  if (project.name.toLowerCase().includes(q)) return { keep: true, repos };
  const matched = repos.filter((repo) => repo.name.toLowerCase().includes(q));
  return matched.length > 0 ? { keep: true, repos: matched } : { keep: false, repos: [] };
}

export function listAll(db: DatabaseSync): { projects: ProjectRow[]; reposByProject: Map<number, RepoRow[]> } {
  const projects = listProjects(db);
  const reposByProject = new Map<number, RepoRow[]>();
  for (const project of projects) {
    reposByProject.set(project.id, listReposByProject(db, project.id));
  }
  return { projects, reposByProject };
}

export interface ProjectStatus {
  reposTotal: number;
  reposMissing: number;
  openTasks: number;
  doingTasks: number;
  specsTotal: number;
  specDrift: number;
  dirtyFiles: number | null;
  lastActivity: string | null;
}

/** Live running status of one project: tasks, spec drift, git activity.
 * Repos sharing a worktree (nested registrations) count once per invocation
 * when `seenToplevels` is passed. */
export async function collectProjectStatus(
  db: DatabaseSync,
  projectId: number,
  repos: RepoRow[],
  seenToplevels?: Set<string>,
): Promise<ProjectStatus> {
  const tasks = listTasksByProject(db, projectId);
  const specEntries = computeSpecStatuses(listSpecsByProject(db, projectId));
  let reposMissing = 0;
  let dirtySum = 0;
  let dirtyUnknown = false;
  let lastActivity: string | null = null;
  for (const repo of repos) {
    if (!existsSync(repo.path)) {
      reposMissing++;
      continue;
    }
    const toplevel = await gitToplevel(repo.path);
    if (toplevel !== null && seenToplevels?.has(toplevel)) {
      // nested registration of an already-counted worktree: skip
      continue;
    }
    if (toplevel !== null) seenToplevels?.add(toplevel);
    const state = await inspectGitState(repo.path);
    if (state.dirtyFiles === null) dirtyUnknown = true;
    else dirtySum += state.dirtyFiles;
    if (state.lastCommitDate !== null && (lastActivity === null || state.lastCommitDate > lastActivity)) {
      lastActivity = state.lastCommitDate;
    }
  }
  return {
    reposTotal: repos.length,
    reposMissing,
    openTasks: tasks.filter((task) => task.status !== "done").length,
    doingTasks: tasks.filter((task) => task.status === "doing").length,
    specsTotal: specEntries.length,
    specDrift: specEntries.filter((entry) => entry.status !== "ok").length,
    dirtyFiles: dirtyUnknown ? null : dirtySum,
    lastActivity,
  };
}

function statusLineText(status: ProjectStatus): string {
  const parts = [
    `${status.reposTotal} repo${status.reposTotal === 1 ? "" : "s"}${status.reposMissing > 0 ? ` (${status.reposMissing} missing)` : ""}`,
    `tasks: ${status.openTasks} open${status.doingTasks > 0 ? `, ${status.doingTasks} doing` : ""}`,
    status.specsTotal > 0 ? `specs: ${status.specsTotal}, drift ${status.specDrift}` : null,
    `activity: ${status.lastActivity ?? "unknown"}`,
    status.dirtyFiles !== null && status.dirtyFiles > 0 ? `${status.dirtyFiles} uncommitted` : null,
  ].filter(Boolean);
  return `  ${parts.join(" | ")}`;
}

/** ls with live status: the cross-project running-state view. */
export async function formatLsTextWithStatus(db: DatabaseSync, query?: string): Promise<string> {
  const { projects, reposByProject } = listAll(db);
  const currentRepoId = resolveContext(db).repo?.id;
  const seenToplevels = new Set<string>();
  const lines: string[] = [];
  let repoCount = 0;
  let projectCount = 0;
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    projectCount++;
    lines.push(`${project.name}  [${project.status}]  since ${project.start_date}`);
    lines.push(statusLineText(await collectProjectStatus(db, project.id, allRepos, seenToplevels)));
    for (const repo of repos) {
      repoCount++;
      const marker = repo.id === currentRepoId ? "  (current)" : "";
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}${marker}`);
    }
  }
  const scope = query !== undefined && query.length > 0 ? ` matching "${query}"` : "";
  lines.push(`${projectCount} project(s), ${repoCount} repo(s)${scope}`);
  return lines.join("\n");
}

/** JSON ls with live per-project status attached under `live`. */
export interface LsLiveReport extends Omit<LsJsonReport, "projects"> {
  projects: (LsJsonReport["projects"][number] & { live: ProjectStatus })[];
}

export async function buildLsReportWithStatus(db: DatabaseSync, query?: string): Promise<LsLiveReport> {
  const { projects, reposByProject } = listAll(db);
  const mapped: LsLiveReport["projects"] = [];
  let repoCount = 0;
  const seenToplevels = new Set<string>();
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    repoCount += repos.length;
    mapped.push({
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      live: await collectProjectStatus(db, project.id, allRepos, seenToplevels),
      repos: repos.map((repo) => ({
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        path: repo.path,
        registeredAt: repo.registered_at,
      })),
    });
  }
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls",
    query,
    projects: mapped,
    summary: { projectCount: mapped.length, repoCount },
  };
}

export function buildLsReport(db: DatabaseSync, repoCounts: Map<number, number>, query?: string): LsJsonReport {
  const { projects, reposByProject } = listAll(db);
  let repoCount = 0;
  const mapped = [];
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    repoCount += repoCounts.get(project.id) ?? repos.length;
    mapped.push({
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      repos: repos.map((repo) => ({
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        path: repo.path,
        registeredAt: repo.registered_at,
      })),
    });
  }
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls",
    query,
    projects: mapped,
    summary: { projectCount: mapped.length, repoCount },
  };
}

export function formatLsText(db: DatabaseSync, query?: string): string {
  const { projects, reposByProject } = listAll(db);
  const currentRepoId = resolveContext(db).repo?.id;
  const lines: string[] = [];
  let repoCount = 0;
  let projectCount = 0;
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    projectCount++;
    lines.push(`${project.name}  [${project.status}]  since ${project.start_date}`);
    for (const repo of repos) {
      repoCount++;
      const marker = repo.id === currentRepoId ? "  (current)" : "";
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}${marker}`);
    }
  }
  const scope = query !== undefined && query.length > 0 ? ` matching "${query}"` : "";
  lines.push(`${projectCount} project(s), ${repoCount} repo(s)${scope}`);
  return lines.join("\n");
}

export function writeUnregisteredHint(db: DatabaseSync, writeErr: (text: string) => void): void {
  const { repo } = resolveContext(db);
  if (!repo) {
    writeErr(NOT_REGISTERED_HINT);
  }
}
