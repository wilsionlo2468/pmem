import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDb, type RepoRow } from "./db.js";
import { ScopeError, resolveScope } from "./scope.js";

export class StackError extends Error {}

export type { ScopeError };

const LANGUAGE_BY_MANIFEST: Record<string, string> = {
  "package.json": "node",
  "pyproject.toml": "python",
  "go.mod": "go",
  "Cargo.toml": "rust",
};

const PACKAGE_MANAGER_BY_LOCKFILE: Record<string, string> = {
  "package-lock.json": "npm",
  "npm-shrinkwrap.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lockb": "bun",
  "bun.lock": "bun",
  "poetry.lock": "poetry",
  "uv.lock": "uv",
  "Cargo.lock": "cargo",
  "go.sum": "go modules",
};

/** Dependency name -> framework label (best-effort overview, not exhaustive). */
const FRAMEWORK_HINTS: Record<string, string> = {
  react: "react",
  vue: "vue",
  svelte: "svelte",
  next: "next",
  nuxt: "nuxt",
  astro: "astro",
  "@remix-run/react": "remix",
  express: "express",
  fastify: "fastify",
  "@nestjs/core": "nestjs",
  hono: "hono",
  koa: "koa",
  electron: "electron",
  vite: "vite",
  webpack: "webpack",
  esbuild: "esbuild",
  tailwindcss: "tailwindcss",
  typescript: "typescript",
  "@prisma/client": "prisma",
  "drizzle-orm": "drizzle",
  graphql: "graphql",
  "socket.io": "socket.io",
  django: "django",
  flask: "flask",
  fastapi: "fastapi",
  pydantic: "pydantic",
  sqlalchemy: "sqlalchemy",
  numpy: "numpy",
  pandas: "pandas",
  torch: "pytorch",
  "github.com/gin-gonic/gin": "gin",
  "github.com/labstack/echo": "echo",
  "github.com/spf13/cobra": "cobra",
  tokio: "tokio",
  serde: "serde",
  "actix-web": "actix-web",
  axum: "axum",
  rocket: "rocket",
  sqlx: "sqlx",
};

export interface ManifestInfo {
  file: string;
  language: string;
  name?: string;
  version?: string;
  runtime?: string;
  dependencies: string[];
  devDependencies: string[];
}

export interface RepoStack {
  repo: string;
  path: string;
  missing: boolean;
  manifests: ManifestInfo[];
  packageManagers: string[];
  frameworks: string[];
  languages: string[];
}

export interface StackReport {
  schemaVersion: 1;
  command: "stack";
  scope: { all: boolean; project: string | null };
  repos: RepoStack[];
  summary: {
    repoCount: number;
    missingRepos: number;
    languages: string[];
    frameworks: string[];
    packageManagers: string[];
  };
}

function parsePackageJson(dir: string): ManifestInfo | undefined {
  const file = join(dir, "package.json");
  if (!existsSync(file)) return undefined;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return { file: "package.json", language: "node", dependencies: [], devDependencies: [] };
  }
  const deps = Object.keys((data.dependencies ?? {}) as Record<string, string>).sort();
  const dev = Object.keys((data.devDependencies ?? {}) as Record<string, string>).sort();
  const engines = data.engines as Record<string, string> | undefined;
  return {
    file: "package.json",
    language: "node",
    name: typeof data.name === "string" ? data.name : undefined,
    version: typeof data.version === "string" ? data.version : undefined,
    runtime: engines?.node ? `node ${engines.node}` : undefined,
    dependencies: deps,
    devDependencies: dev,
  };
}

function parsePyproject(dir: string): ManifestInfo | undefined {
  const file = join(dir, "pyproject.toml");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const name = text.match(/^\[project\][\s\S]*?^name\s*=\s*"([^"]+)"/m)?.[1];
  const requiresPython = text.match(/^requires-python\s*=\s*"([^"]+)"/m)?.[1];
  const depBlock = text.match(/^dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? "";
  const dependencies = [...depBlock.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1]!.split(/[<>=!~;\[]/)[0]!.trim())
    .filter((name0) => name0.length > 0)
    .sort();
  return {
    file: "pyproject.toml",
    language: "python",
    name,
    runtime: requiresPython ? `python ${requiresPython}` : undefined,
    dependencies,
    devDependencies: [],
  };
}

function parseGoMod(dir: string): ManifestInfo | undefined {
  const file = join(dir, "go.mod");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const module = text.match(/^module\s+(\S+)/m)?.[1];
  const goVersion = text.match(/^go\s+(\S+)/m)?.[1];
  const dependencies = new Set<string>();
  for (const match of text.matchAll(/^\s*([A-Za-z0-9_./-]+)\s+v[0-9][^\s]*$/gm)) {
    dependencies.add(match[1]!);
  }
  // single-line form: require github.com/x/y v1.9.0
  for (const match of text.matchAll(/^require\s+([A-Za-z0-9_./-]+)\s+v[0-9][^\s]*\s*$/gm)) {
    dependencies.add(match[1]!);
  }
  return {
    file: "go.mod",
    language: "go",
    name: module,
    runtime: goVersion ? `go ${goVersion}` : undefined,
    dependencies: [...dependencies].sort(),
    devDependencies: [],
  };
}

