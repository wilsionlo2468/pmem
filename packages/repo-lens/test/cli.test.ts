import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const cliPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-lens-cli-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(...args: string[]) {
  return execa("node", [cliPath, ...args], { cwd: root, reject: false, env: { NO_COLOR: "1" } });
}

async function write(relPath: string, content: string): Promise<void> {
  const abs = join(root, relPath);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content);
}

describe("cli", () => {
  test("--help exits 0 and documents contracts and exit codes", async () => {
    const result = await run("--help");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Exit codes:");
    expect(result.stdout).toContain("env");
    expect(result.stdout).toContain("script");
  });

  test("--version exits 0 with a version string", async () => {
    const result = await run("--version");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("check without baseline exits 2 and explains on stderr", async () => {
    await write("README.md", "Needs SOME_SERVICE_URL.\n");
    const result = await run("check");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Baseline file not found");
    expect(result.stderr).toContain("update-baseline");
    expect(result.stdout).toBe("");
  });

  test("malformed baseline exits 2", async () => {
    await write(".repo-lens-baseline.json", "{ broken");
    const result = await run("check");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("malformed");
  });

  test("report --json carries schemaVersion and drift evidence", async () => {
    await write("docs/guide.md", "Set QUEUE_NAME and run `npm run worker`.\n");
    const result = await run("report", "--json");
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      drift: { kind: string; claim: string; evidence: { file: string; line: number }[] }[];
      summary: { driftCount: number };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("report");
    expect(report.drift.map((item) => `${item.kind}:${item.claim}`)).toEqual(["env:QUEUE_NAME", "script:worker"]);
    expect(report.drift[0]!.evidence[0]).toMatchObject({ file: "docs/guide.md", line: 1 });
    expect(report.summary.driftCount).toBe(2);
  });

  test("update-baseline then check passes with exit 0", async () => {
    await write("README.md", "Needs LEGACY_VAR.\n");
    const update = await run("update-baseline");
    expect(update.exitCode).toBe(0);
    expect(update.stdout).toContain("Baseline written");
    const check = await run("check");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("No new drift beyond baseline");
  });

  test("new doc claim beyond baseline fails with exit 1 and traces evidence", async () => {
    await write("README.md", "Needs LEGACY_VAR.\n");
    await run("update-baseline");
    await write("docs/new.md", "Now also set FRESH_BUCKET.\n");
    const check = await run("check");
    expect(check.exitCode).toBe(1);
    expect(check.stdout).toContain("1 new drift item(s) beyond baseline");
    expect(check.stdout).toContain("[env] FRESH_BUCKET");
    expect(check.stdout).toContain("docs/new.md:1:");
    expect(check.stdout).toContain("Now also set FRESH_BUCKET");
  });

  test("removing the claim or adding truth resolves drift", async () => {
    await write("README.md", "Set TEMP_TOKEN and run `npm run deploy`.\n");
    await write("package.json", '{"scripts":{"deploy":"vercel"}}\n');
    await run("update-baseline");
    await write("src/deploy.ts", "process.env.TEMP_TOKEN\n");
    const check = await run("check");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("1 resolved since baseline");
  });

  test("--ci output is deterministic across runs", async () => {
    await write("README.md", "Set OLD_VAR.\n");
    await run("update-baseline");
    await write("docs/extra.md", "Set NEW_VAR.\n");
    const first = await run("check", "--ci");
    const second = await run("check", "--ci");
    expect(first.exitCode).toBe(1);
    expect(first.stdout).toBe(second.stdout);
    expect(first.stderr).toBe("");
  });

  test("check --json carries passed/added/resolvedCount", async () => {
    await write("README.md", "Set BASE_ONLY.\n");
    await run("update-baseline");
    await write("docs/more.md", "Set EXTRA_ONLY.\n");
    const result = await run("check", "--json");
    expect(result.exitCode).toBe(1);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      passed: boolean;
      added: { claim: string }[];
      resolvedCount: number;
      baselineItemCount: number;
      currentItemCount: number;
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.passed).toBe(false);
    expect(report.added.map((item) => item.claim)).toEqual(["EXTRA_ONLY"]);
    expect(report.baselineItemCount).toBe(1);
    expect(report.currentItemCount).toBe(2);
  });

  test("update-baseline --dry-run previews without writing", async () => {
    await write("README.md", "Set PREVIEW_VAR.\n");
    const result = await run("update-baseline", "--dry-run");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Dry run");
    await expect(access(join(root, ".repo-lens-baseline.json"))).rejects.toThrow();
  });

  test("--kinds narrows the gate end-to-end", async () => {
    await write("README.md", "Set ONLY_VAR and run `npm run ghost`.\n");
    await run("update-baseline");
    const envOnly = await run("check", "--kinds", "env");
    expect(envOnly.exitCode).toBe(0);
  });

  test("unknown command, unknown option and bad kind exit 2", async () => {
    expect((await run("bogus")).exitCode).toBe(2);
    expect((await run("check", "--bogus")).exitCode).toBe(2);
    expect((await run("check", "--kinds", "routes")).exitCode).toBe(2);
  });

  test("--root scans another directory", async () => {
    await write("elsewhere.md", "Set OTHER_TREE_VAR.\n");
    const result = await run("report", "--json", "--root", root);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("OTHER_TREE_VAR");
  });
});
