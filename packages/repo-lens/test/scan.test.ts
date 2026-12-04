import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { scanContracts } from "../src/scan.js";
import { claimId } from "../src/extract/types.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-lens-scan-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(relPath: string, content: string): Promise<void> {
  const abs = join(root, relPath);
  await mkdir(abs.slice(0, abs.lastIndexOf(join.sep)), { recursive: true });
  await writeFile(abs, content);
}

describe("env contracts", () => {
  test("claim in docs without code truth becomes drift with evidence", async () => {
    await write("docs/DEPLOYMENT.md", "Set REDIS_URL before starting the worker.\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(1);
    expect(result.drift[0]).toMatchObject({ kind: "env", claim: "REDIS_URL" });
    expect(result.drift[0]!.id).toBe(claimId("env", "REDIS_URL"));
    expect(result.drift[0]!.evidence[0]).toMatchObject({
      file: "docs/DEPLOYMENT.md",
      line: 1,
      column: 5,
    });
    expect(result.drift[0]!.evidence[0]!.excerpt).toContain("Set REDIS_URL");
  });

  test("claim backed by a code env read is not drift", async () => {
    await write("docs/DEPLOYMENT.md", "Set REDIS_URL.\n");
    await write("src/index.ts", "const url = process.env.REDIS_URL;\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
  });

  test("claim backed by bracket access, import.meta.env or Deno is not drift", async () => {
    await write("README.md", "Configure API_KEY, VITE_MODE and TLS_CERT.\n");
    await write("src/a.ts", 'const key = process.env["API_KEY"];\n');
    await write("src/b.ts", "const mode = import.meta.env.VITE_MODE;\n");
    await write("src/c.ts", 'const cert = Deno.env.get("TLS_CERT");\n');
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
  });

  test("keys in .env.example count as truth even though the file is hidden", async () => {
    await write("README.md", "Requires SMTP_HOST to send mail.\n");
    await write(".env.example", "# comment line\nSMTP_HOST=localhost\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
    expect(result.truth.env.has("SMTP_HOST")).toBe(true);
  });

  test("workflow secrets and vars count as truth (.github is scanned despite the dot)", async () => {
    await write("README.md", "CI injects DEPLOY_TOKEN automatically.\n");
    await write(".github/workflows/release.yml", "password: ${{ secrets.DEPLOY_TOKEN }}\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
    expect(result.truth.env.has("DEPLOY_TOKEN")).toBe(true);
  });

  test("prose acronyms without underscores are not env claims", async () => {
    await write("README.md", "Uses an URL via the HTTP API returning JSON.\n");
    const result = await scanContracts({ root });
    expect(result.claims).toHaveLength(0);
    expect(result.drift).toHaveLength(0);
  });

  test("identity ignores mention location: moving the claim keeps the id", async () => {
    await write("docs/a.md", "Needs CACHE_TTL set.\n");
    const before = await scanContracts({ root });
    await write("docs/b.md", "Needs CACHE_TTL set.\n");
    await rm(join(root, "docs", "a.md"));
    const after = await scanContracts({ root });
    expect(before.drift[0]!.id).toBe(after.drift[0]!.id);
  });

  test("adding the code read resolves existing drift", async () => {
    await write("README.md", "Requires MAIL_FROM.\n");
    const before = await scanContracts({ root });
    expect(before.drift).toHaveLength(1);
    await write("src/mail.ts", "process.env.MAIL_FROM\n");
    const after = await scanContracts({ root });
    expect(after.drift).toHaveLength(0);
  });
});

describe("script contracts", () => {
  test("npm run claim without the script is drift", async () => {
    await write("README.md", "Run `npm run build:worker` to compile.\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(1);
    expect(result.drift[0]).toMatchObject({ kind: "script", claim: "build:worker" });
  });

  test("claim matched by package.json script is not drift (any depth)", async () => {
    await write("README.md", "Run `npm run build:worker`.\n");
    await write("packages/worker/package.json", '{"scripts":{"build:worker":"esbuild"}}\n');
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
  });

  test("lifecycle invocations require the script to exist", async () => {
    await write("docs/CI.md", "The pipeline runs pnpm test and npm start.\n");
    await write("package.json", '{"scripts":{"test":"vitest"}}\n');
    const result = await scanContracts({ root });
    expect(result.drift.map((item) => item.claim)).toEqual(["start"]);
  });

  test("claims are case-sensitive against script names", async () => {
    await write("README.md", "Run `npm run Build`.\n");
    await write("package.json", '{"scripts":{"build":"tsc"}}\n');
    const result = await scanContracts({ root });
    expect(result.drift.map((item) => item.claim)).toEqual(["Build"]);
  });
});

describe("options", () => {
  test("--kinds filters the drift computation", async () => {
    await write("README.md", "Set DB_HOST and run `npm run migrate`.\n");
    const envOnly = await scanContracts({ root, kinds: ["env"] });
    expect(envOnly.drift.map((item) => item.claim)).toEqual(["DB_HOST"]);
    const all = await scanContracts({ root });
    expect(all.drift.map((item) => item.claim)).toEqual(["DB_HOST", "migrate"]);
  });

  test("results are deterministic: sorted claims, sorted drift, sorted evidence", async () => {
    await write("docs/z.md", "Uses ZETA_B and `npm run zbuild`.\n");
    await write("docs/a.md", "Uses ALPHA_B and `npm run abuild`.\n");
    const first = await scanContracts({ root });
    const second = await scanContracts({ root });
    expect(first.drift.map((item) => item.claim)).toEqual(["ALPHA_B", "ZETA_B", "abuild", "zbuild"]);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  test("binary files and ignored dirs are skipped", async () => {
    await write("node_modules/pkg/README.md", "Claims IGNORED_ENV_VAR.\n");
    await write("assets/logo.bin", "Claims ALSO_IGNORED.\n");
    const result = await scanContracts({ root });
    expect(result.drift).toHaveLength(0);
    expect(result.filesScanned).toBe(0);
  });
});
