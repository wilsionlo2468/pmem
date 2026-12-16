import { existsSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { getProjectByName, listReposByProject, openDb } from "./db.js";
import { gitOriginUrl, gitWorktreeRoot, inspectGitState } from "./git.js";
import {
  collectSpecFiles,
  compareIds,
  formatContractError,
  parseSpecs,
  SPEC_DIR,
  type ParsedSpecs,
  type Requirement,
  type SpecFileInput,
} from "./specfiles.js";

export class SpecGateError extends Error {}

export const GATE_SCHEMA_VERSION = 1 as const;

export type GateLevel = "block" | "warn";
export type GateKind =
  | "contract"
  | "empty"
  | "p0-open"
  | "evidence"
  | "no-remote"
  | "repo-missing"
  | "no-ci"
  | "dirty"
  | "unpushed"
  | "behind"
  | "unowned";

export interface GateFinding {
  level: GateLevel;
  kind: GateKind;
  repo: string;
  /** Requirement ID, or null when the finding is not about one requirement. */
  requirement: string | null;
  detail: string;
}

export interface GateSummary {
  repos: number;
  requirements: number;
  p0: number;
  verified: number;
  blockers: number;
  warnings: number;
}

export interface GateScopeRepo {
  name: string;
  path: string;
}

export interface GateScope {
  label: string;
  project: string | null;
  repos: GateScopeRepo[];
}

export interface GateEvaluation {
  scope: GateScope;
  parsed: ParsedSpecs;
  findings: GateFinding[];
  summary: GateSummary;
}

export interface GateReport {
  schemaVersion: typeof GATE_SCHEMA_VERSION;
  command: "spec-check";
  verdict: "pass" | "fail";
  scope: { project: string | null; repos: string[] };
  findings: GateFinding[];
  summary: GateSummary;
}

/** CI config files pman recognizes at a repo root, next to `.github/workflows/*.yml`. A fixed list; it never blocks. */
export const CI_CONFIG_FILES = [".gitlab-ci.yml", ".circleci/config.yml", "azure-pipelines.yml", "Jenkinsfile"] as const;

function hasCiConfig(root: string): boolean {
  const workflows = join(root, ".github", "workflows");
  if (existsSync(workflows)) {
    try {
      if (readdirSync(workflows).some((name) => /\.ya?ml$/i.test(name))) return true;
    } catch {
      // an unreadable directory is not a CI config
    }
  }
  return CI_CONFIG_FILES.some((file) => existsSync(join(root, file)));
}

/**
 * Which repos the gate reads. Without `--project` this is the worktree
 * containing the current directory and the registry is never opened; with
 * `--project` the registry is used only to list the project's repo paths.
 */
export async function collectGateScope(opts: { root?: string; project?: string }): Promise<GateScope> {
  if (opts.project !== undefined) {
    const db = openDb();
    const project = getProjectByName(db, opts.project);
    if (!project) throw new SpecGateError(`Unknown project: ${opts.project}`);
    const repos = listReposByProject(db, project.id).map((repo) => ({ name: repo.name, path: repo.path }));
    return { label: project.name, project: project.name, repos };
  }
  const dir = resolve(opts.root ?? process.cwd());
  const toplevel = await gitWorktreeRoot(dir);
  if (toplevel === null) {
    throw new SpecGateError(`Not a git repository: ${dir}. pman spec check reads the worktree containing the current directory.`);
  }
  const name = basename(toplevel);
  return { label: name, project: null, repos: [{ name, path: toplevel }] };
}

const LEVEL_RANK: Record<GateLevel, number> = { block: 0, warn: 1 };
const KIND_ORDER: Record<GateKind, number> = {
  contract: 0,
  empty: 1,
  "p0-open": 2,
  evidence: 3,
  "no-remote": 4,
  "repo-missing": 5,
  "no-ci": 6,
  dirty: 7,
  unpushed: 8,
  behind: 9,
  unowned: 10,
};

function locationOf(detail: string): [string, number] {
  const match = /^(.+?):(\d+):/.exec(detail);
  return match ? [match[1]!, Number.parseInt(match[2]!, 10)] : [detail, 0];
}

/** Blockers before warnings; inside a level by kind, repo, requirement, detail. */
export function compareFindings(a: GateFinding, b: GateFinding): number {
  const byLevel = LEVEL_RANK[a.level] - LEVEL_RANK[b.level];
  if (byLevel !== 0) return byLevel;
  const byKind = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  if (byKind !== 0) return byKind;
  if (a.kind === "contract" && b.kind === "contract") {
    const [fileA, lineA] = locationOf(a.detail);
    const [fileB, lineB] = locationOf(b.detail);
    const byFile = fileA.localeCompare(fileB) || lineA - lineB;
    if (byFile !== 0) return byFile;
  }
  const byRepo = a.repo.localeCompare(b.repo);
  if (byRepo !== 0) return byRepo;
  const byRequirement = compareIds(a.requirement ?? "", b.requirement ?? "");
  if (byRequirement !== 0) return byRequirement;
  return a.detail.localeCompare(b.detail);
}

/**
 * Read the spec files of every repo in scope and turn them into findings.
 * Every finding comes from the repos' files and git state, so the same
 * scope gives the same verdict on a laptop and in CI.
 */
export async function evaluateGate(scope: GateScope, paths?: string[], withGit = true): Promise<GateEvaluation> {
  const findings: GateFinding[] = [];
  const present: GateScopeRepo[] = [];
  for (const repo of scope.repos) {
    if (!existsSync(repo.path)) {
      findings.push({ level: "block", kind: "repo-missing", repo: repo.name, requirement: null, detail: `repo directory not found: ${repo.path}` });
      continue;
    }
    present.push(repo);
  }

  const inputs: SpecFileInput[] = [];
  for (const repo of present) {
    const collected = collectSpecFiles(repo.path, paths);
    for (const error of collected.errors) {
      const detail = formatContractError(error);
      findings.push({ level: "block", kind: "contract", repo: repo.name, requirement: null, detail });
    }
    for (const input of collected.inputs) inputs.push({ ...input, repo: repo.name });
  }
  const parsed = parseSpecs(inputs);
  for (const error of parsed.errors) {
    findings.push({ level: "block", kind: "contract", repo: error.repo, requirement: null, detail: formatContractError(error) });
  }

  const seenWorktrees = new Set<string>();
  for (const repo of present) {
    const toplevel = withGit ? await gitWorktreeRoot(repo.path) : null;
    if (toplevel !== null) {
      const key = process.platform === "win32" ? toplevel.toLowerCase() : toplevel;
      // one set of git findings per worktree, whatever is registered inside it
      if (!seenWorktrees.has(key)) {
        seenWorktrees.add(key);
        if ((await gitOriginUrl(repo.path)) === null) {
          findings.push({ level: "block", kind: "no-remote", repo: repo.name, requirement: null, detail: "no origin remote" });
        }
        const state = await inspectGitState(repo.path);
        if (state.dirtyFiles !== null && state.dirtyFiles > 0) {
          findings.push({ level: "warn", kind: "dirty", repo: repo.name, requirement: null, detail: `${state.dirtyFiles} uncommitted file(s)` });
        }
        if (state.ahead !== null && state.ahead > 0) {
          findings.push({ level: "warn", kind: "unpushed", repo: repo.name, requirement: null, detail: `${state.ahead} unpushed commit(s)` });
        }
        if (state.behind !== null && state.behind > 0) {
          findings.push({ level: "warn", kind: "behind", repo: repo.name, requirement: null, detail: `${state.behind} commit(s) behind upstream` });
        }
      }
    }
    if (!hasCiConfig(repo.path)) {
      findings.push({ level: "warn", kind: "no-ci", repo: repo.name, requirement: null, detail: "no CI config at the repo root" });
    }
  }

  const live = parsed.requirements.filter((requirement) => requirement.status !== "dropped");
  for (const requirement of live) {
    if (!requirement.priority || !requirement.status) continue;
    const base = { repo: requirement.repo, requirement: requirement.id };
    if (requirement.priority === "P0" && (requirement.status === "accepted" || requirement.status === "implemented")) {
      findings.push({ level: "block", kind: "p0-open", ...base, detail: `P0 ${requirement.status}${requirement.owner ? "" : ", no owner"}` });
    }
    if (requirement.priority === "P0" && requirement.status === "verified") {
      const verifiable = requirement.evidence.filter((evidence) => evidence.key !== "manual");
      if (verifiable.length === 0) {
        const manualOnly = requirement.evidence.length > 0;
        findings.push({ level: "block", kind: "evidence", ...base, detail: `P0 verified, ${manualOnly ? "Manual evidence only" : "no evidence"}` });
      }
      for (const evidence of verifiable) {
        const root = present.find((repo) => repo.name === requirement.repo)?.path;
        const path = evidence.key === "ci" ? (evidence.path.split("#")[0] ?? "") : evidence.path;
        if (root === undefined || path.length === 0 || !existsSync(resolve(root, path))) {
          findings.push({ level: "block", kind: "evidence", ...base, detail: `P0 verified, ${evidence.path} not found` });
        }
      }
    }
    if (requirement.priority === "P1" && !requirement.owner) {
      findings.push({ level: "warn", kind: "unowned", ...base, detail: `P1 ${requirement.status}, no owner` });
    }
  }
  if (parsed.requirements.length === 0 && present.length > 0) {
    findings.push({ level: "block", kind: "empty", repo: present[0]!.name, requirement: null, detail: "no requirement in scope" });
  }

  findings.sort(compareFindings);
  const blockers = findings.filter((finding) => finding.level === "block").length;
  return {
    scope,
    parsed,
    findings,
    summary: {
      repos: scope.repos.length,
      requirements: live.length,
      p0: live.filter((requirement) => requirement.priority === "P0").length,
      verified: live.filter((requirement) => requirement.priority === "P0" && requirement.status === "verified").length,
      blockers,
      warnings: findings.length - blockers,
    },
  };
}

export async function runSpecGate(opts: { root?: string; project?: string; paths?: string[] }): Promise<GateEvaluation> {
  const scope = await collectGateScope(opts);
  return evaluateGate(scope, opts.paths);
}

export function toGateReport(evaluation: GateEvaluation): GateReport {
  const { scope, findings, summary } = evaluation;
  return {
    schemaVersion: GATE_SCHEMA_VERSION,
    command: "spec-check",
    verdict: summary.blockers > 0 ? "fail" : "pass",
    scope: { project: scope.project, repos: scope.repos.map((repo) => repo.name) },
    findings,
    summary,
  };
}

/** What a finding line names: the requirement with its title, or the repo. */
export function targetOf(finding: GateFinding, requirements: Requirement[]): string {
  if (finding.requirement === null) return finding.repo;
  const requirement = requirements.find((entry) => entry.id === finding.requirement && entry.repo === finding.repo);
  const title = requirement?.title ?? "";
  return title.length > 0 ? `${finding.requirement} ${title}` : finding.requirement;
}

/**
 * One finding per line: level, kind, requirement (or repo), detail. The
 * target column is at least 26 wide and grows with the longest target.
 */
export function formatGateFindingLines(findings: GateFinding[], target: (finding: GateFinding) => string): string[] {
  const targets = findings.map(target);
  const width = Math.max(26, ...targets.map((entry) => entry.length));
  return findings.map(
    (finding, index) =>
      `  ${finding.level.toUpperCase().padEnd(5)}  ${finding.kind.padEnd(9)} ${targets[index]!.padEnd(width)} ${finding.detail}`,
  );
}

export function formatSpecGateText(evaluation: GateEvaluation): string {
  const { scope, findings, summary } = evaluation;
  const count = scope.repos.length;
  const lines = [
    `${scope.label}  spec check  (${count} repo${count === 1 ? "" : "s"}: ${scope.repos.map((repo) => repo.name).join(", ")}; ` +
      `${summary.requirements} requirement${summary.requirements === 1 ? "" : "s"}, ${summary.p0} P0)`,
    ...formatGateFindingLines(findings, (finding) => targetOf(finding, evaluation.parsed.requirements)),
    `${summary.blockers > 0 ? "OFF TRACK" : "ON TRACK"}: ${summary.blockers} blocker(s), ${summary.warnings} warning(s)`,
  ];
  return lines.join("\n");
}

/** One short fix per finding, for surfaces that tell a human what to do next. Null when no fix applies. */
export function suggestFix(finding: GateFinding, manyRepos = false): string | null {
  const where = manyRepos ? ` in ${finding.repo}` : "";
  const count = (pattern: RegExp): string => finding.detail.match(pattern)?.[1] ?? "";
  switch (finding.kind) {
    case "contract":
      return `fix ${/^(.+?:\d+):/.exec(finding.detail)?.[1] ?? finding.repo}`;
    case "empty":
      return `write a spec under ${SPEC_DIR}/`;
    case "p0-open":
      return `${finding.detail.startsWith("P0 implemented") ? "verify" : "start"} ${finding.requirement}`;
    case "evidence":
      return `attach evidence to ${finding.requirement}`;
    case "no-remote":
      return `add an origin remote to ${finding.repo}`;
    case "repo-missing":
      return `restore ${finding.repo}`;
    case "dirty":
      return `commit ${count(/^(\d+) uncommitted/)} file(s)${where}`;
    case "unpushed":
      return `push ${count(/^(\d+) unpushed/)} commit(s)${where}`;
    case "behind":
      return `pull ${count(/^(\d+) commit/)} commit(s)${where}`;
    case "unowned":
      return `assign an owner to ${finding.requirement}`;
    case "no-ci":
      return null;
  }
}
