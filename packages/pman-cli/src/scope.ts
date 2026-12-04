import type { DatabaseSync } from "node:sqlite";
import { getProjectByName, listRepos, listReposByProject, type RepoRow } from "./db.js";
import { resolveContext } from "./context.js";

export class ScopeError extends Error {}

export interface Scope {
  /** All registered repos across every project (--all). */
  all: boolean;
  projectName: string | null;
  projectId: number | undefined;
  repos: RepoRow[];
}

/**
 * Resolve which repos a project-scoped command operates on: --all, then
 * --project <name>, then the current directory's project.
 */
export function resolveScope(
  db: DatabaseSync,
  opts: { project?: string; all?: boolean; root?: string },
): Scope {
  if (opts.all) {
    return { all: true, projectName: null, projectId: undefined, repos: listRepos(db) };
  }
  if (opts.project !== undefined) {
    const project = getProjectByName(db, opts.project);
    if (!project) throw new ScopeError(`Unknown project: ${opts.project}`);
    return { all: false, projectName: project.name, projectId: project.id, repos: listReposByProject(db, project.id) };
  }
  const ctx = resolveContext(db, opts.root);
  if (!ctx.repo) {
    throw new ScopeError(
      "Cannot determine scope: run inside a registered repo, or pass --project <name> or --all.",
    );
  }
  return {
    all: false,
    projectName: ctx.repo.project_name,
    projectId: ctx.repo.project_id,
    repos: listReposByProject(db, ctx.repo.project_id),
  };
}
