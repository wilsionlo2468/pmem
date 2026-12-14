import { mkdtemp, mkdir, rm, writeFile, readFile, access, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const cliPath = join(import.meta.dirname ?? ".", "..", "dist", "cli.js");

let home: string;
let work: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "pman-home-"));
  work = await mkdtemp(join(tmpdir(), "pman-work-"));
});

afterEach(async () => {
  const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;
  await rm(home, options);
  await rm(work, options);
});

const FIXED_DATE_ENV = {
  GIT_AUTHOR_DATE: "2026-01-15T10:00:00+08:00",
  GIT_COMMITTER_DATE: "2026-01-15T10:00:00+08:00",
};

/** Create a real git repo with one commit at a fixed date, no remote. */
async function makeRepoAt(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  await execa("git", ["-C", dir, "init", "-b", "main"]);
  await execa("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@t.dev", "commit", "--allow-empty", "-m", "c1"], {
    env: { ...process.env, ...FIXED_DATE_ENV },
  });
  return dir;
}

function makeRepo(name: string): Promise<string> {
  return makeRepoAt(join(work, name));
}

function pman(args: string[], cwd?: string) {
  return execa("node", [cliPath, ...args], {
    cwd,
    reject: false,
    env: { ...process.env, PMAN_HOME: home },
  });
}

