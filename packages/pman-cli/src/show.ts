import type { DatabaseSync } from "node:sqlite";
import { getProjectByName, listReposByProject } from "./db.js";
import { OUTPUT_SCHEMA_VERSION } from "./ls.js";

export interface ShowJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "show";
  project: {
    name: string;
    description: string;
    startDate: string;
    status: string;
    createdAt: string;
    repos: { name: string; url: string | null; branch: string | null; path: string; registeredAt: string }[];
  };
}

/** Full project detail; undefined when the project does not exist. */
export function buildShowReport(db: DatabaseSync, name: string): ShowJsonReport | undefined {
  const project = getProjectByName(db, name);
  if (!project) return undefined;
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "show",
    project: {
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      createdAt: project.created_at,
      repos: listReposByProject(db, project.id).map((repo) => ({
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        path: repo.path,
        registeredAt: repo.registered_at,
      })),
    },
  };
}

export function formatShowText(report: ShowJsonReport): string {
  const p = report.project;
  const lines = [
    `Project: ${p.name}  [${p.status}]  since ${p.startDate}`,
  ];
  if (p.description.length > 0) {
    lines.push(`Description: ${p.description}`);
  }
  lines.push(`Created: ${p.createdAt}`);
  if (p.repos.length === 0) {
    lines.push("Repos: (none)");
  } else {
    lines.push("Repos:");
    for (const repo of p.repos) {
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}`);
      lines.push(`    path: ${repo.path}`);
      lines.push(`    registered: ${repo.registeredAt}`);
    }
  }
  return lines.join("\n");
}