/** Slice a TOML section (header to the next [section] or EOF). */
function tomlSection(text: string, header: string): string {
  const start = text.search(new RegExp(`^\\[${header}\\]\\s*$`, "m"));
  if (start === -1) return "";
  const rest = text.slice(start);
  const next = rest.slice(1).search(/^\[/m);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function parseCargoToml(dir: string): ManifestInfo | undefined {
  const file = join(dir, "Cargo.toml");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const pkgBlock = tomlSection(text, "package");
  const name = pkgBlock.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
  const version = pkgBlock.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  const depsBlock = tomlSection(text, "dependencies");
  const dependencies = [...depsBlock.matchAll(/^([A-Za-z0-9_-]+)\s*=/gm)]
    .map((match) => match[1]!)
    .filter((dep) => dep !== "package")
    .sort();
  return {
    file: "Cargo.toml",
    language: "rust",
    name,
    version,
    dependencies,
    devDependencies: [],
  };
}

const MANIFEST_PARSERS = [parsePackageJson, parsePyproject, parseGoMod, parseCargoToml];

function inspectRepoStack(repo: RepoRow): RepoStack {
  const base: RepoStack = {
    repo: repo.name,
    path: repo.path,
    missing: false,
    manifests: [],
    packageManagers: [],
    frameworks: [],
    languages: [],
  };
  if (!existsSync(repo.path)) {
    return { ...base, missing: true };
  }
  const manifests: ManifestInfo[] = [];
  for (const parse of MANIFEST_PARSERS) {
    const info = parse(repo.path);
    if (info) manifests.push(info);
  }
  const packageManagers: string[] = [];
  for (const [lockfile, manager] of Object.entries(PACKAGE_MANAGER_BY_LOCKFILE)) {
    if (existsSync(join(repo.path, lockfile)) && !packageManagers.includes(manager)) {
      packageManagers.push(manager);
    }
  }
  const frameworks = new Set<string>();
  const languages = new Set<string>();
  for (const info of manifests) {
    languages.add(info.language);
    for (const dep of [...info.dependencies, ...info.devDependencies]) {
      const hint = FRAMEWORK_HINTS[dep.toLowerCase()];
      if (hint) frameworks.add(hint);
    }
  }
  return {
    ...base,
    manifests,
    packageManagers: packageManagers.sort(),
    frameworks: [...frameworks].sort(),
    languages: [...languages].sort(),
  };
}

export interface StackOptions {
  project?: string;
  all?: boolean;
  root?: string;
}

/** Build the tech stack overview for a scope (context project, --project, --all). */
export function runStack(opts: StackOptions): StackReport {
  const db = openDb();
  const scope = resolveScope(db, opts);
  const repos = scope.repos.map(inspectRepoStack);
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  for (const repo of repos) {
    for (const language of repo.languages) languages.add(language);
    for (const framework of repo.frameworks) frameworks.add(framework);
    for (const manager of repo.packageManagers) packageManagers.add(manager);
  }
  return {
    schemaVersion: 1,
    command: "stack",
    scope: { all: scope.all, project: scope.all ? null : scope.projectName },
    repos,
    summary: {
      repoCount: repos.length,
      missingRepos: repos.filter((repo) => repo.missing).length,
      languages: [...languages].sort(),
      frameworks: [...frameworks].sort(),
      packageManagers: [...packageManagers].sort(),
    },
  };
}

export function formatStackText(report: StackReport): string {
  const lines: string[] = [];
  const scopeLabel = report.scope.all ? "all projects" : `project ${report.scope.project}`;
  lines.push(`Stack for ${scopeLabel} (${report.summary.repoCount} repo(s)):`);
  for (const repo of report.repos) {
    if (repo.missing) {
      lines.push(`  ${repo.repo} - directory missing (${repo.path})`);
      continue;
    }
    const manifestFiles = repo.manifests.map((info) => info.file);
    if (manifestFiles.length === 0) {
      lines.push(`  ${repo.repo} - no recognized manifests`);
      continue;
    }
    const parts: string[] = [`languages: ${repo.languages.join(", ")}`];
    parts.push(`manifests: ${manifestFiles.join(", ")}`);
    if (repo.packageManagers.length > 0) parts.push(`pm: ${repo.packageManagers.join(", ")}`);
    lines.push(`  ${repo.repo} - ${parts.join(" | ")}`);
    if (repo.frameworks.length > 0) lines.push(`    frameworks: ${repo.frameworks.join(", ")}`);
    for (const info of repo.manifests) {
      const runtime = info.runtime ? ` (${info.runtime})` : "";
      const counts = `${info.dependencies.length} dep(s)` + (info.devDependencies.length > 0 ? ` + ${info.devDependencies.length} dev` : "");
      lines.push(`    ${info.file}${runtime}: ${info.name ?? "?"}${info.version ? ` v${info.version}` : ""} - ${counts}`);
    }
  }
  const { languages, frameworks, packageManagers } = report.summary;
  lines.push(
    `Overview: languages ${languages.length > 0 ? languages.join(", ") : "(none)"} | frameworks ${frameworks.length > 0 ? frameworks.join(", ") : "(none)"} | package managers ${packageManagers.length > 0 ? packageManagers.join(", ") : "(none)"}`,
  );
  return lines.join("\n");
}
