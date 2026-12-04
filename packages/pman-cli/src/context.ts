import { resolve, dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getRepoByPath, type RepoWithProject } from "./db.js";

export interface Context {
  dir: string;
  /** Nearest registered repo whose root is `dir` or an ancestor of it. */
  repo: RepoWithProject | undefined;
}

/**
 * Resolve the current directory against the registry. Walks up parent
 * directories so commands work from anywhere inside a registered repo.
 */
export function resolveContext(db: DatabaseSync, dir?: string): Context {
  let current = resolve(dir ?? process.cwd());
  let repo = getRepoByPath(db, current);
  while (!repo) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
    repo = getRepoByPath(db, current);
  }
  return { dir: resolve(dir ?? process.cwd()), repo };
}

export const NOT_REGISTERED_HINT =
  "Current directory is not registered. Run `pman init` to add this repo to a project.";
