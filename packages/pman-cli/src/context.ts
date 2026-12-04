import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getRepoByPath, type RepoWithProject } from "./db.js";

export interface Context {
  dir: string;
  repo: RepoWithProject | undefined;
}

/** Resolve the current directory against the registry. */
export function resolveContext(db: DatabaseSync, dir?: string): Context {
  const resolved = resolve(dir ?? process.cwd());
  return { dir: resolved, repo: getRepoByPath(db, resolved) };
}

export const NOT_REGISTERED_HINT =
  "Current directory is not registered. Run `pman init` to add this repo to a project.";
