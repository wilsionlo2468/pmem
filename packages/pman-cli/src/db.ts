import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

// node:sqlite is reached through createRequire because the bundler rewrites
// the node:sqlite ESM specifier to bare "sqlite", which Node cannot resolve
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync: DatabaseSyncCtor } = nodeRequire("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = import("node:sqlite").DatabaseSync;

export const DB_FILENAME = "pman.db";
export const SCHEMA_VERSION = 1;

export interface ProjectRow {
  id: number;
  name: string;
  description: string;
  start_date: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface RepoRow {
  id: number;
  project_id: number;
  path: string;
  name: string;
  url: string | null;
  branch: string | null;
  registered_at: string;
}

export interface RepoWithProject extends RepoRow {
  project_name: string;
  project_status: string;
  project_start_date: string;
  project_description: string;
}

/** Resolve the pman home directory: PMAN_HOME override, then platform default. */
export function homeDir(): string {
  if (process.env.PMAN_HOME && process.env.PMAN_HOME.length > 0) {
    return process.env.PMAN_HOME;
  }
  const platform = process.platform;
  if (platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "pman");
  }
  if (platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "pman");
  }
  const xdg = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(xdg, "pman");
}

/** Normalize an absolute path into a stable key (case-folded on Windows). */
export function normalizePathKey(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

const MIGRATION_1 = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  url TEXT,
  branch TEXT,
  registered_at TEXT NOT NULL
);
`;

/** Open (and if needed create/migrate) the pman database. */
export function openDb(path?: string): DatabaseSync {
  const dbPath = path ?? join(homeDir(), DB_FILENAME);
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSyncCtor(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
  const version = Number(row.user_version);
  if (version < 1) {
    db.exec(MIGRATION_1);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export function getProjectByName(db: DatabaseSync, name: string): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE name = ?").get(name) as ProjectRow | undefined;
}

export function getProjectById(db: DatabaseSync, id: number): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

export function insertProject(
  db: DatabaseSync,
  fields: { name: string; description: string; start_date: string; status: string },
): ProjectRow {
  const ts = nowIso();
  db.prepare(
    "INSERT INTO projects (name, description, start_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(fields.name, fields.description, fields.start_date, fields.status, ts, ts);
  return getProjectByName(db, fields.name)!;
}

export function listProjects(db: DatabaseSync): ProjectRow[] {
  return db.prepare("SELECT * FROM projects ORDER BY name").all() as unknown as ProjectRow[];
}

export function listReposByProject(db: DatabaseSync, projectId: number): RepoRow[] {
  return db
    .prepare("SELECT * FROM repos WHERE project_id = ? ORDER BY name")
    .all(projectId) as unknown as RepoRow[];
}

export function getRepoByPath(db: DatabaseSync, dir: string): RepoWithProject | undefined {
  return db
    .prepare(
      `SELECT r.*, p.name AS project_name, p.status AS project_status, p.start_date AS project_start_date,
              p.description AS project_description
       FROM repos r JOIN projects p ON p.id = r.project_id WHERE r.path = ?`,
    )
    .get(normalizePathKey(dir)) as RepoWithProject | undefined;
}

export function upsertRepo(
  db: DatabaseSync,
  fields: {
    pathKey: string;
    name: string;
    projectId: number;
    url: string | null;
    branch: string | null;
  },
): RepoRow {
  const ts = nowIso();
  const existing = db.prepare("SELECT * FROM repos WHERE path = ?").get(fields.pathKey) as RepoRow | undefined;
  if (existing) {
    db.prepare(
      "UPDATE repos SET project_id = ?, name = ?, url = ?, branch = ?, registered_at = ? WHERE id = ?",
    ).run(fields.projectId, fields.name, fields.url, fields.branch, ts, existing.id);
    return db.prepare("SELECT * FROM repos WHERE id = ?").get(existing.id) as unknown as RepoRow;
  }
  db.prepare(
    "INSERT INTO repos (project_id, path, name, url, branch, registered_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(fields.projectId, fields.pathKey, fields.name, fields.url, fields.branch, ts);
  return db.prepare("SELECT * FROM repos WHERE path = ?").get(fields.pathKey) as unknown as RepoRow;
}

export function countRepos(db: DatabaseSync, projectId: number): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM repos WHERE project_id = ?").get(projectId) as { n: number | bigint };
  return Number(row.n);
}

export function listRepos(db: DatabaseSync): RepoRow[] {
  return db.prepare("SELECT * FROM repos ORDER BY name").all() as unknown as RepoRow[];
}

export function getRepoById(db: DatabaseSync, id: number): RepoRow | undefined {
  return db.prepare("SELECT * FROM repos WHERE id = ?").get(id) as unknown as RepoRow | undefined;
}

export function deleteRepo(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM repos WHERE id = ?").run(id);
}

export function deleteProject(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM repos WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
}
