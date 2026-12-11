import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

// node:sqlite emits an ExperimentalWarning on every load; it is stderr noise
// on every CLI call, so filter it before the module is first required.
const originalEmitWarning = process.emitWarning;
process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
  const text = typeof warning === "string" ? warning : warning.message;
  if (text.includes("SQLite is an experimental feature")) return;
  (originalEmitWarning as (w: string | Error, ...a: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

// node:sqlite is reached through createRequire because the bundler rewrites
// the node:sqlite ESM specifier to bare "sqlite", which Node cannot resolve
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync: DatabaseSyncCtor } = nodeRequire("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = import("node:sqlite").DatabaseSync;

export const DB_FILENAME = "pman.db";
export const SCHEMA_VERSION = 5;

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

export const NOTE_KINDS = ["decision", "fact", "event", "say"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_SOURCES = ["human", "agent", "cli"] as const;
export type NoteSource = (typeof NOTE_SOURCES)[number];

export interface NoteRow {
  id: number;
  project_id: number;
  repo_id: number | null;
  kind: NoteKind;
  text: string;
  tags: string;
  source: NoteSource;
  created_at: string;
}

export interface NoteWithProject extends NoteRow {
  project_name: string;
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

const MIGRATION_2 = `
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  repo_id INTEGER,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'human',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project_id);
CREATE INDEX IF NOT EXISTS idx_notes_kind ON notes(kind);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(text, tags, content='notes', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, text, tags) VALUES (new.id, new.text, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, text, tags) VALUES ('delete', old.id, old.text, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, text, tags) VALUES ('delete', old.id, old.text, old.tags);
  INSERT INTO notes_fts(rowid, text, tags) VALUES (new.id, new.text, new.tags);
END;
`;

const MIGRATION_3 = `
CREATE TABLE IF NOT EXISTS specs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  repo_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  registered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(repo_id, path)
);
CREATE INDEX IF NOT EXISTS idx_specs_project ON specs(project_id);
`;

const MIGRATION_4 = `
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  repo_id INTEGER,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rules_project ON rules(project_id);
`;

/** Open (and if needed create/migrate) the pman database. */
export function openDb(path?: string): DatabaseSync {
  const dbPath = path ?? join(homeDir(), DB_FILENAME);
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSyncCtor(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  // concurrent writers (agents, CI, widgets): wait instead of failing fast
  db.exec("PRAGMA busy_timeout = 15000;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

/** Resolve symlinks to a comparable absolute path; falls back on failure. */
export function realpathSafe(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export class DbVersionError extends Error {
  constructor(readonly dbVersion: number) {
    super(
      `This pman database was created by a newer pman (schema ${dbVersion} > ${SCHEMA_VERSION}). Upgrade pman first: npm i -g pman-cli@latest`,
    );
    this.name = "DbVersionError";
  }
}

/** Thrown after busy_timeout expires: another writer holds the database. */
export class SqliteBusyError extends Error {
  constructor() {
    super("Database is busy: another pman process is writing (retry in a moment).");
    this.name = "SqliteBusyError";
  }
}

export function isSqliteBusy(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("SQLITE_BUSY") || message.includes("database is locked");
}

/** Run a write once, then retry a single time after a short pause on BUSY. */
export async function withBusyRetry<T>(operation: () => T): Promise<T> {
  try {
    return operation();
  } catch (error) {
    if (!isSqliteBusy(error)) throw error;
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 250));
    return operation();
  }
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
  const version = Number(row.user_version);
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new DbVersionError(version);
  }
  if (version < 1) {
    db.exec(MIGRATION_1);
  }
  if (version < 2) {
    db.exec(MIGRATION_2);
  }
  if (version < 3) {
    db.exec(MIGRATION_3);
  }
  if (version < 4) {
    db.exec(MIGRATION_4);
  }
  if (version < 5) {
    const cols = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
    if (cols.some((col) => col.name === "links")) {
      db.exec("ALTER TABLE tasks DROP COLUMN links;");
    }
  }
  if (version < SCHEMA_VERSION) {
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
  // full delete: everything scoped to the project goes with it. The notes
  // triggers keep notes_fts in sync; nothing is left as orphan rows.
  db.prepare("DELETE FROM specs WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM tasks WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM rules WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM notes WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM repos WHERE project_id = ?").run(id);
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
}

/** True when a project has no repos and no recorded state (notes, tasks,
 * specs, rules): deleting it loses nothing. */
export function isEmptyShell(db: DatabaseSync, id: number): boolean {
  return (
    countRepos(db, id) === 0 &&
    countNotesByProject(db, id) === 0 &&
    listTasksByProject(db, id).length === 0 &&
    listSpecsByProject(db, id).length === 0 &&
    listRulesByProject(db, id).length === 0
  );
}

export interface SpecRow {
  id: number;
  project_id: number;
  repo_id: number;
  /** Repo-root-relative path with forward slashes. */
  path: string;
  title: string;
  hash: string;
  bytes: number;
  registered_at: string;
  updated_at: string;
}

export interface SpecWithRepo extends SpecRow {
  repo_name: string;
  repo_path: string;
  project_name: string;
}

export function upsertSpec(
  db: DatabaseSync,
  fields: {
    projectId: number;
    repoId: number;
    path: string;
    title: string;
    hash: string;
    bytes: number;
  },
): { row: SpecRow; created: boolean } {
  const ts = nowIso();
  const existing = db
    .prepare("SELECT * FROM specs WHERE repo_id = ? AND path = ?")
    .get(fields.repoId, fields.path) as SpecRow | undefined;
  if (existing) {
    db.prepare("UPDATE specs SET title = ?, hash = ?, bytes = ?, updated_at = ? WHERE id = ?").run(
      fields.title,
      fields.hash,
      fields.bytes,
      ts,
      existing.id,
    );
    const row = db.prepare("SELECT * FROM specs WHERE id = ?").get(existing.id) as unknown as SpecRow;
    return { row, created: false };
  }
  const result = db
    .prepare(
      "INSERT INTO specs (project_id, repo_id, path, title, hash, bytes, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(fields.projectId, fields.repoId, fields.path, fields.title, fields.hash, fields.bytes, ts, ts);
  const id = Number(result.lastInsertRowid);
  const row = db.prepare("SELECT * FROM specs WHERE id = ?").get(id) as unknown as SpecRow;
  return { row, created: true };
}

export function getSpecById(db: DatabaseSync, id: number): SpecWithRepo | undefined {
  return db
    .prepare(
      `SELECT s.*, r.name AS repo_name, r.path AS repo_path, p.name AS project_name
       FROM specs s JOIN repos r ON r.id = s.repo_id JOIN projects p ON p.id = s.project_id
       WHERE s.id = ?`,
    )
    .get(id) as SpecWithRepo | undefined;
}

export function listSpecsByProject(db: DatabaseSync, projectId: number): SpecWithRepo[] {
  return db
    .prepare(
      `SELECT s.*, r.name AS repo_name, r.path AS repo_path, p.name AS project_name
       FROM specs s JOIN repos r ON r.id = s.repo_id JOIN projects p ON p.id = s.project_id
       WHERE s.project_id = ? ORDER BY r.name, s.path`,
    )
    .all(projectId) as unknown as SpecWithRepo[];
}

/** Every registered spec across all projects (--all scope). */
export function listAllSpecs(db: DatabaseSync): SpecWithRepo[] {
  return db
    .prepare(
      `SELECT s.*, r.name AS repo_name, r.path AS repo_path, p.name AS project_name
       FROM specs s JOIN repos r ON r.id = s.repo_id JOIN projects p ON p.id = s.project_id
       ORDER BY p.name, r.name, s.path`,
    )
    .all() as unknown as SpecWithRepo[];
}

export function deleteSpec(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM specs WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export const TASK_STATUSES = ["backlog", "todo", "doing", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskRow {
  id: number;
  project_id: number;
  repo_id: number | null;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  created_at: string;
  updated_at: string;
}

export interface TaskWithProject extends TaskRow {
  project_name: string;
}

export interface RuleRow {
  id: number;
  project_id: number;
  text: string;
  tags: string;
  created_at: string;
}

export interface RuleWithProject extends RuleRow {
  project_name: string;
}

export function insertTask(
  db: DatabaseSync,
  fields: {
    projectId: number;
    repoId: number | null;
    title: string;
    status: TaskStatus;
    priority: TaskPriority;
    assignee: string;
  },
): TaskRow {
  const ts = nowIso();
  const result = db
    .prepare(
      "INSERT INTO tasks (project_id, repo_id, title, status, priority, assignee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(fields.projectId, fields.repoId, fields.title, fields.status, fields.priority, fields.assignee, ts, ts);
  const id = Number(result.lastInsertRowid);
  return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow;
}

export function getTaskById(db: DatabaseSync, id: number): TaskWithProject | undefined {
  return db
    .prepare("SELECT t.*, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?")
    .get(id) as TaskWithProject | undefined;
}

export function listTasksByProject(db: DatabaseSync, projectId: number): TaskWithProject[] {
  return db
    .prepare("SELECT t.*, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.project_id = ? ORDER BY t.id")
    .all(projectId) as unknown as TaskWithProject[];
}

export function listAllTasks(db: DatabaseSync): TaskWithProject[] {
  return db
    .prepare("SELECT t.*, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id ORDER BY p.name, t.id")
    .all() as unknown as TaskWithProject[];
}

export function updateTaskStatus(db: DatabaseSync, id: number, status: TaskStatus): void {
  db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
}

export function deleteTask(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function insertRule(
  db: DatabaseSync,
  fields: { projectId: number; text: string; tags: string },
): RuleRow {
  const result = db
    .prepare("INSERT INTO rules (project_id, text, tags, created_at) VALUES (?, ?, ?, ?)")
    .run(fields.projectId, fields.text, fields.tags, nowIso());
  const id = Number(result.lastInsertRowid);
  return db.prepare("SELECT * FROM rules WHERE id = ?").get(id) as unknown as RuleRow;
}

export function getRuleById(db: DatabaseSync, id: number): RuleWithProject | undefined {
  return db
    .prepare("SELECT r.*, p.name AS project_name FROM rules r JOIN projects p ON p.id = r.project_id WHERE r.id = ?")
    .get(id) as RuleWithProject | undefined;
}

export function listRulesByProject(db: DatabaseSync, projectId: number): RuleWithProject[] {
  return db
    .prepare("SELECT r.*, p.name AS project_name FROM rules r JOIN projects p ON p.id = r.project_id WHERE r.project_id = ? ORDER BY r.id")
    .all(projectId) as unknown as RuleWithProject[];
}

export function listAllRules(db: DatabaseSync): RuleWithProject[] {
  return db
    .prepare("SELECT r.*, p.name AS project_name FROM rules r JOIN projects p ON p.id = r.project_id ORDER BY p.name, r.id")
    .all() as unknown as RuleWithProject[];
}

export function deleteRule(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM rules WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function insertNote(
  db: DatabaseSync,
  fields: {
    projectId: number;
    repoId: number | null;
    kind: NoteKind;
    text: string;
    tags: string;
    source: NoteSource;
  },
): NoteRow {
  const ts = new Date().toISOString();
  const result = db.prepare(
    "INSERT INTO notes (project_id, repo_id, kind, text, tags, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(fields.projectId, fields.repoId, fields.kind, fields.text, fields.tags, fields.source, ts);
  const id = Number(result.lastInsertRowid);
  return db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as unknown as NoteRow;
}

export function getNoteById(db: DatabaseSync, id: number): NoteWithProject | undefined {
  return db
    .prepare(
      `SELECT n.*, p.name AS project_name FROM notes n JOIN projects p ON p.id = n.project_id WHERE n.id = ?`,
    )
    .get(id) as NoteWithProject | undefined;
}

export function deleteNote(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM notes WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function countNotesByProject(db: DatabaseSync, projectId: number): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM notes WHERE project_id = ?").get(projectId) as { n: number | bigint };
  return Number(row.n);
}

export interface NoteFilter {
  projectId?: number;
  kind?: NoteKind;
  tag?: string;
  since?: string;
  limit: number;
}

function noteFilterSql(filter: NoteFilter): { clauses: string[]; params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.projectId !== undefined) {
    clauses.push("n.project_id = ?");
    params.push(filter.projectId);
  }
  if (filter.kind !== undefined) {
    clauses.push("n.kind = ?");
    params.push(filter.kind);
  }
  if (filter.tag !== undefined) {
    clauses.push("(',' || n.tags || ',') LIKE ?");
    params.push(`%,${filter.tag},%`);
  }
  if (filter.since !== undefined) {
    clauses.push("n.created_at >= ?");
    params.push(filter.since);
  }
  return { clauses, params };
}

/** Recent notes, newest first. */
export function listNotes(db: DatabaseSync, filter: NoteFilter): NoteWithProject[] {
  const { clauses, params } = noteFilterSql(filter);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const sql = `SELECT n.*, p.name AS project_name FROM notes n JOIN projects p ON p.id = n.project_id ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT ?`;
  return db.prepare(sql).all(...params, filter.limit) as unknown as NoteWithProject[];
}

/**
 * Full-text search over notes (text + tags). `matchQuery` must be a valid
 * FTS5 MATCH expression (see buildFtsQuery in recall.ts).
 */
export function searchNotes(db: DatabaseSync, matchQuery: string, filter: NoteFilter): NoteWithProject[] {
  const { clauses, params } = noteFilterSql(filter);
  const where = clauses.length > 0 ? `AND ${clauses.join(" AND ")}` : "";
  const sql = `SELECT n.*, p.name AS project_name
    FROM notes_fts f
    JOIN notes n ON n.id = f.rowid
    JOIN projects p ON p.id = n.project_id
    WHERE notes_fts MATCH ? ${where}
    ORDER BY n.created_at DESC, n.id DESC LIMIT ?`;
  return db.prepare(sql).all(matchQuery, ...params, filter.limit) as unknown as NoteWithProject[];
}
