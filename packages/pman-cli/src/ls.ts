import type { DatabaseSync } from "node:sqlite";
import { listProjects, listReposByProject, countRepos, type ProjectRow, type RepoRow } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { normalizePathKey } from "./db.js";

export const OUTPUT_SCHEMA_VERSION = 1 as const;

export interface LsJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "ls";
  projects: {
    name: string;
    description: string;
    startDate: string;
    status: string;
    repos: { name: string; url: string | null; branch: string | null; path: string; registeredAt: string }[];
  }[];
  summary: { projectCount: number; repoCount: number };
}

export function listAll(db: DatabaseSync): { projects: ProjectRow[]; reposByProject: Map<number, RepoRow[]> } {
  const projects = listProjects(db);
  const reposByProject = new Map<number, RepoRow[]>();
  for (const project of projects) {
    reposByProject.set(project.id, listReposByProject(db, project.id));
  }
  return { projects, reposByProject };
}

export function buildLsReport(db: DatabaseSync, repoCounts: Map<number, number>): LsJsonReport {
  const { projects, reposByProject } = listAll(db);
  let repoCount = 0;
  const mapped = projects.map((project) => {
    const repos = (reposByProject.get(project.id) ?? []).map((repo) => ({
      name: repo.name,
      url: repo.url,
      branch: repo.branch,
      path: repo.path,
      registeredAt: repo.registered_at,
    }));
    repoCount += repoCounts.get(project.id) ?? repos.length;
    return {
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      repos,
    };
  });
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls",
    projects: mapped,
    summary: { projectCount: projects.length, repoCount },
  };
}

export function formatLsText(db: DatabaseSync): string {
  const { projects, reposByProject } = listAll(db);
  const currentKey = normalizePathKey(resolveContext(db).dir);
  const lines: string[] = [];
  let repoCount = 0;
  for (const project of projects) {
    lines.push(`${project.name}  [${project.status}]  since ${project.start_date}`);
    const repos = reposByProject.get(project.id) ?? [];
    for (const repo of repos) {
      repoCount++;
      const marker = repo.path === currentKey ? "  (current)" : "";
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}${marker}`);
    }
  }
  lines.push(`${projects.length} project(s), ${repoCount} repo(s)`);
  return lines.join("\n");
}

export function writeUnregisteredHint(db: DatabaseSync, writeErr: (text: string) => void): void {
  const { repo } = resolveContext(db);
  if (!repo) {
    writeErr(NOT_REGISTERED_HINT);
  }
}
