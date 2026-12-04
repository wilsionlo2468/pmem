import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { openDb, type RepoRow } from "./db.js";
import { ScopeError, resolveScope } from "./scope.js";

export class SbomError extends Error {}

export type { ScopeError };

export interface RawComponent {
  name: string;
  version: string;
  purl: string;
}

interface LockfileResult {
  file: string;
  components: RawComponent[];
}

function purlFor(type: string, name: string, version: string): string {
  // @scope in purl namespaces must be percent-encoded
  const encoded = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:${type}/${encoded}@${version}`;
}

function workspaceName(dir: string, key: string): string {
  const pkgFile = join(dir, key, "package.json");
  if (existsSync(pkgFile)) {
    try {
      const name = (JSON.parse(readFileSync(pkgFile, "utf8")) as { name?: string }).name;
      if (name) return name;
    } catch {
      // fall through to the path basename
    }
  }
  return basename(key);
}

function parseNpmLock(dir: string): LockfileResult | undefined {
  const file = join(dir, "package-lock.json");
  if (!existsSync(file)) return undefined;
  let data: { packages?: Record<string, { name?: string; version?: string }> };
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { file: "package-lock.json", components: [] };
  }
  const components: RawComponent[] = [];
  for (const [key, entry] of Object.entries(data.packages ?? {})) {
    if (key === "" || entry.version === undefined) continue;
    let name: string;
    if (key.startsWith("node_modules/")) {
      name = key.split("node_modules/").pop()!;
    } else {
      // workspace entry, e.g. "packages/pman-cli": prefer the entry name,
      // then the workspace package.json, then the path basename
      name = entry.name ?? workspaceName(dir, key);
    }
    if (name.length === 0) continue;
    components.push({ name, version: entry.version, purl: purlFor("npm", name, entry.version) });
  }
  return { file: "package-lock.json", components };
}

function parsePnpmLock(dir: string): LockfileResult | undefined {
  const file = join(dir, "pnpm-lock.yaml");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const components: RawComponent[] = [];
  for (const match of text.matchAll(/^ {2}((?:@[^/\s]+\/)?[^@:(\s]+)@([^:(\s]+):/gm)) {
    const name = match[1]!;
    const version = match[2]!;
    components.push({ name, version, purl: purlFor("npm", name, version) });
  }
  return { file: "pnpm-lock.yaml", components };
}

function parseYarnLock(dir: string): LockfileResult | undefined {
  const file = join(dir, "yarn.lock");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const components: RawComponent[] = [];
  for (const block of text.split("\n\n")) {
    const header = block.match(/^"?((?:@[^/\s]+\/)?[^@"\s]+)@/m);
    const version = block.match(/^ {2}version\s+"?([^"\s]+)"?/m);
    if (!header || !version) continue;
    const name = header[1]!;
    const ver = version[1]!;
    components.push({ name, version: ver, purl: purlFor("npm", name, ver) });
  }
  return { file: "yarn.lock", components };
}

function parseGoSum(dir: string): LockfileResult | undefined {
  const file = join(dir, "go.sum");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const components: RawComponent[] = [];
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 2 || fields[0]!.length === 0) continue;
    if (fields[1]!.endsWith("/go.mod")) continue;
    components.push({ name: fields[0]!, version: fields[1]!, purl: purlFor("golang", fields[0]!, fields[1]!) });
  }
  return { file: "go.sum", components };
}

function parseBlockLockfile(
  dir: string,
  filename: string,
  purlType: string,
): LockfileResult | undefined {
  const file = join(dir, filename);
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const components: RawComponent[] = [];
  for (const block of text.split("[[package]]").slice(1)) {
    const name = block.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
    const version = block.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
    if (!name || !version) continue;
    components.push({ name, version, purl: purlFor(purlType, name, version) });
  }
  return { file: filename, components };
}

const LOCKFILE_PARSERS: Array<(dir: string) => LockfileResult | undefined> = [
  parseNpmLock,
  parsePnpmLock,
  parseYarnLock,
  parseGoSum,
  (dir) => parseBlockLockfile(dir, "Cargo.lock", "cargo"),
  (dir) => parseBlockLockfile(dir, "poetry.lock", "pypi"),
  (dir) => parseBlockLockfile(dir, "uv.lock", "pypi"),
];

function rootComponentName(repo: RepoRow): string {
  const packageJson = join(repo.path, "package.json");
  if (existsSync(packageJson)) {
    try {
      const name = (JSON.parse(readFileSync(packageJson, "utf8")) as { name?: string }).name;
      if (name) return name;
    } catch {
      // fall through
    }
  }
  const goMod = join(repo.path, "go.mod");
  if (existsSync(goMod)) {
    const module = readFileSync(goMod, "utf8").match(/^module\s+(\S+)/m)?.[1];
    if (module) return module.split("/").pop()!;
  }
  const npmLock = join(repo.path, "package-lock.json");
  if (existsSync(npmLock)) {
    try {
      const name = (JSON.parse(readFileSync(npmLock, "utf8")) as { name?: string }).name;
      if (name) return name;
    } catch {
      // fall through
    }
  }
  return repo.name;
}

/** Deterministic serial number derived from the sorted component list. */
function serialFromPurls(purls: string[]): string {
  const hex = createHash("sha256").update(purls.join("\n")).digest("hex").slice(0, 32);
  const withVersion = `5${hex.slice(1, 12)}8${hex.slice(13)}`;
  return `urn:uuid:${withVersion.slice(0, 8)}-${withVersion.slice(8, 12)}-${withVersion.slice(12, 16)}-${withVersion.slice(16, 20)}-${withVersion.slice(20, 32)}`;
}

function getVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  return pkg.version ?? "0.0.0";
}

export interface SbomOptions {
  project?: string;
  all?: boolean;
  root?: string;
  out?: string;
  ci?: boolean;
}

export interface RepoSbom {
  repo: string;
  files: string[];
  components: number;
  missing: boolean;
}

export interface SbomResult {
  bom: Record<string, unknown>;
  repos: RepoSbom[];
  totalComponents: number;
  outPath?: string;
}

/** Collect CycloneDX components from lockfiles in scope and build the BOM. */
export function runSbom(opts: SbomOptions): SbomResult {
  const db = openDb();
  const scope = resolveScope(db, opts);
  const repos: RepoSbom[] = [];
  const byPurl = new Map<string, RawComponent>();
  for (const repo of scope.repos) {
    if (!existsSync(repo.path)) {
      repos.push({ repo: repo.name, files: [], components: 0, missing: true });
      continue;
    }
    const repoComponents: RawComponent[] = [];
    const files: string[] = [];
    for (const parse of LOCKFILE_PARSERS) {
      const result = parse(repo.path);
      if (!result) continue;
      files.push(result.file);
      repoComponents.push(...result.components);
    }
    for (const component of repoComponents) {
      if (!byPurl.has(component.purl)) byPurl.set(component.purl, component);
    }
    repos.push({ repo: repo.name, files, components: repoComponents.length, missing: false });
  }

  const components = [...byPurl.values()].sort(
    (a, b) => a.purl.localeCompare(b.purl) || a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  const rootRepos = scope.repos.filter((repo) => existsSync(repo.path));
  const rootName = rootRepos.length === 1 ? rootComponentName(rootRepos[0]!) : scope.projectName ?? "workspace";

  const metadata: Record<string, unknown> = {
    tools: [{ vendor: "pman", name: "pman-cli", version: getVersion() }],
    component: { type: "application", name: rootName, "bom-ref": "root" },
  };
  // Deterministic gate output: no wall-clock timestamp under --ci
  if (!opts.ci) metadata.timestamp = new Date().toISOString();

  const bom: Record<string, unknown> = {
    $schema: "http://cyclonedx.org/schema/bom-1.5.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serialFromPurls(components.map((component) => component.purl)),
    version: 1,
    metadata,
    components: components.map((component) => ({
      type: "library",
      name: component.name,
      version: component.version,
      purl: component.purl,
    })),
  };

  let outPath: string | undefined;
  if (opts.out !== undefined) {
    outPath = join(opts.root ?? process.cwd(), opts.out);
    writeFileSync(outPath, `${JSON.stringify(bom, null, 2)}\n`);
  }

  return {
    bom,
    repos,
    totalComponents: components.length,
    outPath,
  };
}

export function formatSbomText(result: SbomResult): string {
  const lines: string[] = [];
  if (result.outPath !== undefined) {
    lines.push(`Wrote SBOM: ${result.outPath}`);
  }
  lines.push(`Components: ${result.totalComponents}`);
  for (const repo of result.repos) {
    if (repo.missing) {
      lines.push(`  ${repo.repo} - directory missing`);
    } else if (repo.files.length === 0) {
      lines.push(`  ${repo.repo} - no recognized lockfiles`);
    } else {
      lines.push(`  ${repo.repo}: ${repo.components} component(s) from ${repo.files.join(", ")}`);
    }
  }
  return lines.join("\n");
}
