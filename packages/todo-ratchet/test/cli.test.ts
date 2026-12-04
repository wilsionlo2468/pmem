import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const cliPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "todo-ratchet-cli-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(...args: string[]) {
  return execa("node", [cliPath, ...args], { cwd: root, reject: false, env: { NO_COLOR: "1" } });
}

describe("cli", () => {
  test("--help exits 0 and documents exit codes", async () => {
    const result = await run("--help");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Exit codes:");
    expect(result.stdout).toContain("--json");
  });

  test("--version exits 0 with a version string", async () => {
    const result = await run("--version");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("check without baseline exits 2 and explains on stderr", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: something\n");
    const result = await run("check");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Baseline file not found");
    expect(result.stderr).toContain("update-baseline");
    expect(result.stdout).toBe("");
  });

  test("malformed baseline exits 2", async () => {
    await writeFile(join(root, ".todo-baseline.json"), "{ broken");
    const result = await run("check");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("malformed");
  });

  test("scan --json reports schemaVersion and items, exit 0", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: find me\n// FIXME: fix me\n");
    const result = await run("scan", "--json");
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as { schemaVersion: number; command: string; items: unknown[]; summary: { itemCount: number } };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("scan");
    expect(report.items).toHaveLength(2);
    expect(report.summary.itemCount).toBe(2);
  });

  test("update-baseline then check passes with exit 0", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: pre-existing\n");
    const update = await run("update-baseline");
    expect(update.exitCode).toBe(0);
    expect(update.stdout).toContain("Baseline written");
    const check = await run("check");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("No new items beyond baseline");
  });

  test("check with baseline containing TODO text still passes (baseline excluded from scan)", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: pre-existing\n");
    await run("update-baseline");
    const raw = await readFile(join(root, ".todo-baseline.json"), "utf8");
    expect(raw).toContain("TODO"); // precondition: the stored text really contains the word
    const check = await run("check");
    expect(check.exitCode).toBe(0);
  });

  test("a new TODO beyond baseline fails with exit 1 and lists it", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: pre-existing\n");
    await run("update-baseline");
    await writeFile(join(root, "new.ts"), "// TODO: introduced by this PR\n");
    const check = await run("check");
    expect(check.exitCode).toBe(1);
    expect(check.stdout).toContain("1 new item(s) beyond baseline");
    expect(check.stdout).toContain("new.ts:1:4");
    expect(check.stdout).toContain("introduced by this PR");
  });

  test("resolving baseline items passes and reports resolved count", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: one\n");
    await writeFile(join(root, "b.ts"), "// TODO: two\n");
    await run("update-baseline");
    await rm0(join(root, "b.ts"));
    const check = await run("check");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("1 resolved since baseline");
  });

  test("--ci output is deterministic across runs", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: stable\n");
    await run("update-baseline");
    await writeFile(join(root, "new.ts"), "// TODO: fresh\n");
    const first = await run("check", "--ci");
    const second = await run("check", "--ci");
    expect(first.exitCode).toBe(1);
    expect(first.stdout).toBe(second.stdout);
    expect(first.stderr).toBe("");
  });

  test("check --json carries passed/added/resolvedCount", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: pre-existing\n");
    await run("update-baseline");
    await writeFile(join(root, "new.ts"), "// TODO: fresh\n");
    const result = await run("check", "--json");
    expect(result.exitCode).toBe(1);
    const report = JSON.parse(result.stdout) as {
      schemaVersion: number;
      command: string;
      passed: boolean;
      added: { file: string; line: number }[];
      resolvedCount: number;
      baselineItemCount: number;
      currentItemCount: number;
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("check");
    expect(report.passed).toBe(false);
    expect(report.added).toHaveLength(1);
    expect(report.added[0]).toMatchObject({ file: "new.ts", line: 1 });
    expect(report.baselineItemCount).toBe(1);
    expect(report.currentItemCount).toBe(2);
  });

  test("update-baseline --dry-run previews without writing", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: preview me\n");
    const result = await run("update-baseline", "--dry-run");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Dry run");
    await expect(access(join(root, ".todo-baseline.json"))).rejects.toThrow();
  });

  test("a custom non-hidden baseline file is excluded from the scan", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: pre-existing\n");
    const update = await run("update-baseline", "--baseline", "my-baseline.json");
    expect(update.exitCode).toBe(0);
    const check = await run("check", "--baseline", "my-baseline.json");
    expect(check.exitCode).toBe(0);
  });

  test("unknown command and unknown option exit 2", async () => {
    expect((await run("bogus")).exitCode).toBe(2);
    expect((await run("check", "--bogus")).exitCode).toBe(2);
  });

  test("--root scans another directory", async () => {
    await writeFile(join(root, "elsewhere.ts"), "// TODO: other tree\n");
    const result = await run("scan", "--json", "--root", root);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("elsewhere.ts");
  });

  test("--tags changes scanned tags", async () => {
    await writeFile(join(root, "a.ts"), "// HACK: hidden by default\n");
    const withDefault = await run("scan", "--json");
    const withHacks = await run("scan", "--json", "--tags", "HACK");
    expect((JSON.parse(withDefault.stdout) as { summary: { itemCount: number } }).summary.itemCount).toBe(0);
    expect((JSON.parse(withHacks.stdout) as { summary: { itemCount: number } }).summary.itemCount).toBe(1);
  });
});

async function rm0(path: string): Promise<void> {
  await rm(path);
}
