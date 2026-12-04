import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, normalizePathKey, getProjectByName, upsertRepo, getRepoByPath, insertProject, countRepos } from "../src/db.js";
import type { DatabaseSync } from "node:sqlite";
import { templateFor, isValidDate, DEFAULT_TEMPLATE } from "../src/template.js";
import type { GitInfo } from "../src/git.js";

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
  test("openDb migrates to schema version 1", () => {
    const db = openTempDb();
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number | bigint };
    expect(Number(row.user_version)).toBe(1);
    const journal = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(String(journal.journal_mode).toLowerCase()).toBe("wal");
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
