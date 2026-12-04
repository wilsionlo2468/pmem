import { extname } from "node:path";
import { walkTextFiles } from "./walk.js";
import {
  claimId,
  CONTRACT_KINDS,
  type Claim,
  type ContractKind,
  type DriftItem,
  type Evidence,
  type ScanResult,
  type Truth,
} from "./extract/types.js";

const DOC_EXTENSIONS = new Set([".md", ".mdx", ".txt"]);

/**
 * Env claim: UPPER_SNAKE_CASE with at least one underscore. The underscore
 * requirement keeps prose artifacts (URL, API, JSON) out without a stopword list.
 */
const ENV_CLAIM_PATTERN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

/** Script claim: explicit package-manager run invocations in docs. */
const RUN_SCRIPT_PATTERN = /\b(?:npm|pnpm|yarn|bun)\s+run\s+([^\s`'"|;>&]+)/g;
/** Bare lifecycle script invocations that require the script to exist. */
const LIFECYCLE_SCRIPT_PATTERN = /\b(?:npm|pnpm|yarn|bun)\s+(test|start|restart|stop)\b/g;

/** Env truth: direct environment reads in code. */
const ENV_TRUTH_PATTERNS: readonly RegExp[] = [
  /process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /process\.env\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
  /import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /\bDeno\.env\.get\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\)/g,
];

/** Env truth: repository-level environment names declared in CI workflows. */
const WORKFLOW_TRUTH_PATTERN = /\b(?:secrets|vars)\.([A-Z_][A-Z0-9_]*)/g;

/** Env truth: KEY=VALUE lines in .env.example-style files (comments skipped). */
const ENV_EXAMPLE_LINE_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

const EXCERPT_MAX_LENGTH = 160;

export interface ScanOptions {
  root?: string;
  /** Contract kinds to include (default: all). */
  kinds?: readonly ContractKind[];
  ignoredDirs?: readonly string[];
  /** Absolute paths to exclude from scanning (e.g. the baseline file itself). */
  excludeFiles?: readonly string[];
}

interface RawMatch {
  value: string;
  line: number;
  column: number;
}

/** Per-line regex matching so every match carries file/line/column evidence. */
function collectMatches(content: string, pattern: RegExp): RawMatch[] {
  const matches: RawMatch[] = [];
  const lines = content.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(line)) !== null) {
      matches.push({ value: match[1] ?? match[0], line: i + 1, column: match.index + 1 });
      if (match.index === pattern.lastIndex) pattern.lastIndex++;
    }
  }
  return matches;
}

function toEvidence(file: string, match: RawMatch, content: string): Evidence {
  const sourceLine = content.split(/\r\n|\r|\n/)[match.line - 1] ?? "";
  return {
    file,
    line: match.line,
    column: match.column,
    excerpt: sourceLine.trim().slice(0, EXCERPT_MAX_LENGTH),
  };
}

function collectTruthEnv(content: string, env: Set<string>): void {
  for (const pattern of ENV_TRUTH_PATTERNS) {
    for (const match of collectMatches(content, pattern)) {
      env.add(match.value);
    }
  }
}

function collectWorkflowEnv(content: string, env: Set<string>): void {
  for (const match of collectMatches(content, WORKFLOW_TRUTH_PATTERN)) {
    env.add(match.value);
  }
}

function collectEnvExampleKeys(content: string, env: Set<string>): void {
  for (const line of content.split(/\r\n|\r|\n/)) {
    const match = ENV_EXAMPLE_LINE_PATTERN.exec(line);
    if (match && !line.trimStart().startsWith("#")) {
      env.add(match[1]!);
    }
  }
}

function collectPackageScripts(content: string, scripts: Set<string>): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return; // malformed package.json: skip silently, findings stay reproducible
  }
  const scriptsBlock = (parsed as { scripts?: unknown }).scripts;
  if (typeof scriptsBlock !== "object" || scriptsBlock === null) return;
  for (const name of Object.keys(scriptsBlock)) {
    scripts.add(name);
  }
}

function compareEvidence(a: Evidence, b: Evidence): number {
  return (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line || a.column - b.column;
}

/**
 * Scan the tree for documentation claims and code truth, then compute drift:
 * claims with no matching truth. Deterministic: stable order, stable ids.
 */
export async function scanContracts(options: ScanOptions = {}): Promise<ScanResult> {
  const kinds = new Set<ContractKind>(options.kinds && options.kinds.length > 0 ? options.kinds : CONTRACT_KINDS);
  const truth: { env: Set<string>; scripts: Set<string> } = { env: new Set<string>(), scripts: new Set<string>() };
  const claimMap = new Map<string, Claim>();

  const filesScanned = await walkTextFiles({ root: options.root, ignoredDirs: options.ignoredDirs, excludeFiles: options.excludeFiles }, (file) => {
    const rel = file.file;
    const ext = extname(rel).toLowerCase();
    const base = rel.slice(rel.lastIndexOf("/") + 1).toLowerCase();
    const isInWorkflows = rel.startsWith(".github/workflows/") && (ext === ".yml" || ext === ".yaml");

    if (DOC_EXTENSIONS.has(ext)) {
      const addClaims = (kind: ContractKind, matches: RawMatch[]): void => {
        if (!kinds.has(kind)) return;
        for (const match of matches) {
          const key = `${kind}\u0000${match.value}`;
          let claim = claimMap.get(key);
          if (!claim) {
            claim = { kind, claim: match.value, evidence: [] };
            claimMap.set(key, claim);
          }
          claim.evidence.push(toEvidence(rel, match, file.content));
        }
      };
      addClaims("env", collectMatches(file.content, ENV_CLAIM_PATTERN));
      addClaims("script", collectMatches(file.content, RUN_SCRIPT_PATTERN));
      addClaims("script", collectMatches(file.content, LIFECYCLE_SCRIPT_PATTERN));
      return;
    }
    if (base === "package.json") {
      collectPackageScripts(file.content, truth.scripts);
      return;
    }
    if (base === ".env.example" || base === ".env.sample" || base === ".env.template") {
      collectEnvExampleKeys(file.content, truth.env);
      return;
    }
    if (isInWorkflows) {
      collectWorkflowEnv(file.content, truth.env);
      return;
    }
    collectTruthEnv(file.content, truth.env);
  });

  const claims = [...claimMap.values()];
  for (const claim of claims) {
    claim.evidence.sort(compareEvidence);
  }
  claims.sort((a, b) => (a.claim < b.claim ? -1 : a.claim > b.claim ? 1 : 0) || (a.kind < b.kind ? -1 : 1));

  const drift: DriftItem[] = claims
    .filter((claim) => (claim.kind === "env" ? !truth.env.has(claim.claim) : !truth.scripts.has(claim.claim)))
    .map((claim) => ({ id: claimId(claim.kind, claim.claim), kind: claim.kind, claim: claim.claim, evidence: claim.evidence }));
  drift.sort((a, b) => (a.claim < b.claim ? -1 : a.claim > b.claim ? 1 : 0) || (a.kind < b.kind ? -1 : 1));

  return { claims, truth, drift, filesScanned };
}
