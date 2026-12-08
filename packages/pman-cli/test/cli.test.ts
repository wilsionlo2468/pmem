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

  test("show prints full project detail but warns deprecation; unknown project exits 2", async () => {
    const dir = await makeRepo("shown");
    await pman(["init", "--project", "detail", "--description", "shown project", "--yes"], dir);
    const result = await pman(["show", "detail"], dir);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("Deprecation");
    expect(result.stderr).toContain("pman brief --project");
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

  test("recall without query lists recent notes newest first; filters narrow results", async () => {
    const dir = await makeRepo("notebook");
    await pman(["init", "--yes"], dir);
    await pman(["note", "add", "Decision one about caching", "--kind", "decision"], dir);
    await pman(["note", "add", "An event about releases", "--kind", "event"], dir);

    const recent = await pman(["recall"], dir);
    expect(recent.exitCode).toBe(0);
    expect(recent.stdout).toContain("2 note(s)");
    expect(recent.stdout.indexOf("releases")).toBeLessThan(recent.stdout.indexOf("caching"));

    const onlyDecisions = await pman(["recall", "--kind", "decision"], dir);
    expect(onlyDecisions.stdout).toContain("caching");
    expect(onlyDecisions.stdout).not.toContain("releases");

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

  test("spec add registers with heading title, ls reports ok, check passes", async () => {
    const dir = await makeSpecRepo("specok");
    const added = await pman(["spec", "add", "docs/spec.md"], dir);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("Registered spec #1: docs/spec.md");

    const list = await pman(["spec", "ls"], dir);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("[ok]");
    expect(list.stdout).toContain("Auth Spec");

    const check = await pman(["spec", "check"], dir);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("Summary: 1 ok, 0 changed, 0 missing");
  });

  test("spec check --ci exits 2 on content drift and --json reports it", async () => {
    const dir = await makeSpecRepo("drift");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await writeFile(join(dir, "docs", "spec.md"), "# Auth Spec\n\nRotated daily now.\n", "utf8");

    const report = await pman(["spec", "check"], dir);
    expect(report.exitCode).toBe(0);
    expect(report.stdout).toContain("[changed]");

    const gate = await pman(["spec", "check", "--ci"], dir);
    expect(gate.exitCode).toBe(2);
    expect(gate.stdout).toContain("[changed]");

    const json = JSON.parse((await pman(["spec", "check", "--ci", "--json"], dir)).stdout) as {
      schemaVersion: number;
      command: string;
      results: { status: string }[];
      summary: { ok: number; changed: number };
    };
    expect(json.schemaVersion).toBe(1);
    expect(json.command).toBe("spec-check");
    expect(json.results[0]!.status).toBe("changed");
    expect(json.summary).toEqual({ total: 1, ok: 0, changed: 1, missing: 0 });
  });

  test("spec update re-baselines after an intentional edit", async () => {
    const dir = await makeSpecRepo("rebase");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await writeFile(join(dir, "docs", "spec.md"), "# Auth Spec v2\n", "utf8");
    const updated = await pman(["spec", "update", "1"], dir);
    expect(updated.exitCode).toBe(0);
    expect(updated.stdout).toContain("Re-baselined spec #1");
    const gate = await pman(["spec", "check", "--ci"], dir);
    expect(gate.exitCode).toBe(0);
    expect(gate.stdout).toContain("Summary: 1 ok, 0 changed, 0 missing");
  });

  test("spec ls flags missing files and reports missing under --ci", async () => {
    const dir = await makeSpecRepo("vanished");
    await pman(["spec", "add", "docs/spec.md"], dir);
    await rm(join(dir, "docs", "spec.md"));
    const check = await pman(["spec", "check", "--ci"], dir);
    expect(check.exitCode).toBe(2);
    expect(check.stdout).toContain("[missing]");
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
    const list = await pman(["spec", "ls"], dir);
    expect(list.stdout).toContain("No specs registered");
  });
});

describe("pman stack", () => {
  test("reports manifests, frameworks and package managers; aggregates across repos", async () => {
    const nodeDir = await makeRepo("nodeapp");
    await writeFile(
      join(nodeDir, "package.json"),
      JSON.stringify({ name: "nodeapp", version: "1.0.0", dependencies: { react: "^18.0.0" }, devDependencies: { typescript: "^5.0.0" } }),
      "utf8",
    );
    await writeFile(join(nodeDir, "package-lock.json"), "{}", "utf8");
    await pman(["init", "--yes"], nodeDir);

    const stack = await pman(["stack"], nodeDir);
    expect(stack.exitCode).toBe(0);
    expect(stack.stdout).toContain("languages: node");
    expect(stack.stdout).toContain("pm: npm");
    expect(stack.stdout).toContain("frameworks: react, typescript");

    const goDir = await makeRepo("gosvc");
    await writeFile(join(goDir, "go.mod"), "module example.com/gosvc\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n)\n", "utf8");
    await writeFile(join(goDir, "go.sum"), "", "utf8");
    await pman(["init", "--project", "nodeapp", "--yes"], goDir);

    const aggregate = await pman(["stack"], nodeDir);
    expect(aggregate.stdout).toContain("Overview: languages go, node | frameworks gin, react, typescript");
  });

  test("stack --json carries schemaVersion and summary; repo without manifests is reported", async () => {
    const dir = await makeRepo("bare");
    await pman(["init", "--yes"], dir);
    const result = await pman(["stack", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      repos: { repo: string; missing: boolean; manifests: unknown[] }[];
      summary: { repoCount: number };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("stack");
    expect(report.repos[0]!.repo).toBe("bare");
    expect(report.repos[0]!.manifests).toHaveLength(0);
    expect(report.summary.repoCount).toBe(1);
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
    await pman(["note", "add", "Shipped v0.4", "--kind", "event", "--source", "agent"], dir);
    return dir;
  }

  test("renders decisions first, spec drift status, stack and write-back contract", async () => {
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
    expect(first.stdout).toContain("frameworks react");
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
      await pman(["note", "add", `Filler note ${i}`, "--kind", "say", "--source", "cli"], dir);
    }
    const result = await pman(["brief", "--json", "--limit", "3"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      project: { name: string; startDate: string };
      repos: { name: string; missing: boolean }[];
      specs: { total: number; ok: number; entries: { status: string }[] };
      stack: { languages: string[]; frameworks: string[] };
      notes: { id: number; kind: string }[];
      writeBack: string[];
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("brief");
    expect(report.project.name).toBe("briefjson");
    expect(report.repos).toHaveLength(1);
    expect(report.repos[0]!.missing).toBe(false);
    expect(report.specs).toMatchObject({ total: 1, ok: 1 });
    expect(report.stack.frameworks).toContain("react");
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

describe("pman ui", () => {
  async function startServer(dir: string): Promise<{ child: ReturnType<typeof execa>; url: string }> {
    const child = execa("node", [cliPath, "ui", "--port", "0", "--no-open"], {
      cwd: dir,
      reject: false,
      env: { ...process.env, PMAN_HOME: home },
    });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    const deadline = Date.now() + 15000;
    for (;;) {
      const match = out.match(/serving (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) return { child, url: match[1]! };
      if (Date.now() > deadline) throw new Error(`ui server did not start: ${out} ${child.stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  test("serves dashboard html and read-only JSON APIs", async () => {
    const dir = await makeRepo("uirepo");
    await mkdir(join(dir, "docs", "specs"), { recursive: true });
    await writeFile(join(dir, "docs", "specs", "main.md"), "# UI Spec\n\nContent.\n", "utf8");
    await pman(["init", "--yes"], dir);
    await pman(["spec", "add", "docs/specs/main.md"], dir);
    await pman(["note", "add", "Dashboard is read-only", "--kind", "decision", "--source", "human"], dir);

    const { child, url } = await startServer(dir);
    try {
      const page = await fetch(`${url}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("pman - project dashboard");

      const projects = (await (await fetch(`${url}/api/projects`)).json()) as {
        schemaVersion: number;
        projects: { name: string }[];
      };
      expect(projects.schemaVersion).toBe(1);
      expect(projects.projects.map((p) => p.name)).toContain("uirepo");

      const brief = (await (await fetch(`${url}/api/brief?project=uirepo`)).json()) as {
        schemaVersion: number;
        specs: { total: number };
        notes: { kind: string }[];
      };
      expect(brief.schemaVersion).toBe(1);
      expect(brief.specs.total).toBe(1);
      expect(brief.notes[0]!.kind).toBe("decision");

      const notes = (await (await fetch(`${url}/api/notes?project=uirepo&kind=decision`)).json()) as {
        schemaVersion: number;
        notes: { kind: string; text: string }[];
      };
      expect(notes.notes).toHaveLength(1);
      expect(notes.notes[0]!.text).toContain("read-only");

      const filtered = (await (await fetch(`${url}/api/notes?project=uirepo&kind=fact`)).json()) as {
        notes: unknown[];
      };
      expect(filtered.notes).toHaveLength(0);

      expect((await fetch(`${url}/api/brief?project=ghost`)).status).toBe(404);
      expect((await fetch(`${url}/api/nope`)).status).toBe(404);

      // read-only: mutations are rejected
      const post = await fetch(`${url}/api/projects`, { method: "POST" });
      expect(post.status).toBe(405);
      const body = (await post.json()) as { error: string };
      expect(body.error).toContain("read-only");
    } finally {
      child.kill();
    }
  });

  test("invalid port fails with exit 2", async () => {
    const result = await pman(["ui", "--port", "99999"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Invalid --port");
  });
});

describe("pman todo + board (v0.6)", () => {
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

  test("board renders side-by-side columns and json columns", async () => {
    const dir = await makeTaskRepo("boardrepo");
    await pman(["todo", "add", "Plan release"], dir);
    await pman(["todo", "add", "Code review", "--priority", "high"], dir);
    await pman(["todo", "mv", "1", "doing"], dir);
    const board = await pman(["board"], dir);
    expect(board.exitCode).toBe(0);
    expect(board.stdout).toContain("Board for project boardrepo");
    expect(board.stdout).toContain("backlog (0)");
    expect(board.stdout).toContain("todo (1)");
    expect(board.stdout).toContain("doing (1)");
    expect(board.stdout).toContain("#2 Code review [high]");
    const json = JSON.parse((await pman(["board", "--json"], dir)).stdout) as {
      schemaVersion: number;
      columns: { status: string; count: number }[];
      summary: { total: number };
    };
    expect(json.schemaVersion).toBe(1);
    expect(json.columns.map((column) => column.status)).toEqual(["backlog", "todo", "doing", "done"]);
    expect(json.summary.total).toBe(2);
  });

  test("bare todo / board: non-TTY falls back to usage error; board stays static", async () => {
    const dir = await makeTaskRepo("tasktty");
    const bare = await pman(["todo"], dir);
    expect(bare.exitCode).toBe(2);
    expect(bare.stderr).toContain("Missing todo subcommand");
    const board = await pman(["board"], dir);
    expect(board.exitCode).toBe(0);
    expect(board.stdout).toContain("Board for project tasktty");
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

  test("insight dedupes nested registrations of the same worktree", async () => {
    const dir = await makeRepo("outerproj");
    await pman(["init", "--yes"], dir);
    const inner = join(dir, "sub");
    await mkdir(inner, { recursive: true });
    await pman(["init", "--project", "innerproj", "--yes"], inner);
    await writeFile(join(dir, "dirty.txt"), "uncommitted\n", "utf8");

    const result = await pman(["insight", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      findings: { kind: string; project: string; target: string }[];
    };
    const dirty = report.findings.filter((finding) => finding.kind === "dirty");
    // the shared worktree is reported once, not once per nested registration
    expect(dirty).toHaveLength(1);
    expect(report.findings.filter((finding) => finding.kind === "dirty" && finding.project === "outerproj")).toHaveLength(0);
  });
});

describe("pman v0.9: ls live status, insight, quick capture", () => {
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

  test("insight reports drift, dirty worktree, stale and stuck findings", async () => {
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

    const result = await pman(["insight", "--json"], dir);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      findings: { kind: string; project: string; detail: string }[];
      summary: { projects: number };
    };
    const kinds = report.findings.map((finding) => finding.kind);
    expect(kinds).toContain("drift");
    expect(kinds).toContain("dirty");
    expect(kinds).toContain("stale");
    expect(kinds).toContain("stuck");
    expect(report.summary.projects).toBeGreaterThanOrEqual(1);

    const text = await pman(["insight"], dir);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("Needs attention");
    expect(text.stdout).toContain("[stuck]");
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

  test("spec ls/check --all aggregates every project (P1)", async () => {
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

    const all = JSON.parse((await pman(["spec", "ls", "--all", "--json"], b)).stdout) as {
      summary: { count: number };
    };
    expect(all.summary.count).toBe(2);
    const check = JSON.parse((await pman(["spec", "check", "--all", "--ci", "--json"], b)).stdout) as {
      results: { status: string }[];
      summary: { total: number };
    };
    expect(check.summary.total).toBe(2);
    expect(check.results.every((entry) => entry.status === "ok")).toBe(true);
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

  test("cargo and single-line go manifests parse (P2)", async () => {
    const dir = await makeRepo("rusty");
    await writeFile(
      join(dir, "Cargo.toml"),
      '[package]\nname = "rusty-app"\nversion = "0.3.0"\n\n[dependencies]\naxum = "0.7"\ntokio = { version = "1", features = ["full"] }\n\n[dev-dependencies]\ncargo-nextest = "0.9"\n',
      "utf8",
    );
    await pman(["init", "--yes"], dir);
    const stack = await pman(["stack", "--json"], dir);
    const report = JSON.parse(stack.stdout) as {
      repos: { manifests: { name?: string; version?: string; dependencies: string[] }[] }[];
    };
    const manifest = report.repos[0]!.manifests[0]!;
    expect(manifest.name).toBe("rusty-app");
    expect(manifest.version).toBe("0.3.0");
    expect(manifest.dependencies).toEqual(["axum", "tokio"]);

    const goDir = await makeRepo("gosingle");
    await writeFile(join(goDir, "go.mod"), "module example.com/gosingle\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.9.0\n", "utf8");
    await pman(["init", "--project", "rusty", "--yes"], goDir);
    const goStack = JSON.parse((await pman(["stack", "--json"], goDir)).stdout) as {
      summary: { frameworks: string[] };
    };
    expect(goStack.summary.frameworks).toContain("gin");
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
  test("todo add --links stores linked ids (round 2 QA)", async () => {
    const dir = await makeRepo("linksrepo");
    await pman(["init", "--yes"], dir);
    await pman(["todo", "add", "First"], dir);
    await pman(["todo", "add", "Second"], dir);
    const result = JSON.parse((await pman(["todo", "add", "Follow up", "--links", "1,2", "--json"], dir)).stdout) as {
      task: { id: number; links: string };
    };
    expect(result.task.links).toBe("1,2");
    const list = JSON.parse((await pman(["todo", "ls", "--json"], dir)).stdout) as {
      tasks: { id: number; links: string }[];
    };
    expect(list.tasks.find((task) => task.id === result.task.id)!.links).toBe("1,2");
    const listing = await pman(["todo", "ls"], dir);
    expect(listing.stdout).toContain("(links: 1,2)");
  });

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
