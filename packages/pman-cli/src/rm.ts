import { resolve } from "node:path";
import {
  openDb,
  normalizePathKey,
  getProjectByName,
  getProjectById,
  deleteRepo,
  deleteProject,
  listRepos,
  listReposByProject,
} from "./db.js";

export interface RmOptions {
  root?: string;
  project?: string;
  target?: string;
}

export class RmError extends Error {}

export interface RmOutcome {
  kind: "repo" | "project";
  repo?: { name: string; path: string; project: string; projectId: number };
  project?: { name: string; repoCount: number };
}

/** Remove a repo registration (by path or unique name) or a whole project. */
export function runRm(opts: RmOptions): RmOutcome {
  const db = openDb();
  if (opts.project !== undefined) {
    const project = getProjectByName(db, opts.project);
    if (!project) {
      throw new RmError(`Unknown project: ${opts.project}`);
    }
    const repos = listReposByProject(db, project.id);
    deleteProject(db, project.id);
    return {
      kind: "project",
      project: { name: project.name, repoCount: repos.length },
    };
  }
  if (opts.target === undefined) {
    throw new RmError("Nothing to remove: pass a repo name/path or --project <name>");
  }
  const repos = listRepos(db);
  const pathKey = normalizePathKey(resolve(opts.target));
  let match = repos.find((repo) => repo.path === pathKey);
  if (!match) {
    const byName = repos.filter((repo) => repo.name === opts.target);
    if (byName.length > 1) {
      const paths = byName.map((repo) => `  ${repo.path}`).join("\n");
      throw new RmError(`Ambiguous repo name "${opts.target}", registered at:\n${paths}\nUse a path instead.`);
    }
    if (byName.length === 1) {
      match = byName[0];
    }
  }
  if (!match) {
    throw new RmError(`No registered repo matches: ${opts.target}`);
  }
  const project = getProjectById(db, match.project_id);
  deleteRepo(db, match.id);
  return {
    kind: "repo",
    repo: { name: match.name, path: match.path, project: project?.name ?? "?", projectId: match.project_id },
  };
}
