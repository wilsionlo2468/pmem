import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { inspectGit } from "./git.js";
import { getProjectByName, listRepos, upsertRepo, normalizePathKey } from "./db.js";

export interface UpdateOptions {
  project?: string;
}

export interface UpdateEntry {
  name: string;
  path: string;
  status: "ok" | "updated" | "missing";
  changes: string[];
}

export interface UpdateResult {
  entries: UpdateEntry[];
  updatedCount: number;
  missingCount: number;
}

function currentDirname(pathKey: string): string {
  const normalized = pathKey.endsWith("\\") || pathKey.endsWith("/") ? pathKey.slice(0, -1) : pathKey;
  const idx = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  return normalized.slice(idx + 1);
}

/** Re-inspect registered repos and refresh their metadata from git. */
export async function runUpdate(db: DatabaseSync, opts: UpdateOptions = {}): Promise<UpdateResult> {
  const all = listRepos(db);
  const filtered = opts.project !== undefined
    ? all.filter((repo) => getProjectByName(db, opts.project!)?.id === repo.project_id)
    : all;

  const entries: UpdateEntry[] = [];
  let updatedCount = 0;
  let missingCount = 0;

  for (const repo of filtered) {
    if (!existsSync(repo.path)) {
      missingCount++;
      entries.push({ name: repo.name, path: repo.path, status: "missing", changes: [] });
      continue;
    }
    const info = await inspectGit(repo.path);
    const changes: string[] = [];
    if (info.url !== repo.url) {
      changes.push(`url: ${repo.url ?? "(none)"} -> ${info.url ?? "(none)"}`);
    }
    if (info.branch !== repo.branch) {
      changes.push(`branch: ${repo.branch ?? "(none)"} -> ${info.branch ?? "(none)"}`);
    }
    const dirName = currentDirname(repo.path);
    if (info.suggestedName !== repo.name && dirName === info.suggestedName) {
      changes.push(`name: ${repo.name} -> ${info.suggestedName}`);
    }
    if (changes.length > 0) {
      upsertRepo(db, {
        pathKey: normalizePathKey(repo.path),
        name: dirName === info.suggestedName ? info.suggestedName : repo.name,
        projectId: repo.project_id,
        url: info.url,
        branch: info.branch,
      });
      updatedCount++;
      entries.push({ name: dirName, path: repo.path, status: "updated", changes });
    } else {
      entries.push({ name: repo.name, path: repo.path, status: "ok", changes: [] });
    }
  }

  return { entries, updatedCount, missingCount };
}

export function formatUpdateText(result: UpdateResult): string {
  const lines: string[] = [];
  for (const entry of result.entries) {
    if (entry.status === "missing") {
      lines.push(`${entry.name}: missing (${entry.path})`);
    } else if (entry.status === "updated") {
      lines.push(`${entry.name}: updated (${entry.changes.join("; ")})`);
    } else {
      lines.push(`${entry.name}: ok`);
    }
  }
  lines.push(`${result.updatedCount} updated, ${result.missingCount} missing, ${result.entries.length} checked`);
  return lines.join("\n");
}
