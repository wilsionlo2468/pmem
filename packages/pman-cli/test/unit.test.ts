import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, normalizePathKey, getProjectByName, upsertRepo, getRepoByPath, insertProject, countRepos, SCHEMA_VERSION } from "../src/db.js";
import type { DatabaseSync } from "node:sqlite";
import { templateFor, isValidDate, DEFAULT_TEMPLATE } from "../src/template.js";
import type { GitInfo } from "../src/git.js";
import { compareIds, parseSpecs } from "../src/specfiles.js";

let tmp: string;
const openDbs: DatabaseSync[] = [];

function openTempDb(filename = "pman.db"): DatabaseSync {
  const db = openDb(join(tmp, filename));
  openDbs.push(db);
  return db;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "pman-unit-"));
});

afterEach(async () => {
  for (const db of openDbs) {
    db.close();
  }
  openDbs.length = 0;
  await rm(tmp, { recursive: true, force: true });
});

const gitInfo: GitInfo = {
  isRepo: true,
  url: "https://github.com/example/repo.git",
  branch: "main",
  firstCommitDate: "2026-02-03",
  suggestedName: "repo",
};

describe("db", () => {
  test("openDb migrates to the current schema version", () => {
    const db = openTempDb();
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
    expect(Number(row.user_version)).toBe(SCHEMA_VERSION);
    const journal = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(String(journal.journal_mode).toLowerCase()).toBe("wal");
  });

  test("migration v5 drops tasks.links from a v4 database", () => {
    // hand-build the exact v4 tasks table (schema v4 still had the links column)
    const dbPath = join(tmp, "legacy-v4.db");
    const require = createRequire(import.meta.url);
    const { DatabaseSync: Raw } = require("node:sqlite") as { DatabaseSync: new (p: string) => import("node:sqlite").DatabaseSync };
    const legacy = new Raw(dbPath);
    legacy.exec(`
      CREATE TABLE tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        repo_id INTEGER,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'todo',
        priority TEXT NOT NULL DEFAULT 'normal',
        assignee TEXT NOT NULL DEFAULT '',
        links TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    legacy.exec("PRAGMA user_version = 4");
    legacy
      .prepare("INSERT INTO tasks (project_id, repo_id, title, status, priority, assignee, links, created_at, updated_at) VALUES (1, NULL, 'legacy task', 'todo', 'normal', '', '1,2', 'x', 'x')")
      .run();
    legacy.close();

    const db = openDb(dbPath);
    openDbs.push(db);
    const version = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
    expect(Number(version.user_version)).toBe(SCHEMA_VERSION);
    const cols = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
    expect(cols.some((col) => col.name === "links")).toBe(false);
    const task = db.prepare("SELECT title, status FROM tasks WHERE title = 'legacy task'").get() as { title: string; status: string };
    expect(task.title).toBe("legacy task");
    expect(task.status).toBe("todo");
  });

  test("migration v2 creates notes + fts with triggers", () => {
    const db = openTempDb();
    db.prepare("INSERT INTO projects (name, description, start_date, status, created_at, updated_at) VALUES ('p', '', '2026-01-01', 'active', 'x', 'x')").run();
    const project = db.prepare("SELECT id FROM projects WHERE name = 'p'").get() as { id: number };
    const note = db.prepare("INSERT INTO notes (project_id, repo_id, kind, text, tags, source, created_at) VALUES (?, NULL, 'decision', 'Use Hono', 'api', 'human', '2026-12-04T00:00:00Z') RETURNING id").get(project.id) as { id: number };
    const hit = db.prepare("SELECT text FROM notes_fts WHERE notes_fts MATCH ?").get('"hono"*') as { text: string };
    expect(hit.text).toBe("Use Hono");
    db.prepare("DELETE FROM notes WHERE id = ?").run(note.id);
    const after = db.prepare("SELECT COUNT(*) AS n FROM notes_fts").get() as { n: number | bigint };
    expect(Number(after.n)).toBe(0);
  });

  test("migration v3 creates specs unique per (repo, path)", () => {
    const db = openTempDb();
    db.prepare("INSERT INTO projects (name, description, start_date, status, created_at, updated_at) VALUES ('p', '', '2026-01-01', 'active', 'x', 'x')").run();
    const project = db.prepare("SELECT id FROM projects WHERE name = 'p'").get() as { id: number };
    db.prepare("INSERT INTO repos (project_id, path, name, url, branch, registered_at) VALUES (?, 'C:/r', 'r', NULL, NULL, 'x')").run(project.id);
    const repo = db.prepare("SELECT id FROM repos WHERE name = 'r'").get() as { id: number };
    const insert = db.prepare(
      "INSERT INTO specs (project_id, repo_id, path, title, hash, bytes, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'x', 'x')",
    );
    insert.run(project.id, repo.id, "docs/spec.md", "Spec", "aa", 10);
    expect(() => insert.run(project.id, repo.id, "docs/spec.md", "Spec", "bb", 10)).toThrow();
    expect(() => insert.run(project.id, repo.id, "docs/other.md", "Spec", "cc", 10)).not.toThrow();
  });

  test("projects and repos round-trip; repos are unique by path key", () => {
    const db = openTempDb();
    const project = insertProject(db, { name: "demo", description: "", start_date: "2026-01-01", status: "active" });
    const key = normalizePathKey(join(tmp, "repo-one"));
    upsertRepo(db, { pathKey: key, name: "repo-one", projectId: project.id, url: "https://x", branch: "main" });
    upsertRepo(db, { pathKey: key, name: "repo-one", projectId: project.id, url: "https://y", branch: "dev" });
    expect(countRepos(db, project.id)).toBe(1);
    const repo = getRepoByPath(db, join(tmp, "repo-one"));
    expect(repo!.url).toBe("https://y");
    expect(repo!.branch).toBe("dev");
    expect(repo!.project_name).toBe("demo");
  });

  test("migrates a real v1 database through to the current schema", () => {
    // hand-build the exact v1 schema (projects + repos only, user_version=1)
    const dbPath = join(tmp, "legacy-v1.db");
    const require = createRequire(import.meta.url);
    const { DatabaseSync: Raw } = require("node:sqlite") as { DatabaseSync: new (p: string) => import("node:sqlite").DatabaseSync };
    const legacy = new Raw(dbPath);
    legacy.exec(`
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
    `);
    legacy.exec("PRAGMA user_version = 1");
    legacy
      .prepare("INSERT INTO projects (name, description, start_date, status, created_at, updated_at) VALUES ('legacy', 'old project', '2025-06-01', 'active', 'x', 'x')")
      .run();
    const legacyProject = legacy.prepare("SELECT id FROM projects WHERE name = 'legacy'").get() as { id: number };
    legacy
      .prepare("INSERT INTO repos (project_id, path, name, url, branch, registered_at) VALUES (?, 'C:/old', 'old-repo', 'https://x', 'main', 'x')")
      .run(legacyProject.id);
    legacy.close();

    const db = openDb(dbPath);
    openDbs.push(db);
    const version = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
    expect(Number(version.user_version)).toBe(SCHEMA_VERSION);
    // data survived
    expect(getProjectByName(db, "legacy")!.start_date).toBe("2025-06-01");
    const repo = db.prepare("SELECT * FROM repos WHERE name = 'old-repo'").get() as { name: string; url: string };
    expect(repo.url).toBe("https://x");
    // new tables usable
    const note = db
      .prepare("INSERT INTO notes (project_id, repo_id, kind, text, tags, source, created_at) VALUES (?, NULL, 'fact', 'still here', '', 'cli', 'x') RETURNING id")
      .get(legacyProject.id) as { id: number };
    expect(note.id).toBeGreaterThan(0);
    const hit = db.prepare("SELECT text FROM notes_fts WHERE notes_fts MATCH ?").get('"still"*') as { text: string };
    expect(hit.text).toBe("still here");
    const specCount = db.prepare("SELECT COUNT(*) AS n FROM specs").get() as { n: number | bigint };
    expect(Number(specCount.n)).toBe(0);
    const taskCount = db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as { n: number | bigint };
    expect(Number(taskCount.n)).toBe(0);
  });

  test("refuses to open a database from a newer pman", () => {
    const dbPath = join(tmp, "future.db");
    const db = openDb(dbPath);
    openDbs.push(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    openDbs.pop();
    expect(() => openDb(dbPath)).toThrowError(/newer pman/);
  });

  test("normalizePathKey is case-insensitive on Windows only", () => {
    const a = normalizePathKey("C:\\Dev\\Repo");
    const b = normalizePathKey("c:\\dev\\repo");
    if (process.platform === "win32") {
      expect(a).toBe(b);
    } else {
      expect(a).not.toBe(b);
    }
  });
});

describe("template", () => {
  test("fills defaults from git info", () => {
    const filled = templateFor(gitInfo);
    expect(filled).toEqual({ name: "repo", description: "", start_date: "2026-02-03", status: "active" });
  });

  test("falls back to today when there is no commit history", () => {
    const noCommits: GitInfo = { ...gitInfo, firstCommitDate: null };
    const filled = templateFor(noCommits);
    expect(filled.start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("overrides win per field; DEFAULT_TEMPLATE documents the contract", () => {
    const filled = templateFor(gitInfo, { name: "custom", status: "paused" });
    expect(filled.name).toBe("custom");
    expect(filled.status).toBe("paused");
    expect(filled.start_date).toBe("2026-02-03");
    expect(DEFAULT_TEMPLATE.status).toBe("active");
  });

  test("isValidDate is strict", () => {
    expect(isValidDate("2026-01-15")).toBe(true);
    expect(isValidDate("2026-13-01")).toBe(false);
    expect(isValidDate("2026-1-5")).toBe(false);
    expect(isValidDate("not-a-date")).toBe(false);
  });
});

describe("getProjectByName", () => {
  test("returns undefined for unknown names", () => {
    const db = openTempDb();
    expect(getProjectByName(db, "nope")).toBeUndefined();
  });
});

describe("specfiles", () => {
  test("IDs order by prefix, then numerically", () => {
    const ids = ["R-10", "API-2", "R-2", "R-001", "SEC-003", "API-10"];
    expect([...ids].sort(compareIds)).toEqual(["API-2", "API-10", "R-001", "R-2", "R-10", "SEC-003"]);
  });

  test("fields, evidence keys and nested acceptance parse; any heading ends a requirement", () => {
    const parsed = parseSpecs([
      {
        file: "docs/specs/a.md",
        text: [
          "# A",
          "",
          "### R-001 First",
          "- Source: user (README roadmap)",
          "- Priority: P0",
          "- Status: verified",
          "- Test: test/a.test.ts",
          "- CI: .github/workflows/ci.yml#test",
          "- Manual: checked on staging",
          "",
          "- Acceptance:",
          "  - one",
          "  - two",
          "",
          "#### Notes",
          "- Status: dropped",
          "",
        ].join("\n"),
      },
    ]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(1);
    expect(parsed.requirements[0]).toMatchObject({
      id: "R-001",
      title: "First",
      line: 3,
      source: "user (README roadmap)",
      sourceKind: "user",
      priority: "P0",
      status: "verified",
      acceptance: ["one", "two"],
    });
    expect(parsed.requirements[0]!.evidence.map((entry) => [entry.key, entry.path])).toEqual([
      ["test", "test/a.test.ts"],
      ["ci", ".github/workflows/ci.yml#test"],
      ["manual", "checked on staging"],
    ]);
    // the sub-heading ends the requirement: its field is not part of it
    expect(parsed.requirements[0]!.body).not.toContain("dropped");
  });

  test("a duplicate ID across files and evidence outside the repo are contract errors", () => {
    const parsed = parseSpecs([
      {
        file: "docs/specs/a.md",
        text: "### R-001 A\n- Source: user\n- Priority: P1\n- Status: accepted\n- Acceptance:\n  - x\n",
      },
      {
        repo: "other",
        file: "docs/specs/b.md",
        text: "### R-001 B\n- Source: user\n- Priority: P1\n- Status: accepted\n- Test: /etc/passwd\n- Acceptance:\n  - x\n",
      },
    ]);
    expect(parsed.requirements.map((requirement) => requirement.file)).toEqual(["docs/specs/a.md"]);
    expect(parsed.errors.map((error) => error.message)).toEqual([
      "R-001: evidence path outside the repo: /etc/passwd",
      "R-001: duplicate ID (first defined at docs/specs/a.md:1)",
    ]);
  });
});
