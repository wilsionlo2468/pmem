import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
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
  test("--help exits 0 and documents exit codes", async () => {
    const result = await pman(["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Exit codes:");
    expect(result.stdout).toContain("--project");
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

  test("show prints full project detail; unknown project exits 2", async () => {
    const dir = await makeRepo("shown");
    await pman(["init", "--project", "detail", "--description", "shown project", "--yes"], dir);
    const result = await pman(["show", "detail"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project: detail");
    expect(result.stdout).toContain("Description: shown project");
    expect(result.stdout).toContain("Repos:");
    expect(result.stdout).toContain("registered:");

    const missing = await pman(["show", "nope"], dir);
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("Unknown project");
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
    expect(list.projects.map((project) => project.name).sort()).toEqual(["delta", "elsewhere"]);
    expect(list.projects.find((project) => project.name === "elsewhere")!.repos).toHaveLength(1);
    expect(list.projects.find((project) => project.name === "delta")!.repos).toHaveLength(0);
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
});