describe("pman cli", () => {
  test("--help exits 0 with a one-page summary; pman help shows the full manual", async () => {
    const result = await pman(["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Exit codes:");
    expect(result.stdout).toContain("--project");
    expect(result.stdout).toContain("Full manual: every command and option");

    const full = await pman(["help"]);
    expect(full.exitCode).toBe(0);
    expect(full.stdout).toContain("full manual: every command and option");
    expect(full.stdout).toContain("--start-date");
    expect(full.stdout).toContain("--title");
    expect(full.stdout.length).toBeGreaterThan(result.stdout.length);
  });

  test("--version exits 0 with a version string", async () => {
    const result = await pman(["--version"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("bare pman in an unregistered repo exits 1 with hint on stderr (non-interactive)", async () => {
    const dir = await makeRepo("lonely");
    const result = await pman([], dir);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("not registered");
    expect(result.stderr).toContain("pman init");
    expect(result.stdout).toBe("");
  });

  test("init --yes applies the template: project named after the repo, start date from first commit", async () => {
    const dir = await makeRepo("blkwtr");
    const result = await pman(["init", "--yes"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project: blkwtr");
    expect(result.stdout).toContain("since 2026-01-15");
    expect(result.stdout).toContain("(new project)");
    expect(result.stdout).toContain("(no remote)");

    const status = await pman(["status"], dir);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Project: blkwtr");
    expect(status.stdout).toContain("[main]");
  });

  test("ls --json reports projects, repos and summary with schemaVersion", async () => {
    const dir = await makeRepo("alpha");
    await pman(["init", "--yes"], dir);
    const second = await makeRepo("beta");
    await pman(["init", "--project", "alpha", "--yes"], second);

    const result = await pman(["ls", "--json"]);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      projects: { name: string; startDate: string; repos: { name: string }[] }[];
      summary: { projectCount: number; repoCount: number };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("ls");
    expect(report.projects).toHaveLength(1);
    expect(report.projects[0]!.name).toBe("alpha");
    expect(report.projects[0]!.startDate).toBe("2026-01-15");
    expect(report.projects[0]!.repos.map((repo) => repo.name).sort()).toEqual(["alpha", "beta"]);
    expect(report.summary).toEqual({ projectCount: 1, repoCount: 2 });
  });

  test("init --project creates the project with provided fields when missing", async () => {
    const dir = await makeRepo("gamma");
    const result = await pman(
      ["init", "--project", "orion", "--start-date", "2026-03-01", "--description", "Demo project", "--status", "active", "--yes"],
      dir,
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project: orion");
    const list = JSON.parse((await pman(["ls", "--json"])).stdout) as {
      projects: { name: string; description: string; startDate: string; repos: { url: string | null }[] }[];
    };
    expect(list.projects[0]!.name).toBe("orion");
    expect(list.projects[0]!.description).toBe("Demo project");
    expect(list.projects[0]!.startDate).toBe("2026-03-01");
  });

  test("status works from a subdirectory of a registered repo (walk-up resolution)", async () => {
    const dir = await makeRepo("walker");
    await pman(["init", "--yes"], dir);
    const sub = join(dir, "src", "nested");
    await mkdir(sub, { recursive: true });
    const result = await pman(["status"], sub);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project: walker");
    expect(result.stdout).toContain("Last commit: 2026-01-15");
    expect(result.stdout).toContain("Worktree: 0 changed file(s)");
  });

  test("status --json includes git state", async () => {
    const dir = await makeRepo("gitstate");
    await writeFile(join(dir, "dirty.txt"), "changed\n", { flag: "a" });
    await pman(["init", "--yes"], dir);
    const result = await pman(["status", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      git: { dirtyFiles: number; ahead: number | null; behind: number | null; lastCommitDate: string | null; lastCommitSubject: string | null };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.git.dirtyFiles).toBe(1);
    expect(report.git.lastCommitDate).toBe("2026-01-15");
    expect(report.git.lastCommitSubject).toBe("c1");
    expect(report.git.ahead).toBeNull();
  });

  test("update refreshes branch changes; missing dirs are reported", async () => {
    const dir = await makeRepo("refresher");
    await pman(["init", "--yes"], dir);
    await execa("git", ["-C", dir, "checkout", "-b", "feature-x"]);
    const result = await pman(["update"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("updated (branch: main -> feature-x)");
    expect(result.stdout).toContain("1 updated, 0 missing, 1 checked");

    const status = await pman(["status"], dir);
    expect(status.stdout).toContain("[feature-x]");
  });

  test("rm removes a repo by name; refuses without --yes non-interactively", async () => {
    const dir = await makeRepo("removeme");
    await pman(["init", "--yes"], dir);

    const refused = await pman(["rm", "removeme"], dir);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("Refusing to remove");

    const removed = await pman(["rm", "removeme", "--yes"], dir);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toContain("Removed repo: removeme");

    const status = await pman(["status"], dir);
    expect(status.exitCode).toBe(1);
  });

  test("rm --project deletes the project and unregisters its repos", async () => {
    const dir = await makeRepo("inside");
    await pman(["init", "--project", "gone", "--yes"], dir);
    const result = await pman(["rm", "--project", "gone", "--yes"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Removed project: gone (1 repo(s) unregistered)");
    const list = JSON.parse((await pman(["ls", "--json"])).stdout) as { projects: unknown[] };
    expect(list.projects).toHaveLength(0);
  });

  test("rm with unknown repo exits 2; ambiguous name lists paths", async () => {
    const dir1 = await makeRepoAt(join(work, "dup1", "twin"));
    const dir2 = await makeRepoAt(join(work, "dup2", "twin"));
    await pman(["init", "--project", "p1", "--yes"], dir1);
    await pman(["init", "--project", "p1", "--yes"], dir2);
    const ambiguous = await pman(["rm", "twin", "--yes"], dir1);
    expect(ambiguous.exitCode).toBe(2);
    expect(ambiguous.stderr).toContain("Ambiguous repo name");
    expect(ambiguous.stderr).toContain("dup1");
    expect(ambiguous.stderr).toContain("dup2");
    const unknown = await pman(["rm", "ghost", "--yes"], dir1);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("No registered repo matches");
  });

  test("ls [query] filters projects and repos", async () => {
    const a = await makeRepo("apple");
    const b = await makeRepo("banana");
    await pman(["init", "--project", "fruits", "--yes"], a);
    await pman(["init", "--project", "tools", "--yes"], b);
    const filtered = await pman(["ls", "fruits"]);
    expect(filtered.exitCode).toBe(0);
    expect(filtered.stdout).toContain("fruits");
    expect(filtered.stdout).not.toContain("tools");
    const summary = filtered.stdout.split("\n").at(-1);
    expect(summary).toContain('1 project(s), 1 repo(s) matching "fruits"');
  });

  test("re-init updates instead of duplicating; moving projects works via --project", async () => {
    const dir = await makeRepo("delta");
    await pman(["init", "--yes"], dir);
    const again = await pman(["init", "--yes"], dir);
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toContain("existing project");

    const moved = await pman(["init", "--project", "elsewhere", "--yes"], dir);
    expect(moved.exitCode).toBe(0);

    const list = JSON.parse((await pman(["ls", "--json"])).stdout) as {
      projects: { name: string; repos: { name: string }[] }[];
    };
    expect(list.projects.map((project) => project.name).sort()).toEqual(["elsewhere"]);
    expect(list.projects.find((project) => project.name === "elsewhere")!.repos).toHaveLength(1);
  });

  test("status in an unregistered directory exits 1 with hint", async () => {
    const dir = await makeRepo("silent");
    const result = await pman(["status"], dir);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("not registered");
    expect(result.stdout).toBe("");
  });

  test("status --json in an unregistered directory reports the miss on stderr only", async () => {
    const dir = await makeRepo("quiet");
    const result = await pman(["status", "--json"], dir);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("not registered");
    // stdout stays empty: the miss is reported on stderr only
    expect(result.stdout).toBe("");
  });

  test("init in a non-git directory exits 2", async () => {
    const plain = join(work, "plain");
    await mkdir(plain, { recursive: true });
    const result = await pman(["init", "--yes"], plain);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Not a git repository");
  });

  test("invalid --start-date exits 2", async () => {
    const dir = await makeRepo("dated");
    const result = await pman(["init", "--project", "x", "--start-date", "2026-13-40", "--yes"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Invalid --start-date");
  });

  test("unknown command and unknown option exit 2", async () => {
    expect((await pman(["bogus"])).exitCode).toBe(2);
    expect((await pman(["ls", "--bogus"])).exitCode).toBe(2);
  });

  test("note add resolves the project from context; recall searches it", async () => {
    const dir = await makeRepo("memo");
    await pman(["init", "--yes"], dir);

    const add = await pman(["note", "add", "Chose Hono over Express for routing", "--kind", "decision", "--tags", "API,Perf", "--source", "agent"], dir);
    expect(add.exitCode).toBe(0);
    expect(add.stdout).toContain("Note #1 recorded [decision] in project memo");

    await pman(["note", "add", "Wrote the deployment spec", "--kind", "event"], dir);

    const recall = await pman(["recall", "hono"], dir);
    expect(recall.exitCode).toBe(0);
    expect(recall.stdout).toContain("[decision]");
    expect(recall.stdout).toContain("#api #perf");
    expect(recall.stdout).toContain("(memo, agent)");
  });

  test("recall without query lists recent notes newest first; filters narrow results; legacy kinds stay recallable", async () => {
    const dir = await makeRepo("notebook");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "Decision one about caching", "--kind", "decision"], dir);
    await pman(["note", "add", "An event about releases", "--kind", "fact"], dir);

    const recent = await pman(["recall"], dir);
    expect(recent.exitCode).toBe(0);
    expect(recent.stdout).toContain("2 note(s)");
    expect(recent.stdout.indexOf("releases")).toBeLessThan(recent.stdout.indexOf("caching"));

    const onlyDecisions = await pman(["recall", "--kind", "decision"], dir);
    expect(onlyDecisions.stdout).toContain("caching");
    expect(onlyDecisions.stdout).not.toContain("releases");

    // v0.10: event/say are rejected for new notes but historical rows stay recallable
    const dbPath = join(home.split("\\").join("/"), "pman.db");
    await execa("node", [
      "-e",
      `const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(${JSON.stringify(dbPath)});db.prepare("INSERT INTO notes (project_id, repo_id, kind, text, tags, source, created_at) VALUES ((SELECT id FROM projects WHERE name='notebook'), NULL, 'event', 'Legacy shipped note', '', 'cli', '2026-12-08T00:00:00.000Z')").run()`,
    ]);
    const legacy = await pman(["recall", "--kind", "event"], dir);
    expect(legacy.exitCode).toBe(0);
    expect(legacy.stdout).toContain("Legacy shipped note");

    await pman(["note", "add", "Tagged note", "--tags", "deploy"], dir);
    const tagged = await pman(["recall", "--tag", "deploy"], dir);
    expect(tagged.stdout).toContain("Tagged note");
    expect(tagged.stdout).toContain("1 note(s)");
  });

  test("recall --all crosses projects; unknown scope exits 2", async () => {
    const a = await makeRepo("proj-a");
    const b = await makeRepo("proj-b");
    await pman(["init", "--yes"], a);
    await pman(["init", "--yes"], b);
    await pman(["note", "add", "Shared convention: always use pnpm", "--kind", "fact"], a);

    const scoped = await pman(["recall", "pnpm"], b);
    expect(scoped.stdout).toContain("0 note(s)");
    const all = await pman(["recall", "pnpm", "--all"], b);
    expect(all.exitCode).toBe(0);
    expect(all.stdout).toContain("proj-a");

    const unknown = await pman(["recall", "--project", "ghost"], b);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("Unknown project");
  });

  test("note add without context lands in inbox; unknown --project exits 2", async () => {
    const dir = await makeRepo("orphan");
    const noContext = await pman(["note", "add", "some memory"], dir);
    expect(noContext.exitCode).toBe(0);
    expect(noContext.stdout).toContain("project inbox");

    await pman(["init", "--yes"], dir);
    await mkdir(join(work, "elsewhere"), { recursive: true });
    const explicit = await pman(["note", "add", "orphan memory", "--project", "orphan", "--root", dir], join(work, "elsewhere"));
    expect(explicit.exitCode).toBe(0);
    expect(explicit.stdout).toContain("project orphan");

    const ghost = await pman(["note", "add", "lost memory", "--project", "ghost", "--root", dir], join(work, "elsewhere"));
    expect(ghost.exitCode).toBe(2);
    expect(ghost.stderr).toContain("Unknown project: ghost");
  });

  test("note add rejects unknown kind; note rm respects --yes and missing ids", async () => {
    const dir = await makeRepo("notery");
    await pman(["init", "--yes"], dir);
    const badKind = await pman(["note", "add", "x", "--kind", "gossip"], dir);
    expect(badKind.exitCode).toBe(2);
    expect(badKind.stderr).toContain("Unknown note kind");

    await pman(["note", "add", "to be deleted", "--kind", "fact"], dir);
    const refused = await pman(["note", "rm", "1"], dir);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("Refusing to delete");

    const removed = await pman(["note", "rm", "1", "--yes"], dir);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toContain("Deleted note #1");

    const missing = await pman(["note", "rm", "1", "--yes"], dir);
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("No note #1");
  });

  test("recall --json carries schemaVersion, scope and notes", async () => {
    const dir = await makeRepo("jsonnotes");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "Structured memory", "--kind", "fact", "--tags", "meta"], dir);
    const result = await pman(["recall", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      scope: { all: boolean; project: string | null };
      notes: { id: number; kind: string; tags: string[]; source: string; project: string }[];
      summary: { count: number };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("recall");
    expect(report.scope.all).toBe(false);
    expect(report.scope.project).toBe("jsonnotes");
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatchObject({ kind: "fact", tags: ["meta"], source: "human", project: "jsonnotes" });
    expect(report.summary.count).toBe(1);
  });

  test("unknown note subcommand exits 2", async () => {
    const dir = await makeRepo("unused");
    const result = await pman(["note", "poke"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Unknown note subcommand");
  });
});

describe("pman spec", () => {
  async function makeSpecRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "spec.md"), "# Auth Spec\n\nTokens are rotated weekly.\n", "utf8");
    await pman(["init", "--yes"], dir);
    return dir;
  }

  test("spec add registers a document with its heading title; spec ls --documents reports ok", async () => {
    const dir = await makeSpecRepo("specok");
    const added = await pman(["spec", "add", "docs/spec.md"], dir);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("Registered spec #1: docs/spec.md");

    const list = await pman(["spec", "ls", "--documents"], dir);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("[ok]");
    expect(list.stdout).toContain("Auth Spec");

    // a registered document is not a spec: the gate reads docs/specs/, not the registry
    const check = await pman(["spec", "check"], dir);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).not.toContain("Summary:");
  });

  test("a changed registered document no longer gates: --documents flags it, the gate ignores it", async () => {
    const dir = await makeSpecRepo("drift");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await writeFile(join(dir, "docs", "spec.md"), "# Auth Spec\n\nRotated daily now.\n", "utf8");

    const list = await pman(["spec", "ls", "--documents"], dir);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("[changed]");

    const json = JSON.parse((await pman(["spec", "ls", "--documents", "--json"], dir)).stdout) as {
      schemaVersion: number;
      command: string;
      specs: { status: string }[];
      summary: { count: number; changed: number; missing: number };
    };
    expect(json.schemaVersion).toBe(1);
    expect(json.command).toBe("spec-ls");
    expect(json.specs[0]!.status).toBe("changed");
    expect(json.summary).toEqual({ count: 1, changed: 1, missing: 0 });

    const gate = await pman(["spec", "check", "--json"], dir);
    expect(gate.exitCode).toBe(0);
    expect(gate.stdout).not.toContain("changed");
  });

  test("spec update re-baselines a registered document after an intentional edit", async () => {
    const dir = await makeSpecRepo("rebase");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await writeFile(join(dir, "docs", "spec.md"), "# Auth Spec v2\n", "utf8");
    const updated = await pman(["spec", "update", "1"], dir);
    expect(updated.exitCode).toBe(0);
    expect(updated.stdout).toContain("Re-baselined spec #1");
    const list = await pman(["spec", "ls", "--documents"], dir);
    expect(list.stdout).toMatch(/#1\s+\[ok\]\s+docs\/spec\.md/);
    expect(list.stdout).toContain("Total: 1 document(s)");
  });

  test("spec ls --documents flags a missing file; the gate is not about registered documents", async () => {
    const dir = await makeSpecRepo("vanished");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await rm(join(dir, "docs", "spec.md"));
    const list = await pman(["spec", "ls", "--documents"], dir);
    expect(list.stdout).toContain("[missing]");
    const check = await pman(["spec", "check", "--ci"], dir);
    expect(check.exitCode).toBe(2);
    expect(check.stdout).not.toContain("[missing]");
  });

  test("spec add outside a registered repo exits 2; unknown project scope exits 2", async () => {
    const orphan = await makeRepo("orphan-spec");
    await writeFile(join(orphan, "x.md"), "# X\n", "utf8");
    const outside = await pman(["spec", "add", "x.md"], orphan);
    expect(outside.exitCode).toBe(2);
    expect(outside.stderr).toContain("No registered repo contains");

    const dir = await makeSpecRepo("specscope");
    const bad = await pman(["spec", "ls", "--project", "ghost"], dir);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("Unknown project: ghost");
  });

  test("spec rm removes with --yes and refuses without it non-interactively", async () => {
    const dir = await makeSpecRepo("spectrum");
    await pman(["spec", "add", "docs/spec.md"], dir);
    const refused = await pman(["spec", "rm", "1"], dir);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("--yes");
    const removed = await pman(["spec", "rm", "1", "--yes", "--json"], dir);
    expect(removed.exitCode).toBe(0);
    const report = JSON.parse(removed.stdout) as { schemaVersion: number; command: string; removed: { id: number; path: string } };
    expect(report.command).toBe("spec-rm");
    expect(report.removed.path).toBe("docs/spec.md");
    const list = await pman(["spec", "ls", "--documents"], dir);
    expect(list.stdout).toContain("No documents registered");
  });
});

describe("pman brief", () => {
  async function makeBriefRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Main Spec\n\nThe one spec.\n", "utf8");
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name, version: "0.1.0", dependencies: { react: "^18.0.0" } }),
      "utf8",
    );
    await pman(["init", "--yes"], dir);
    await pman(["spec", "add", "docs/specs/main.md"], dir);
    await pman(["note", "add", "Chose SQLite over files", "--kind", "decision", "--tags", "storage", "--source", "human"], dir);
    // legacy event kind (v0.10: no longer accepted for new notes) inserted
    // directly to verify historical rows stay visible in brief
    const dbPath = join(home.split("\\").join("/"), "pman.db");
    await execa("node", [
      "-e",
      `const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(${JSON.stringify(dbPath)});db.prepare("INSERT INTO notes (project_id, repo_id, kind, text, tags, source, created_at) VALUES ((SELECT id FROM projects WHERE name='${name}'), NULL, 'event', 'Shipped v0.4', '', 'agent', '2026-12-08T00:00:00.000Z')").run()`,
    ]);
    return dir;
  }

  test("renders decisions first, spec drift status, open work and write-back contract", async () => {
    const dir = await makeBriefRepo("briefrepo");
    const first = await pman(["brief"], dir);
    expect(first.exitCode).toBe(0);
    const second = await pman(["brief"], dir);
    expect(second.stdout).toBe(first.stdout);

    const decisionIndex = first.stdout.indexOf("Chose SQLite over files");
    const eventIndex = first.stdout.indexOf("Shipped v0.4");
    expect(decisionIndex).toBeGreaterThan(-1);
    expect(eventIndex).toBeGreaterThan(decisionIndex);
    expect(first.stdout).toContain("# briefrepo - project brief");
    expect(first.stdout).toContain("[ok] docs/specs/main.md");
    expect(first.stdout).not.toContain("## Stack");
    expect(first.stdout).toContain("## Session write-back contract");
    expect(first.stdout).toContain("--source agent");
    expect(first.stdout).toContain("#storage (human)");
  });

  test("reports changed specs in the brief", async () => {
    const dir = await makeBriefRepo("briefdrift");
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Main Spec v2\n", "utf8");
    const result = await pman(["brief"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("[changed] docs/specs/main.md");
    expect(result.stdout).toContain("1 changed, 0 missing");
  });

  test("--json is schemaVersion 1, deterministic, and respects --limit", async () => {
    const dir = await makeBriefRepo("briefjson");
    for (let i = 0; i < 3; i++) {
      await pman(["note", "add", `Filler note ${i}`, "--kind", "fact", "--source", "cli"], dir);
    }
    const result = await pman(["brief", "--json", "--limit", "3"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      project: { name: string; startDate: string };
      repos: { name: string; missing: boolean }[];
      specs: { total: number; ok: number; entries: { status: string }[] };
      notes: { id: number; kind: string }[];
      writeBack: string[];
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("brief");
    expect(report.project.name).toBe("briefjson");
    expect(report.repos).toHaveLength(1);
    expect(report.repos[0]!.missing).toBe(false);
    expect(report.specs).toMatchObject({ total: 1, ok: 1 });
    expect(report.notes).toHaveLength(3);
    expect(report.notes[0]!.kind).toBe("decision");
    expect(report.writeBack.length).toBeGreaterThan(0);

    const again = await pman(["brief", "--json", "--limit", "3"], dir);
    expect(again.stdout).toBe(result.stdout);
  });

  test("outside a registered repo exits 2; unknown --project exits 2", async () => {
    const dir = await makeRepo("nobrief");
    const result = await pman(["brief"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Cannot determine scope");
    const inRepo = await pman(["brief", "--project", "ghost"], dir);
    expect(inRepo.exitCode).toBe(2);
    expect(inRepo.stderr).toContain("Unknown project: ghost");
  });
});

describe("pman skill install", () => {
  async function makeSkillRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Main Spec\n\nContent.\n", "utf8");
    await pman(["init", "--yes"], dir);
    await pman(["spec", "add", "docs/specs/main.md"], dir);
    await pman(["note", "add", "Use pnpm everywhere", "--kind", "decision", "--source", "human"], dir);
    return dir;
  }

  test("writes SKILL.md with frontmatter, instructions and a brief snapshot; idempotent", async () => {
    const dir = await makeSkillRepo("skillrepo");
    const first = await pman(["skill", "install"], dir);
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain("Wrote");
    const skillPath = join(dir, ".claude", "skills", "pman", "SKILL.md");
    const doc1 = await readFile(skillPath, "utf8");

    const second = await pman(["skill", "install"], dir);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("Updated");
    expect(await readFile(skillPath, "utf8")).toBe(doc1);

    expect(doc1).toMatch(/^---\nname: pman\ndescription: /);
    expect(doc1).toContain("# pman - project memory for skillrepo");
    expect(doc1).toContain("# skillrepo - project brief");
    expect(doc1).toContain("[ok] docs/specs/main.md");
    expect(doc1).toContain("Use pnpm everywhere");
    expect(doc1).toContain("Never run without explicit human approval");
  });

  test("--print outputs the doc without writing anything", async () => {
    const dir = await makeSkillRepo("skillprint");
    const result = await pman(["skill", "install", "--print"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("# pman - project memory for skillprint");
    await expect(access(join(dir, ".claude"))).rejects.toThrow();
  });

  test("agents target embeds between markers and preserves surrounding content", async () => {
    const dir = await makeSkillRepo("skillagents");
    await writeFile(join(dir, "AGENTS.md"), "# AGENTS.md\n\nCustom team rules here.\n", "utf8");
    const first = await pman(["skill", "install", "--target", "agents"], dir);
    expect(first.exitCode).toBe(0);
    const after1 = await readFile(join(dir, "AGENTS.md"), "utf8");
    expect(after1).toContain("Custom team rules here.");
    expect(after1).toContain("<!-- pman:skill:begin -->");
    expect(after1).toContain("<!-- pman:skill:end -->");
    expect(after1.indexOf("Custom team rules")).toBeLessThan(after1.indexOf("<!-- pman:skill:begin -->"));

    const second = await pman(["skill", "install", "--target", "agents", "--json"], dir);
    expect(second.exitCode).toBe(0);
    const report = JSON.parse(second.stdout) as { schemaVersion: number; command: string; updated: boolean; path: string };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("skill-install");
    expect(report.updated).toBe(true);
    const after2 = await readFile(join(dir, "AGENTS.md"), "utf8");
    expect(after2).toContain("Custom team rules here.");
    expect(after2.match(/pman:skill:begin/g)).toHaveLength(1);
    expect(after2).toContain("# skillagents - project brief");
  });

  test("copilot and opencode targets write shared files with markers", async () => {
    const dir = await makeSkillRepo("skillmulti");
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(
      join(dir, ".github", "copilot-instructions.md"),
      "# Copilot instructions\n\nReview with npm test.\n",
      "utf8",
    );

    const copilot = await pman(["skill", "install", "--target", "copilot"], dir);
    expect(copilot.exitCode).toBe(0);
    expect(copilot.stdout).toContain(join(".github", "copilot-instructions.md"));
    const copilotDoc = await readFile(join(dir, ".github", "copilot-instructions.md"), "utf8");
    expect(copilotDoc).toContain("Review with npm test.");
    expect(copilotDoc).toContain("<!-- pman:skill:begin -->");
    expect(copilotDoc).toContain("# skillmulti - project brief");
    expect(copilotDoc.indexOf("Review with npm test.")).toBeLessThan(copilotDoc.indexOf("<!-- pman:skill:begin -->"));

    const opencode = await pman(["skill", "install", "--target", "opencode"], dir);
    expect(opencode.exitCode).toBe(0);
    expect(opencode.stdout).toContain("AGENTS.md");
    const agentsDoc = await readFile(join(dir, "AGENTS.md"), "utf8");
    expect(agentsDoc).toContain("<!-- pman:skill:begin -->");
    expect(agentsDoc).toContain("# skillmulti - project brief");

    // re-install replaces the section without duplicating or losing content
    const again = await pman(["skill", "install", "--target", "copilot"], dir);
    expect(again.stdout).toContain("Updated");
    const copilotDoc2 = await readFile(join(dir, ".github", "copilot-instructions.md"), "utf8");
    expect(copilotDoc2.match(/pman:skill:begin/g)).toHaveLength(1);
    expect(copilotDoc2).toContain("Review with npm test.");
  });

  test("generic target and scope/target errors", async () => {
    const dir = await makeSkillRepo("skillgeneric");
    const generic = await pman(["skill", "install", "--target", "generic"], dir);
    expect(generic.exitCode).toBe(0);
    expect(generic.stdout).toContain(join(".pman", "SKILL.md"));
    expect(await readFile(join(dir, ".pman", "SKILL.md"), "utf8")).toContain("# pman - project memory for skillgeneric");

    const orphan = await makeRepo("noskill");
    const bad = await pman(["skill", "install"], orphan);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("must run inside a registered repo");

    const unknown = await pman(["skill", "install", "--target", "stuff"], dir);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("Unknown agent target: stuff");
  });
});

describe("pman todo (v0.6)", () => {
  async function makeTaskRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await pman(["init", "--yes"], dir);
    return dir;
  }

  test("todo add/ls/mv/done lifecycle with priorities and json", async () => {
    const dir = await makeTaskRepo("tasks");
    const added = await pman(["todo", "add", "Ship v0.6", "--priority", "high", "--assignee", "wilson"], dir);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("Task #1 created [todo/high]");
    const second = JSON.parse((await pman(["todo", "add", "Write docs", "--json"], dir)).stdout) as {
      schemaVersion: number;
      task: { id: number; status: string };
    };
    expect(second.schemaVersion).toBe(1);
    expect(second.task.status).toBe("todo");

    const list = JSON.parse((await pman(["todo", "ls", "--json"], dir)).stdout) as {
      tasks: { id: number; priority: string }[];
      summary: { count: number };
    };
    expect(list.summary.count).toBe(2);
    expect(list.tasks[0]!.id).toBe(1);

    const moved = await pman(["todo", "mv", "1", "doing"], dir);
    expect(moved.exitCode).toBe(0);
    expect(moved.stdout).toContain("moved to doing");
    const done = await pman(["todo", "done", "2"], dir);
    expect(done.stdout).toContain("moved to done");

    const doing = JSON.parse((await pman(["todo", "ls", "--status", "doing", "--json"], dir)).stdout) as {
      tasks: { id: number }[];
    };
    expect(doing.tasks.map((task) => task.id)).toEqual([1]);
  });

  test("todo rm requires --yes non-interactively; bad status exits 2", async () => {
    const dir = await makeTaskRepo("taskrm");
    await pman(["todo", "add", "Temp task"], dir);
    const refused = await pman(["todo", "rm", "1"], dir);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("--yes");
    const removed = JSON.parse((await pman(["todo", "rm", "1", "--yes", "--json"], dir)).stdout) as {
      command: string;
      removed: { id: number };
    };
    expect(removed.command).toBe("todo-rm");
    expect(removed.removed.id).toBe(1);
    const bad = await pman(["todo", "add", "x", "--status", "flopping"], dir);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("Unknown task status: flopping");
  });

  test("todo ls --board renders side-by-side columns and json columns", async () => {
    const dir = await makeTaskRepo("boardrepo");
    await pman(["todo", "add", "Plan release"], dir);
    await pman(["todo", "add", "Code review", "--priority", "high"], dir);
    await pman(["todo", "mv", "1", "doing"], dir);
    const board = await pman(["todo", "ls", "--board"], dir);
    expect(board.exitCode).toBe(0);
    expect(board.stdout).toContain("Board for project boardrepo");
    expect(board.stdout).toContain("backlog (0)");
    expect(board.stdout).toContain("todo (1)");
    expect(board.stdout).toContain("doing (1)");
    expect(board.stdout).toContain("#2 Code review [high]");
    const json = JSON.parse((await pman(["todo", "ls", "--board", "--json"], dir)).stdout) as {
      schemaVersion: number;
      columns: { status: string; count: number }[];
      summary: { total: number };
    };
    expect(json.schemaVersion).toBe(1);
    expect(json.columns.map((column) => column.status)).toEqual(["backlog", "todo", "doing", "done"]);
    expect(json.summary.total).toBe(2);
    // bare `todo --board` is sugar for `todo ls --board`
    const sugar = await pman(["todo", "--board"], dir);
    expect(sugar.exitCode).toBe(0);
    expect(sugar.stdout).toContain("Board for project boardrepo");
  });

  test("bare todo: non-TTY exits 2 with usage; removed commands are unknown", async () => {
    const dir = await makeTaskRepo("tasktty");
    const bare = await pman(["todo"], dir);
    expect(bare.exitCode).toBe(2);
    expect(bare.stderr).toContain("Missing todo subcommand");
    const board = await pman(["board"], dir);
    expect(board.exitCode).toBe(2);
    expect(board.stderr).toContain("Unknown command: board");
    const note = await pman(["note", "add"], dir);
    expect(note.exitCode).toBe(2);
    expect(note.stderr).toContain("Note text must not be empty");
  });

  test("brief surfaces open work and rules count", async () => {    const dir = await makeTaskRepo("briefwork");
    await pman(["todo", "add", "In flight item", "--status", "doing"], dir);
    const result = await pman(["brief"], dir);
    expect(result.stdout).toContain("tasks 0 todo, 1 doing, 0 backlog");
    expect(result.stdout).toContain("doing: #1 In flight item");
    expect(result.stdout).toContain("rules 0");
  });
});

describe("pman rule + rules export (v0.6)", () => {
  async function makeRuleRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await pman(["init", "--yes"], dir);
    return dir;
  }

  test("rule add/ls/rm lifecycle", async () => {
    const dir = await makeRuleRepo("rulesrepo");
    const added = await pman(["rule", "add", "Always use pnpm", "--tags", "tooling"], dir);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("Rule #1 recorded in project rulesrepo");
    const list = await pman(["rule", "ls"], dir);
    expect(list.stdout).toContain("#1  Always use pnpm #tooling");
    const refused = await pman(["rule", "rm", "1"], dir);
    expect(refused.exitCode).toBe(2);
    const removed = await pman(["rule", "rm", "1", "--yes", "--json"], dir);
    expect(removed.exitCode).toBe(0);
    const empty = await pman(["rule", "ls"], dir);
    expect(empty.stdout).toContain("No rules for project rulesrepo");
  });

  test("rules export writes a marked section, idempotent, preserves content", async () => {
    const dir = await makeRuleRepo("rulesexport");
    await pman(["rule", "add", "Ports are assigned by infra"], dir);
    await pman(["rule", "add", "No direct DB access from UI"], dir);
    const first = await pman(["rules", "export", "--target", "claude"], dir);
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain("CLAUDE.md (2 rule(s))");
    const doc = await readFile(join(dir, "CLAUDE.md"), "utf8");
    expect(doc).toContain("<!-- pman:rules:begin -->");
    expect(doc).toContain("- Ports are assigned by infra");
    expect(doc).toContain("- No direct DB access from UI");

    const second = await pman(["rules", "export", "--target", "claude", "--json"], dir);
    expect(second.exitCode).toBe(0);
    const report = JSON.parse(second.stdout) as { schemaVersion: number; command: string; updated: boolean; count: number };
    expect(report.command).toBe("rules-export");
    expect(report.updated).toBe(true);
    expect(report.count).toBe(2);
    expect(await readFile(join(dir, "CLAUDE.md"), "utf8")).toBe(doc);

    const printed = await pman(["rules", "export", "--print"], dir);
    expect(printed.stdout).toContain("# pman project rules - rulesexport");
    await expect(access(join(dir, "CLAUDE.md"))).resolves.toBeUndefined();
  });

  test("rules export outside a repo exits 2", async () => {
    const dir = await makeRepo("norules");
    const result = await pman(["rules", "export"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("must run inside a registered repo");
  });
});

describe("pman setup (v0.7 consolidation)", () => {
  test("registers an unregistered repo, installs skills, exports rules - one command", async () => {
    const dir = await makeRepo("setuprepo");
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Setup Spec\n\nContent.\n", "utf8");
    const result = await pman(["setup", "--project", "setupproj", "--yes"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project: setupproj [active] - registered (new project)");
    expect(result.stdout).toContain(join(".claude", "skills", "pman", "SKILL.md"));
    expect(result.stdout).toContain("AGENTS.md");
    expect(result.stdout).toContain(join(".github", "copilot-instructions.md"));
    expect(result.stdout).toContain("Rules: none recorded yet");
    expect(result.stdout).toContain("pman brief");

    const skillDoc = await readFile(join(dir, ".claude", "skills", "pman", "SKILL.md"), "utf8");
    expect(skillDoc).toContain("# pman - project memory for setupproj");

    // second run: already registered, files updated
    await pman(["rule", "add", "Always dogfood"], dir);
    const again = await pman(["setup"], dir);
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toContain("already registered");
    expect(again.stdout).toContain("Rules:");
    expect(again.stdout).toContain("(1 rule(s))");
    const agentsDoc = await readFile(join(dir, "AGENTS.md"), "utf8");
    expect(agentsDoc).toContain("Always dogfood");
  });

  test("--target limits installed surfaces; --json carries schemaVersion", async () => {
    const dir = await makeRepo("setuptarget");
    const result = await pman(["setup", "--target", "agents", "--yes", "--json"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("AGENTS.md");
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      skills: { target: string }[];
      rules: { attempted: boolean; exported: boolean };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("setup");
    expect(report.skills.map((skill) => skill.target)).toEqual(["agents"]);
    expect(report.rules.exported).toBe(false);
    await expect(access(join(dir, ".claude"))).rejects.toThrow();
  });

  test("unknown target exits 2", async () => {
    const dir = await makeRepo("setupbad");
    const result = await pman(["setup", "--target", "stuff", "--yes"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Unknown agent target: stuff");
  });
});

describe("pman polish: inbox capture and worktree dedup", () => {
  test("quick capture lands in inbox when outside registered repos", async () => {
    const dir = await makeRepo("nowhere"); // git repo, intentionally NOT registered
    const first = await pman(["n", "captured without a home", "--json"], dir);
    expect(first.exitCode).toBe(0);
    const note = JSON.parse(first.stdout) as { command: string; note: { text: string; project: string } };
    expect(note.note.project).toBe("inbox");
    expect(note.note.text).toBe("captured without a home");
    const second = await pman(["n", "another one", "--json"], dir);
    const again = JSON.parse(second.stdout) as { note: { project: string } };
    expect(again.note.project).toBe("inbox");
    const ls = await pman(["ls", "--json"], dir);
    const report = JSON.parse(ls.stdout) as { projects: { name: string }[] };
    expect(report.projects.map((p) => p.name)).toContain("inbox");
  });

  test("ls --attention dedupes nested registrations of the same worktree", async () => {
    const dir = await makeRepo("outerproj");
    await pman(["init", "--yes"], dir);
    const inner = join(dir, "sub");
    await mkdir(inner, { recursive: true });
    await pman(["init", "--project", "innerproj", "--yes"], inner);
    await writeFile(join(dir, "dirty.txt"), "uncommitted\n", "utf8");

    const result = await pman(["ls", "--attention", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      command: string;
      findings: { kind: string; project: string; target: string }[];
    };
    expect(report.command).toBe("ls-attention");
    const dirty = report.findings.filter((finding) => finding.kind === "dirty");
    // the shared worktree is reported once, not once per nested registration
    expect(dirty).toHaveLength(1);
    expect(report.findings.filter((finding) => finding.kind === "dirty" && finding.project === "outerproj")).toHaveLength(0);
  });

  test("ls shows each project's own worktree state when projects share a worktree", async () => {
    const dir = await makeRepo("sharedroot");
    await pman(["init", "--yes"], dir);
    const inner = join(dir, "sub");
    await mkdir(inner, { recursive: true });
    // sorts before "sharedroot", so it is listed first and used to claim the worktree
    await pman(["init", "--project", "aaa-fragment", "--yes"], inner);
    await writeFile(join(dir, "dirty.txt"), "uncommitted\n", "utf8");

    const result = await pman(["ls", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      projects: { name: string; live: { dirtyFiles: number | null; lastActivity: string | null } }[];
    };
    expect(report.projects.map((project) => project.name)).toEqual(["aaa-fragment", "sharedroot"]);
    for (const project of report.projects) {
      // both projects register the same worktree: neither falls back to "unknown"
      expect(project.live.dirtyFiles).toBe(1);
      expect(project.live.lastActivity).toBe("2026-01-15");
    }
    const text = await pman(["ls"], dir);
    expect(text.stdout).not.toContain("activity: unknown");
  });
});

describe("pman v0.9: ls live status, ls --attention, quick capture", () => {
  test("ls --json attaches live status; n alias captures quickly", async () => {
    const dir = await makeRepo("livels");
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Live Spec\n", "utf8");
    await pman(["init", "--yes"], dir);
    await pman(["spec", "add", "docs/specs/main.md"], dir);
    await pman(["todo", "add", "One open task"], dir);
    await pman(["todo", "add", "Doing task", "--status", "doing"], dir);

    const result = await pman(["ls", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      projects: { name: string; live: { reposTotal: number; openTasks: number; doingTasks: number; specsTotal: number; specDrift: number; lastActivity: string | null } }[];
      summary: { projectCount: number };
    };
    expect(report.projects[0]!.name).toBe("livels");
    expect(report.projects[0]!.live).toMatchObject({
      reposTotal: 1,
      openTasks: 2,
      doingTasks: 1,
      specsTotal: 1,
      specDrift: 0,
      lastActivity: "2026-01-15",
    });

    const text = await pman(["ls"], dir);
    expect(text.stdout).toContain("tasks: 2 open, 1 doing");
    expect(text.stdout).toContain("activity: 2026-01-15");

    const quick = await pman(["n", "Quick capture via n", "--json"], dir);
    expect(quick.exitCode).toBe(0);
    const note = JSON.parse(quick.stdout) as { command: string; note: { text: string } };
    expect(note.command).toBe("note-add");
    expect(note.note.text).toBe("Quick capture via n");
  });

  test("ls --attention reports drift, dirty worktree, stale and stuck findings; note kinds are gated", async () => {
    const dir = await makeRepo("insightrepo");
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Insight Spec\n", "utf8");
    await pman(["init", "--yes"], dir);
    await pman(["spec", "add", "docs/specs/main.md"], dir);
    await pman(["todo", "add", "Long running item", "--status", "doing"], dir);
    await writeFile(join(dir, "docs", "specs", "main.md"), "# Changed\n", "utf8");
    await writeFile(join(dir, "scratch.txt"), "uncommitted\n", "utf8");
    // age the doing task beyond STUCK_DAYS deterministically
    const dbPath = join(home.split("\\").join("/"), "pman.db");
    await execa("node", [
      "-e",
      `const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(${JSON.stringify(dbPath)});db.prepare("UPDATE tasks SET updated_at='2026-01-01T00:00:00.000Z' WHERE title='Long running item'").run()`,
    ]);

    const result = await pman(["ls", "--attention", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      command: string;
      findings: { kind: string; project: string; detail: string }[];
      summary: { projects: number };
    };
    expect(report.command).toBe("ls-attention");
    const kinds = report.findings.map((finding) => finding.kind);
    expect(kinds).toContain("drift");
    expect(kinds).toContain("dirty");
    expect(kinds).toContain("stale");
    expect(kinds).toContain("stuck");
    expect(report.summary.projects).toBeGreaterThanOrEqual(1);

    const text = await pman(["ls", "--attention"], dir);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("Needs attention");
    expect(text.stdout).toContain("[stuck]");

    // deprecated kinds: rejected for new notes, still recallable as filters
    const legacy = await pman(["note", "add", "legacy kind", "--kind", "event", "--yes"], dir);
    expect(legacy.exitCode).toBe(2);
    expect(legacy.stderr).toContain("deprecated note kind: event");
    const gated = await pman(["note", "add", "legacy kind", "--kind", "flopping", "--yes"], dir);
    expect(gated.exitCode).toBe(2);
    expect(gated.stderr).toContain("Unknown note kind: flopping");
  });
});

describe("pman 0.1.1 QA regressions", () => {
  test("rm rejects repo+--project together (P0)", async () => {
    const dir = await makeRepo("rmguard");
    await pman(["init", "--yes"], dir);
    const second = await makeRepo("rmguard2");
    await pman(["init", "--project", "rmguard", "--yes"], second);
    const bad = await pman(["rm", "rmguard2", "--project", "rmguard", "--yes"], dir);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("not both");
    const list = JSON.parse((await pman(["ls", "--json"], dir)).stdout) as {
      projects: { name: string; repos: { name: string }[] }[];
    };
    const project = list.projects.find((p) => p.name === "rmguard")!;
    expect(project.repos).toHaveLength(2);
  });

  test("spec ls --documents --all aggregates every project; the gate takes --project, not --all (P1)", async () => {
    const a = await makeRepo("specalla");
    await mkdir(join(a, "docs"), { recursive: true });
    await writeFile(join(a, "docs", "a.md"), "# Spec A\n", "utf8");
    await pman(["init", "--yes"], a);
    await pman(["spec", "add", "docs/a.md"], a);
    const b = await makeRepo("specallb");
    await mkdir(join(b, "docs"), { recursive: true });
    await writeFile(join(b, "docs", "b.md"), "# Spec B\n", "utf8");
    await pman(["init", "--project", "specalla", "--yes"], b);
    await pman(["spec", "add", "docs/b.md"], b);

    const all = JSON.parse((await pman(["spec", "ls", "--documents", "--all", "--json"], b)).stdout) as {
      summary: { count: number };
    };
    expect(all.summary.count).toBe(2);

    // --all is for registered documents; the gate scopes to one worktree or one project
    const rejected = await pman(["spec", "check", "--all", "--ci"], b);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("--all applies to registered documents only");
    const project = JSON.parse((await pman(["spec", "check", "--project", "specalla", "--json"], b)).stdout) as {
      command: string;
      scope: { project: string; repos: string[] };
    };
    expect(project.command).toBe("spec-check");
    expect(project.scope.project).toBe("specalla");
    expect([...project.scope.repos].sort()).toEqual(["specalla", "specallb"]);
  });

  test("--all + --project conflict, invalid --since, version/help aliases", async () => {
    const dir = await makeRepo("conflict");
    const conflict = await pman(["recall", "--all", "--project", "whatever"], dir);
    expect(conflict.exitCode).toBe(2);
    expect(conflict.stderr).toContain("not both");
    const since = await pman(["recall", "--since", "notadate"], dir);
    expect(since.exitCode).toBe(2);
    expect(since.stderr).toContain("Invalid --since");
    const version = await pman(["version"], dir);
    expect(version.exitCode).toBe(0);
    expect(version.stdout).toMatch(/^\d+\.\d+\.\d+/);
    const help = await pman(["help"], dir);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("Usage:");
  });

  test("init without --yes outside a terminal refuses (P3)", async () => {
    const dir = await makeRepo("strictinit");
    const result = await pman(["init"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--yes");
    const list = await pman(["ls", "--json"], dir);
    const report = JSON.parse(list.stdout) as { projects: { name: string }[] };
    expect(report.projects.map((p) => p.name)).not.toContain("strictinit");
  });

  test("moving the only repo empties and removes the source project (P3)", async () => {
    const dir = await makeRepo("mover");
    await pman(["init", "--yes"], dir);
    await pman(["init", "--project", "mover2", "--yes"], dir);
    const list = JSON.parse((await pman(["ls", "--json"], dir)).stdout) as {
      projects: { name: string }[];
    };
    const names = list.projects.map((p) => p.name);
    expect(names).toContain("mover2");
    expect(names).not.toContain("mover");
  });

  test("spec add refuses a symlink escaping the repo (P3)", async () => {
    if (process.platform !== "win32") {
      const dir = await makeRepo("symspec");
      await pman(["init", "--yes"], dir);
      const outside = join(work, "outside-secret.md");
      await writeFile(outside, "# Outside\n", "utf8");
      await symlink(outside, join(dir, "link.md"));
      const result = await pman(["spec", "add", "link.md"], dir);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("symlink refused");
    }
  });

  test("update --project ghost exits 2 (P3)", async () => {
    const dir = await makeRepo("upghost");
    await pman(["init", "--yes"], dir);
    const result = await pman(["update", "--project", "ghost"], dir);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Unknown project: ghost");
  });

  test("CJK substring recall works (P2)", async () => {
    const dir = await makeRepo("cjkrepo");
    await pman(["init", "--yes"], dir);
    await pman(["n", "決定:使用 SQLite 作為儲存層"], dir);
    const hit = await pman(["recall", "儲存"], dir);
    expect(hit.exitCode).toBe(0);
    expect(hit.stdout).toContain("SQLite");
    const miss = await pman(["recall", "不存在嘅字"], dir);
    expect(miss.stdout).toContain("0 note(s)");
  });
});

describe("pman 0.1.2 regressions", () => {
  test("rm keeps projects with recorded state; drops empty shells (round 2 QA)", async () => {
    const dir = await makeRepo("rmkeep");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "reason to stay"], dir);
    const removed = await pman(["rm", "rmkeep", "--yes"], dir);
    expect(removed.exitCode).toBe(0);
    const list = JSON.parse((await pman(["ls", "--json"], dir)).stdout) as {
      projects: { name: string; repos: unknown[] }[];
    };
    expect(list.projects.map((p) => p.name)).toContain("rmkeep");

    const shell = await makeRepo("rmshell");
    await pman(["init", "--yes"], shell);
    const dropped = await pman(["rm", "rmshell", "--yes"], shell);
    expect(dropped.exitCode).toBe(0);
    expect(dropped.stderr).toContain("had nothing left");
    const after = JSON.parse((await pman(["ls", "--json"], shell)).stdout) as {
      projects: { name: string }[];
    };
    expect(after.projects.map((p) => p.name)).not.toContain("rmshell");
  });
});

describe("pman 0.2.1 regressions: project deletion is total", () => {
  test("rm --project removes the project's notes/tasks/specs/rules with it", async () => {
    const dir = await makeRepo("fullwipe");
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "s.md"), "# S\n", "utf8");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "note in fullwipe"], dir);
    await pman(["todo", "add", "task in fullwipe"], dir);
    await pman(["spec", "add", "docs/s.md"], dir);
    await pman(["rule", "add", "rule in fullwipe"], dir);

    const removed = await pman(["rm", "--project", "fullwipe", "--yes"], dir);
    expect(removed.exitCode).toBe(0);

    // nothing stays behind as invisible rows
    const recall = await pman(["recall", "--all"], dir);
    expect(recall.stdout).toContain("0 note(s)");
    const todos = await pman(["todo", "ls", "--all"], dir);
    expect(todos.stdout).not.toContain("task in fullwipe");
    const specs = JSON.parse((await pman(["spec", "ls", "--documents", "--all", "--json"], dir)).stdout) as {
      summary: { count: number };
    };
    expect(specs.summary.count).toBe(0);
    const rules = await pman(["rule", "ls", "--all"], dir);
    expect(rules.stdout).not.toContain("rule in fullwipe");
    const list = JSON.parse((await pman(["ls", "--json"], dir)).stdout) as {
      projects: { name: string }[];
    };
    expect(list.projects.map((p) => p.name)).not.toContain("fullwipe");
  });

  test("moving the last repo away keeps a source project that has recorded state", async () => {
    const dir = await makeRepo("keepsrc");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "stays with the project"], dir);
    await pman(["init", "--project", "movetarget", "--yes"], dir);

    const list = JSON.parse((await pman(["ls", "--json"], dir)).stdout) as {
      projects: { name: string }[];
    };
    const names = list.projects.map((p) => p.name);
    expect(names).toContain("movetarget");
    expect(names).toContain("keepsrc");
    const recall = await pman(["recall", "stays", "--project", "keepsrc"], dir);
    expect(recall.stdout).toContain("stays with the project");
  });
});

describe("pman v0.11: specs in the repo", () => {
  const PASSING = `# tokens

### R-001 Tokens are rotated
- Source: compliance (SOC2 CC6.1)
- Priority: P0
- Status: verified
- Owner: wilson
- Test: test/auth.test.ts

- Acceptance:
  - A token older than 7 days is rejected
`;

  // the example documented in docs/specs/v0.11-spec-gate.md
  const EXAMPLE = `# wasm-lab

### R-006 Performance budget
- Source: nfr (p95 latency under 200 ms)
- Priority: P1
- Status: accepted

- Acceptance:
  - The benchmark suite reports p95 under 200 ms on the reference machine

### R-007 Streamable HTTP transport
- Source: user
- Priority: P0
- Status: verified
- Owner: wilson
- Test: test/transport.test.ts

- Acceptance:
  - A POST to /mcp with an initialize request returns a JSON-RPC response
  - An unknown method returns a JSON-RPC error

### R-008 Module signing
- Source: compliance (internal release policy)
- Priority: P0
- Status: implemented
- Owner: wilson
- Test: test/signing.test.ts

Wasm modules are signed before they are published.

- Acceptance:
  - An unsigned module is rejected at load time
  - A module signed with a revoked key is rejected

### R-010 Release pipeline
- Source: user
- Priority: P0
- Status: accepted

- Acceptance:
  - Merging a release PR publishes the package with provenance
  - A failed publish leaves the previous version downloadable
`;

  interface ListedRequirement {
    id: string;
    priority: string;
    status: string;
    owner: string | null;
    source: string;
    acceptance: string[];
    evidence: { key: string; path: string; exists: boolean | null }[];
  }

  interface GateJson {
    command: string;
    verdict: "pass" | "fail";
    scope: { project: string | null; repos: string[] };
    findings: { level: string; kind: string; repo: string; requirement: string | null; detail: string }[];
    summary: { repos: number; requirements: number; p0: number; verified: number; blockers: number; warnings: number };
  }

  /** A git repo with an origin remote, a CI config and one evidence test file. */
  async function makeGateRepo(name: string): Promise<string> {
    const dir = await makeRepo(name);
    await execa("git", ["-C", dir, "remote", "add", "origin", `https://github.com/example/${name}.git`]);
    await mkdir(join(dir, "test"), { recursive: true });
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await writeFile(join(dir, "test", "auth.test.ts"), "test('rotates', () => {});\n", "utf8");
    await writeFile(join(dir, ".github", "workflows", "ci.yml"), "on: push\n", "utf8");
    return dir;
  }

  async function writeSpec(dir: string, text: string, file = "main.md"): Promise<void> {
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", file), text, "utf8");
  }

  async function commitAll(dir: string): Promise<void> {
    await execa("git", ["-C", dir, "add", "-A"]);
    await execa("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@t.dev", "commit", "-m", "specs"], {
      env: { ...process.env, ...FIXED_DATE_ENV },
    });
  }

  test("the documented example parses into four requirements; BOM and CRLF parse the same", async () => {
    const dir = await makeGateRepo("example");
    await writeSpec(dir, EXAMPLE);
    const first = await pman(["spec", "ls", "--json"], dir);
    expect(first.exitCode).toBe(0);
    const report = JSON.parse(first.stdout) as {
      command: string;
      requirements: ListedRequirement[];
      errors: unknown[];
      summary: { count: number; p0: number };
    };
    expect(report.command).toBe("spec-requirements");
    // P0 first, then by ID
    expect(report.requirements.map((requirement) => requirement.id)).toEqual(["R-007", "R-008", "R-010", "R-006"]);
    expect(report.requirements[0]).toMatchObject({
      priority: "P0",
      status: "verified",
      owner: "wilson",
      source: "user",
      acceptance: [
        "A POST to /mcp with an initialize request returns a JSON-RPC response",
        "An unknown method returns a JSON-RPC error",
      ],
    });
    expect(report.requirements[0]!.evidence).toEqual([{ key: "test", path: "test/transport.test.ts", exists: false }]);
    expect(report.requirements[3]).toMatchObject({
      id: "R-006",
      priority: "P1",
      status: "accepted",
      owner: null,
      source: "nfr (p95 latency under 200 ms)",
    });
    expect(report.errors).toEqual([]);
    expect(report.summary).toEqual({ count: 4, p0: 3 });

    await writeSpec(dir, `\uFEFF${EXAMPLE.replace(/\n/g, "\r\n")}`);
    const second = await pman(["spec", "ls", "--json"], dir);
    expect(second.stdout).toBe(first.stdout);
  });

  test("an ID-like heading without fields is prose; a fenced block is skipped; an unknown key is prose", async () => {
    const dir = await makeGateRepo("prose");
    await writeSpec(
      dir,
      [
        "# Decisions",
        "",
        "## ADR-001 Use SQLite",
        "",
        "Chosen for zero-config setup.",
        "",
        "- Why: no server to run",
        "",
        "### R-001 Real requirement",
        "- Source: user",
        "- Priority: P2",
        "- Status: accepted",
        "- Note: an unknown key is prose, not an error",
        "",
        "- Acceptance:",
        "  - It works",
        "",
        "```markdown",
        "### R-999 Only an example",
        "- Source: user",
        "```",
        "",
      ].join("\n"),
    );
    const report = JSON.parse((await pman(["spec", "ls", "--json"], dir)).stdout) as {
      requirements: ListedRequirement[];
      errors: unknown[];
    };
    expect(report.requirements.map((requirement) => requirement.id)).toEqual(["R-001"]);
    expect(report.errors).toEqual([]);
  });

  test("contract errors carry path:line and the accepted values; --ci fails, report mode exits 0", async () => {
    const dir = await makeGateRepo("contract");
    await writeSpec(
      dir,
      [
        "# broken",
        "",
        "### R-001 Missing fields",
        "- Source: wish",
        "- Prioriy: P0",
        "- Acceptance: see the wiki",
        "",
        "### R-002 Repeats",
        "- Source: user",
        "- Priority: P9",
        "- Status: accepted",
        "- Status: verified",
        "- Test: ../outside/x.test.ts",
        "",
        "### R-002 Duplicate",
        "- Source: user",
        "- Priority: P1",
        "- Status: accepted",
        "- Owner: wilson",
        "- Acceptance:",
        "  - x",
        "",
      ].join("\n"),
    );
    const report = await pman(["spec", "check"], dir);
    expect(report.exitCode).toBe(0);
    expect(report.stderr).toBe("");
    expect(report.stdout).toContain("docs/specs/main.md:3: R-001: missing required field Priority, Status");
    expect(report.stdout).toContain('(unrecognized key-like bullet line 5: "- Prioriy: P0")');
    expect(report.stdout).toContain('docs/specs/main.md:4: R-001: bad Source "wish" (expected one of: user, incident, compliance, nfr)');
    expect(report.stdout).toContain('docs/specs/main.md:6: R-001: Acceptance takes nested list items, not "see the wiki"');
    expect(report.stdout).toContain('docs/specs/main.md:10: R-002: bad Priority "P9" (expected one of: P0, P1, P2)');
    expect(report.stdout).toContain("docs/specs/main.md:12: R-002: Status appears more than once");
    expect(report.stdout).toContain("docs/specs/main.md:13: R-002: evidence path outside the repo: ../outside/x.test.ts");
    expect(report.stdout).toContain("docs/specs/main.md:15: R-002: duplicate ID (first defined at docs/specs/main.md:8)");

    const gate = await pman(["spec", "check", "--ci", "--json"], dir);
    expect(gate.exitCode).toBe(2);
    const json = JSON.parse(gate.stdout) as GateJson;
    expect(json.verdict).toBe("fail");
    const contract = json.findings.filter((finding) => finding.kind === "contract");
    expect(contract.length).toBeGreaterThanOrEqual(8);
    expect(contract.every((finding) => finding.level === "block" && finding.requirement === null)).toBe(true);
    expect(contract.every((finding) => /^docs\/specs\/main\.md:\d+: R-00\d: /.test(finding.detail))).toBe(true);
  });

  test("--ci passes only when every P0 is verified with evidence that exists", async () => {
    const dir = await makeGateRepo("gate");
    await writeSpec(dir, PASSING);
    await commitAll(dir);
    const pass = await pman(["spec", "check", "--ci"], dir);
    expect(pass.exitCode).toBe(0);
    expect(pass.stdout.trimEnd()).toBe("gate  spec check  (1 repo: gate; 1 requirement, 1 P0)\nON TRACK: 0 blocker(s), 0 warning(s)");

    await writeSpec(dir, PASSING.replace("Status: verified", "Status: implemented"));
    const open = await pman(["spec", "check", "--ci"], dir);
    expect(open.exitCode).toBe(2);
    expect(open.stdout).toMatch(/BLOCK\s+p0-open\s+R-001 Tokens are rotated\s+P0 implemented/);

    await writeSpec(dir, PASSING.replace("Test: test/auth.test.ts", "Manual: checked by hand"));
    const manual = await pman(["spec", "check", "--ci"], dir);
    expect(manual.exitCode).toBe(2);
    expect(manual.stdout).toContain("P0 verified, Manual evidence only");

    await writeSpec(dir, PASSING.replace("test/auth.test.ts", "test/gone.test.ts"));
    const gone = await pman(["spec", "check", "--ci"], dir);
    expect(gone.exitCode).toBe(2);
    expect(gone.stdout).toContain("P0 verified, test/gone.test.ts not found");

    // report mode prints the same findings and exits 0
    const report = await pman(["spec", "check"], dir);
    expect(report.exitCode).toBe(0);
    expect(report.stdout).toBe(gone.stdout);
  });

  test("an empty set and a missing origin fail closed under --ci", async () => {
    const dir = await makeGateRepo("emptyset");
    const empty = await pman(["spec", "check", "--ci"], dir);
    expect(empty.exitCode).toBe(2);
    expect(empty.stdout).toMatch(/BLOCK\s+empty\s+emptyset\s+no requirement in scope/);

    await writeSpec(dir, "# Only prose\n\nNo requirements here.\n");
    const prose = await pman(["spec", "check", "--ci"], dir);
    expect(prose.exitCode).toBe(2);
    expect(prose.stdout).toContain("no requirement in scope");

    await writeSpec(dir, PASSING);
    await execa("git", ["-C", dir, "remote", "remove", "origin"]);
    const noRemote = await pman(["spec", "check", "--ci"], dir);
    expect(noRemote.exitCode).toBe(2);
    expect(noRemote.stdout).toMatch(/BLOCK\s+no-remote\s+emptyset\s+no origin remote/);
  });

  test("the verdict does not depend on the registry", async () => {
    const dir = await makeGateRepo("registry-free");
    await writeSpec(dir, PASSING);
    const unregistered = await pman(["spec", "check", "--json", "--ci"], dir);
    expect(unregistered.exitCode).toBe(0);
    // the gate never opened the registry: nothing was created
    await expect(access(join(home, "pman.db"))).rejects.toThrow();

    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "Some decision"], dir);
    await pman(["todo", "add", "R-001 check rotation"], dir);
    const registered = await pman(["spec", "check", "--json", "--ci"], dir);
    expect(registered.exitCode).toBe(0);
    expect(registered.stdout).toBe(unregistered.stdout);
  });

  test("not a git repository, --all, and misplaced --documents are usage errors", async () => {
    const plain = join(work, "plain");
    await mkdir(plain);
    const outside = await pman(["spec", "check"], plain);
    expect(outside.exitCode).toBe(2);
    expect(outside.stderr).toContain("Not a git repository");
    expect(outside.stdout).toBe("");

    const dir = await makeGateRepo("flags");
    const all = await pman(["spec", "check", "--all"], dir);
    expect(all.exitCode).toBe(2);
    expect(all.stderr).toContain("--all applies to registered documents only");
    const misplaced = await pman(["spec", "check", "--documents"], dir);
    expect(misplaced.exitCode).toBe(2);
    expect(misplaced.stderr).toContain("--documents applies to");
    const unknown = await pman(["spec", "rename"], dir);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("expected: add, ls, show, check, update, rm");
  });

  test("spec show prints body, evidence and the open tasks that mention the ID", async () => {
    const dir = await makeGateRepo("showme");
    await writeSpec(dir, PASSING);
    await pman(["init", "--yes"], dir);
    await pman(["todo", "add", "R-001 double-check rotation"], dir);
    await pman(["todo", "add", "Unrelated task"], dir);

    const shown = await pman(["spec", "show", "R-001"], dir);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain("R-001 Tokens are rotated  (docs/specs/main.md:3)");
    expect(shown.stdout).toContain("Priority: P0  Status: verified  Owner: wilson  Source: compliance (SOC2 CC6.1)");
    expect(shown.stdout).toContain("- Acceptance:\n  - A token older than 7 days is rejected");
    expect(shown.stdout).toContain("test: test/auth.test.ts  (found)");
    expect(shown.stdout).toContain('Tasks mentioning R-001: #1 "R-001 double-check rotation" [todo]');

    const json = JSON.parse((await pman(["spec", "show", "R-001", "--json"], dir)).stdout) as {
      command: string;
      tasks: { id: number; title: string }[];
    };
    expect(json.command).toBe("spec-show");
    expect(json.tasks.map((task) => task.id)).toEqual([1]);

    const missing = await pman(["spec", "show", "R-999"], dir);
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("No requirement R-999");
  });

  test("spec ls [query] matches ID, title and source", async () => {
    const dir = await makeGateRepo("query");
    await writeSpec(dir, EXAMPLE);
    const bySource = await pman(["spec", "ls", "compliance"], dir);
    expect(bySource.stdout).toMatch(/R-008\s+P0\s+implemented\s+Module signing/);
    expect(bySource.stdout).not.toContain("Streamable");
    const byTitle = await pman(["spec", "ls", "performance"], dir);
    expect(byTitle.stdout).toContain("R-006");
    expect(byTitle.stdout).not.toContain("R-007");
    const none = await pman(["spec", "ls", "nothing-matches"], dir);
    expect(none.exitCode).toBe(0);
    expect(none.stdout).toContain("No requirements for query.");
  });

  test("brief prints the Spec check section: blockers first, next fixes, no-task hints", async () => {
    const dir = await makeGateRepo("briefgate");
    await writeSpec(
      dir,
      PASSING.replace("Status: verified", "Status: implemented") +
        "\n### R-002 Sessions expire\n- Source: user\n- Priority: P0\n- Status: accepted\n\n- Acceptance:\n  - Sessions end after 30 minutes\n",
    );
    await pman(["init", "--yes"], dir);
    await pman(["todo", "add", "R-001 verify rotation"], dir);

    const text = await pman(["brief"], dir);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("## Spec check (2 blockers, 1 warning; 2 requirements, 2 P0)");
    // R-001 has an open task that mentions it; R-002 has neither owner nor task
    expect(text.stdout).toMatch(/BLOCK\s+p0-open\s+R-001 Tokens are rotated\s+P0 implemented\r?\n/);
    expect(text.stdout).toMatch(/BLOCK\s+p0-open\s+R-002 Sessions expire\s+P0 accepted, no owner, no task/);
    expect(text.stdout).toContain("next:  verify R-001\n  next:  start R-002\n  next:  commit 3 file(s)");
    expect(text.stdout).toContain("## Registered documents: none registered");
    expect(text.stdout).not.toContain("## Specs");

    const json = JSON.parse((await pman(["brief", "--json"], dir)).stdout) as {
      specs: { total: number };
      specCheck: {
        blockers: { kind: string; requirement: string; detail: string }[];
        next: string[];
        titles: Record<string, string>;
        summary: { requirements: number; p0: number; verified: number };
      };
    };
    expect(json.specs.total).toBe(0);
    expect(json.specCheck.blockers.map((finding) => finding.requirement)).toEqual(["R-001", "R-002"]);
    expect(json.specCheck.blockers[1]!.detail).toBe("P0 accepted, no owner, no task");
    expect(json.specCheck.next).toEqual(["verify R-001", "start R-002", "commit 3 file(s)"]);
    expect(json.specCheck.titles["R-002"]).toBe("Sessions expire");
    expect(json.specCheck.summary).toEqual({ requirements: 2, p0: 2, verified: 0 });
  });

  test("ls --attention splits blockers from warnings and reports no-remote and spec blockers", async () => {
    const dir = await makeGateRepo("attention");
    await writeSpec(dir, PASSING.replace("Status: verified", "Status: implemented"));
    await execa("git", ["-C", dir, "remote", "remove", "origin"]);
    await pman(["init", "--yes"], dir);
    await writeFile(join(dir, "docs", "design.md"), "# Design\n", "utf8");
    await pman(["spec", "add", "docs/design.md"], dir);
    await writeFile(join(dir, "docs", "design.md"), "# Design v2\n", "utf8");

    const result = await pman(["ls", "--attention", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      findings: { level: string; kind: string; detail: string }[];
      summary: { blockers: number; warnings: number };
    };
    const byKind = Object.fromEntries(report.findings.map((finding) => [finding.kind, finding]));
    expect(byKind["blockers"]).toMatchObject({ level: "block", detail: "1 blocker(s): R-001" });
    expect(byKind["no-remote"]).toMatchObject({ level: "block" });
    expect(byKind["drift"]).toMatchObject({ level: "warn" });
    expect(byKind["dirty"]).toMatchObject({ level: "warn" });
    // the fixture's only commit is dated 2026-01-15, so the repo is stale as well
    expect(byKind["stale"]).toMatchObject({ level: "warn" });
    expect(report.summary).toMatchObject({ blockers: 2, warnings: 3 });

    const text = await pman(["ls", "--attention"], dir);
    expect(text.stdout).toContain("Blockers (2):");
    expect(text.stdout).toContain("Warnings (3):");
    // blockers print before warnings
    expect(text.stdout.indexOf("[blockers]")).toBeLessThan(text.stdout.indexOf("[drift]"));
  });

  test("--project scopes the gate to every registered repo of the project", async () => {
    const first = await makeGateRepo("proj-a");
    await writeSpec(first, PASSING);
    await pman(["init", "--yes"], first);
    const second = await makeGateRepo("proj-b");
    await writeSpec(second, PASSING.replace("R-001", "SEC-001"));
    await pman(["init", "--project", "proj-a", "--yes"], second);

    const report = JSON.parse((await pman(["spec", "check", "--project", "proj-a", "--json"], first)).stdout) as GateJson;
    expect(report.scope.project).toBe("proj-a");
    expect([...report.scope.repos].sort()).toEqual(["proj-a", "proj-b"]);
    expect(report.summary.repos).toBe(2);
    expect(report.summary.requirements).toBe(2);
    expect(report.verdict).toBe("pass");

    // a cross-repo duplicate ID is a contract error
    await writeSpec(second, PASSING.replace("SEC-001", "R-001"));
    const duplicate = JSON.parse((await pman(["spec", "check", "--project", "proj-a", "--json"], first)).stdout) as GateJson;
    expect(duplicate.findings.some((finding) => finding.kind === "contract" && finding.detail.includes("duplicate ID"))).toBe(true);

    await rm(second, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    const gone = JSON.parse((await pman(["spec", "check", "--project", "proj-a", "--json"], first)).stdout) as GateJson;
    expect(gone.findings.filter((finding) => finding.kind === "repo-missing")).toHaveLength(1);
    expect(gone.verdict).toBe("fail");
  });
});
