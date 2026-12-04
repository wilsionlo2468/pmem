import type { DatabaseSync } from "node:sqlite";
import { listProjects, listReposByProject, type ProjectRow, type RepoRow } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";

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
