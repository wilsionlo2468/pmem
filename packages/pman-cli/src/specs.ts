import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";import { basename, dirname, extname, relative, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  openDb,
  getRepoByPath,
  deleteSpec,
  getSpecById,
  listSpecsByProject,
  listAllSpecs,
  upsertSpec,
  realpathSafe,
  type SpecWithRepo,
} from "./db.js";
import { ScopeError, resolveScope } from "./scope.js";

export type { SpecWithRepo };

export class SpecError extends Error {}

export type SpecStatus = "ok" | "changed" | "missing";

export interface SpecEntry {
  spec: SpecWithRepo;
  status: SpecStatus;
  bytes: number;
}

function hashContent(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function extractTitle(content: string): string | undefined {
  const match = content.match(/^#\s+(.+?)\s*$/m);
  return match?.[1];
}

/** Derive the spec title: --title, first markdown heading, else file name. */
function deriveTitle(content: Buffer, explicit?: string, filePath?: string): string {
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim();
  const heading = extractTitle(content.toString("utf8"));
  if (heading) return heading;
  return basename(filePath ?? "", extname(filePath ?? ""));
}

/** Find the registered repo that encloses an absolute file path. */
function findRepoForFile(db: DatabaseSync, absFile: string) {
  let current = dirname(absFile);
  for (;;) {
    const repo = getRepoByPath(db, current);
    if (repo) return repo;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export interface SpecAddOptions {
  paths: string[];
  title?: string;
  project?: string;
  root?: string;
}

export interface SpecAddEntry {
  id: number;
  path: string;
  repo: string;
  project: string;
  title: string;
  bytes: number;
  created: boolean;
}

/** Register (or re-baseline) spec documents against the enclosing repo. */
export function runSpecAdd(opts: SpecAddOptions): SpecAddEntry[] {
  const db = openDb();
  if (opts.paths.length === 0) throw new SpecError("Missing spec path (usage: pman spec add <path>)");
  const root = resolve(opts.root ?? process.cwd());
  const entries: SpecAddEntry[] = [];
  for (const rawPath of opts.paths) {
    const abs = resolve(root, rawPath);
    let info;
    try {
      info = statSync(abs);
    } catch {
      throw new SpecError(`Not found: ${rawPath}`);
    }
    if (!info.isFile()) throw new SpecError(`Not a file: ${rawPath}`);
    const repo = findRepoForFile(db, abs);
    if (!repo) {
      throw new SpecError(
        `No registered repo contains ${rawPath}. Run \`pman init\` in the repo first, or pass --project after registering it.`,
      );
    }
    // a symlink pointing outside the repo must not be registered
    const relReal = relative(realpathSafe(repo.path), realpathSafe(abs)).split("\\").join("/");
    if (relReal.startsWith("..")) {
      throw new SpecError(`${rawPath} resolves outside its registered repo (symlink refused)`);
    }
    const rel = relative(repo.path, abs).split("\\").join("/");
    if (rel.startsWith("..")) throw new SpecError(`${rawPath} is outside its registered repo root`);
    const content = readFileSync(abs);
    const title = deriveTitle(content, opts.title, abs);
    const { row, created } = upsertSpec(db, {
      projectId: repo.project_id,
      repoId: repo.id,
      path: rel,
      title,
      hash: hashContent(content),
      bytes: content.byteLength,
    });
    entries.push({
      id: row.id,
      path: row.path,
      repo: repo.name,
      project: projectRowName(db, row.project_id),
      title: row.title,
      bytes: row.bytes,
      created,
    });
  }
  return entries;
}

function projectRowName(db: DatabaseSync, projectId: number): string {
  return (
    db.prepare("SELECT name FROM projects WHERE id = ?").get(projectId) as { name: string } | undefined
  )?.name ?? "";
}

/** Current staleness of every spec in scope: ok, changed (hash drift), missing. */
export function computeSpecStatuses(rows: SpecWithRepo[]): SpecEntry[] {
  return rows.map((spec) => {
    const abs = resolve(spec.repo_path, spec.path);
    let status: SpecStatus = "missing";
    let bytes = 0;
    try {
      const content = readFileSync(abs);
      bytes = content.byteLength;
      status = hashContent(content) === spec.hash ? "ok" : "changed";
    } catch {
      status = "missing";
    }
    return { spec, status, bytes };
  });
}

export interface SpecScopeOptions {
  project?: string;
  all?: boolean;
  root?: string;
}

export interface SpecListResult {
  projectName: string | null;
  entries: SpecEntry[];
  query?: string;
}

export function runSpecList(opts: SpecScopeOptions & { query?: string }): SpecListResult {
  const db = openDb();
  const scope = resolveScope(db, opts);
  const rows = scope.all ? listAllSpecs(db) : scope.projectId !== undefined ? listSpecsByProject(db, scope.projectId) : [];
  let entries = computeSpecStatuses(rows);
  if (opts.query !== undefined && opts.query.length > 0) {
    const q = opts.query.toLowerCase();
    entries = entries.filter(
      (entry) =>
        entry.spec.path.toLowerCase().includes(q) ||
        entry.spec.title.toLowerCase().includes(q) ||
        entry.spec.repo_name.toLowerCase().includes(q),
    );
  }
  return { projectName: scope.all ? null : scope.projectName, entries, query: opts.query };
}

export interface SpecCheckResult extends SpecListResult {
  ci: boolean;
  drift: boolean;
}

/** Verify every spec in scope against its registered content hash. */
export function runSpecCheck(opts: SpecScopeOptions & { ci?: boolean }): SpecCheckResult {
  const result = runSpecList(opts);
  const drift = result.entries.some((entry) => entry.status !== "ok");
  return { ...result, ci: opts.ci ?? false, drift };
}

export interface SpecRemoveOptions {
  id: number;
}

/** Remove a spec registration by id. Returns the removed spec, or undefined. */
export function runSpecRemove(opts: SpecRemoveOptions): SpecWithRepo | undefined {
  const db = openDb();
  const spec = getSpecById(db, opts.id);
  if (!spec) return undefined;
  deleteSpec(db, opts.id);
  return spec;
}

export interface SpecUpdateResult {
  spec: SpecWithRepo;
  hash: string;
  bytes: number;
}

/** Re-baseline one spec: re-hash the current file content. */
export function runSpecUpdate(opts: SpecRemoveOptions): SpecUpdateResult {
  const db = openDb();
  const spec = getSpecById(db, opts.id);
  if (!spec) throw new SpecError(`No spec #${opts.id}`);
  const abs = resolve(spec.repo_path, spec.path);
  let content: Buffer;
  try {
    content = readFileSync(abs);
  } catch {
    throw new SpecError(`File missing for spec #${opts.id}: ${spec.path}`);
  }
  upsertSpec(db, {
    projectId: spec.project_id,
    repoId: spec.repo_id,
    path: spec.path,
    title: spec.title,
    hash: hashContent(content),
    bytes: content.byteLength,
  });
  const fresh = getSpecById(db, opts.id)!;
  return { spec: fresh, hash: fresh.hash, bytes: fresh.bytes };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function formatSpecLine(entry: SpecEntry): string {
  const { spec, status } = entry;
  const date = spec.registered_at.slice(0, 10);
  const titlePart = spec.title.length > 0 ? `  ${spec.title}` : "";
  return `#${spec.id}  [${status}]  ${spec.path}${titlePart}  (${spec.repo_name}, ${formatBytes(entry.bytes || spec.bytes)}, reg ${date})`;
}

export function formatSpecListText(result: SpecListResult): string {
  const lines: string[] = [];
  const scopeLabel = result.projectName === null ? "all projects" : `project ${result.projectName}`;
  if (result.entries.length === 0) {
    lines.push(`No documents registered for ${scopeLabel}.`);
    lines.push("Register one with: pman spec add <path> (run inside a registered repo)");
    return lines.join("\n");
  }
  lines.push(`Registered documents for ${scopeLabel}${result.query ? ` (filter: ${result.query})` : ""}:`);
  for (const entry of result.entries) lines.push(`  ${formatSpecLine(entry)}`);
  const changed = result.entries.filter((entry) => entry.status === "changed").length;
  const missing = result.entries.filter((entry) => entry.status === "missing").length;
  lines.push(`Total: ${result.entries.length} document(s)${changed > 0 ? `, ${changed} changed` : ""}${missing > 0 ? `, ${missing} missing` : ""}`);
  return lines.join("\n");
}

export function formatSpecCheckText(result: SpecCheckResult): string {
  const lines: string[] = [];
  const scopeLabel = result.projectName === null ? "all projects" : `project ${result.projectName}`;
  if (result.entries.length === 0) {
    lines.push(`No specs registered for ${scopeLabel}; nothing to check.`);
    return lines.join("\n");
  }
  lines.push(`Spec check for ${scopeLabel}:`);
  for (const entry of result.entries) {
    const { spec, status } = entry;
    const detail =
      status === "changed"
        ? "content hash differs from the registered baseline"
        : status === "missing"
          ? "file not found"
          : "unchanged";
    lines.push(`  [${status}] ${spec.path} (${spec.repo_name}) - ${detail}`);
  }
  const ok = result.entries.filter((entry) => entry.status === "ok").length;
  const changed = result.entries.filter((entry) => entry.status === "changed").length;
  const missing = result.entries.filter((entry) => entry.status === "missing").length;
  lines.push(`Summary: ${ok} ok, ${changed} changed, ${missing} missing`);
  return lines.join("\n");
}

export type { ScopeError };
