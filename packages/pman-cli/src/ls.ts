import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { listProjects, listReposByProject, listTasksByProject, listSpecsByProject, type ProjectRow, type RepoRow } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { inspectGitState, gitToplevel, gitOriginUrl } from "./git.js";
import { computeSpecStatuses } from "./specs.js";
import { evaluateGate } from "./specgate.js";

export const OUTPUT_SCHEMA_VERSION = 1 as const;

export interface LsJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "ls";
  query?: string;
  projects: {
    name: string;
    description: string;
    startDate: string;
    status: string;
    repos: { name: string; url: string | null; branch: string | null; path: string; registeredAt: string }[];
  }[];
  summary: { projectCount: number; repoCount: number };
}

function filterForQuery(
  project: ProjectRow,
  repos: RepoRow[],
  query: string | undefined,
): { keep: boolean; repos: RepoRow[] } {
  if (query === undefined || query.length === 0) return { keep: true, repos };
  const q = query.toLowerCase();
  if (project.name.toLowerCase().includes(q)) return { keep: true, repos };
  const matched = repos.filter((repo) => repo.name.toLowerCase().includes(q));
  return matched.length > 0 ? { keep: true, repos: matched } : { keep: false, repos: [] };
}

export function listAll(db: DatabaseSync): { projects: ProjectRow[]; reposByProject: Map<number, RepoRow[]> } {
  const projects = listProjects(db);
  const reposByProject = new Map<number, RepoRow[]>();
  for (const project of projects) {
    reposByProject.set(project.id, listReposByProject(db, project.id));
  }
  return { projects, reposByProject };
}

export interface ProjectStatus {
  reposTotal: number;
  reposMissing: number;
  openTasks: number;
  doingTasks: number;
  specsTotal: number;
  specDrift: number;
  dirtyFiles: number | null;
  lastActivity: string | null;
}

/** Live running status of one project: tasks, spec drift, git activity.
 * Repos sharing a worktree (nested registrations) count once per call. The
 * dedup scope is per project: a project's line reflects its own repos even
 * when another project registers the same worktree. */
export async function collectProjectStatus(
  db: DatabaseSync,
  projectId: number,
  repos: RepoRow[],
  seenToplevels: Set<string> = new Set(),
): Promise<ProjectStatus> {
  const tasks = listTasksByProject(db, projectId);
  const specEntries = computeSpecStatuses(listSpecsByProject(db, projectId));
  let reposMissing = 0;
  let dirtySum = 0;
  let dirtyUnknown = false;
  let lastActivity: string | null = null;
  for (const repo of repos) {
    if (!existsSync(repo.path)) {
      reposMissing++;
      continue;
    }
    const toplevel = await gitToplevel(repo.path);
    if (toplevel !== null && seenToplevels.has(toplevel)) {
      // nested registration of an already-counted worktree: skip
      continue;
    }
    if (toplevel !== null) seenToplevels.add(toplevel);
    const state = await inspectGitState(repo.path);
    if (state.dirtyFiles === null) dirtyUnknown = true;
    else dirtySum += state.dirtyFiles;
    if (state.lastCommitDate !== null && (lastActivity === null || state.lastCommitDate > lastActivity)) {
      lastActivity = state.lastCommitDate;
    }
  }
  return {
    reposTotal: repos.length,
    reposMissing,
    openTasks: tasks.filter((task) => task.status !== "done").length,
    doingTasks: tasks.filter((task) => task.status === "doing").length,
    specsTotal: specEntries.length,
    specDrift: specEntries.filter((entry) => entry.status !== "ok").length,
    dirtyFiles: dirtyUnknown ? null : dirtySum,
    lastActivity,
  };
}

function statusLineText(status: ProjectStatus): string {
  const parts = [
    `${status.reposTotal} repo${status.reposTotal === 1 ? "" : "s"}${status.reposMissing > 0 ? ` (${status.reposMissing} missing)` : ""}`,
    `tasks: ${status.openTasks} open${status.doingTasks > 0 ? `, ${status.doingTasks} doing` : ""}`,
    status.specsTotal > 0 ? `documents: ${status.specsTotal}, drift ${status.specDrift}` : null,
    `activity: ${status.lastActivity ?? "unknown"}`,
    status.dirtyFiles !== null && status.dirtyFiles > 0 ? `${status.dirtyFiles} uncommitted` : null,
  ].filter(Boolean);
  return `  ${parts.join(" | ")}`;
}

/** ls with live status: the cross-project running-state view. */
export async function formatLsTextWithStatus(db: DatabaseSync, query?: string): Promise<string> {
  const { projects, reposByProject } = listAll(db);
  const currentRepoId = resolveContext(db).repo?.id;
  const lines: string[] = [];
  let repoCount = 0;
  let projectCount = 0;
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    projectCount++;
    lines.push(`${project.name}  [${project.status}]  since ${project.start_date}`);
    lines.push(statusLineText(await collectProjectStatus(db, project.id, allRepos)));
    for (const repo of repos) {
      repoCount++;
      const marker = repo.id === currentRepoId ? "  (current)" : "";
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}${marker}`);
    }
  }
  const scope = query !== undefined && query.length > 0 ? ` matching "${query}"` : "";
  lines.push(`${projectCount} project(s), ${repoCount} repo(s)${scope}`);
  return lines.join("\n");
}

/** JSON ls with live per-project status attached under `live`. */
export interface LsLiveReport extends Omit<LsJsonReport, "projects"> {
  projects: (LsJsonReport["projects"][number] & { live: ProjectStatus })[];
}

export async function buildLsReportWithStatus(db: DatabaseSync, query?: string): Promise<LsLiveReport> {
  const { projects, reposByProject } = listAll(db);
  const mapped: LsLiveReport["projects"] = [];
  let repoCount = 0;
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    repoCount += repos.length;
    mapped.push({
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      live: await collectProjectStatus(db, project.id, allRepos),
      repos: repos.map((repo) => ({
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        path: repo.path,
        registeredAt: repo.registered_at,
      })),
    });
  }
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls",
    query,
    projects: mapped,
    summary: { projectCount: mapped.length, repoCount },
  };
}

export function buildLsReport(db: DatabaseSync, repoCounts: Map<number, number>, query?: string): LsJsonReport {
  const { projects, reposByProject } = listAll(db);
  let repoCount = 0;
  const mapped = [];
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    repoCount += repoCounts.get(project.id) ?? repos.length;
    mapped.push({
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
      repos: repos.map((repo) => ({
        name: repo.name,
        url: repo.url,
        branch: repo.branch,
        path: repo.path,
        registeredAt: repo.registered_at,
      })),
    });
  }
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls",
    query,
    projects: mapped,
    summary: { projectCount: mapped.length, repoCount },
  };
}

/** A repo with no commit for more than this many days is stale. */
export const STALE_DAYS = 90;
/** A task sitting in `doing` for more than this many days is stuck. */
export const STUCK_DAYS = 14;

export type FindingKind = "missing" | "no-remote" | "blockers" | "drift" | "dirty" | "behind" | "unpushed" | "stale" | "stuck";

export type FindingLevel = "block" | "warn";

/** Blockers first, then warnings; inside a tier by this order. */
const KIND_ORDER: Record<FindingKind, number> = {
  missing: 0,
  "no-remote": 1,
  blockers: 2,
  drift: 3,
  dirty: 4,
  behind: 5,
  unpushed: 6,
  stale: 7,
  stuck: 8,
};

const LEVEL_OF: Record<FindingKind, FindingLevel> = {
  missing: "block",
  "no-remote": "block",
  blockers: "block",
  drift: "warn",
  dirty: "warn",
  behind: "warn",
  unpushed: "warn",
  stale: "warn",
  stuck: "warn",
};

export interface AttentionFinding {
  level: FindingLevel;
  kind: FindingKind;
  project: string;
  /** Repo name, or task id for stuck findings, or spec path for drift. */
  target: string;
  detail: string;
}

export interface AttentionReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "ls-attention";
  findings: AttentionFinding[];
  summary: { projects: number; findings: number; blockers: number; warnings: number };
}

function daysSince(date: string): number {
  const then = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(then)) return 0;
  const today = Date.parse(new Date().toISOString().slice(0, 10).concat("T00:00:00Z"));
  return Math.max(0, Math.floor((today - then) / 86_400_000));
}

/** Cross-project attention list: what needs a human's eyes today (ls --attention). */
export async function runAttention(db: DatabaseSync): Promise<AttentionReport> {
  const findings: AttentionFinding[] = [];
  const seenToplevels = new Set<string>();
  const add = (kind: FindingKind, project: string, target: string, detail: string) => {
    findings.push({ level: LEVEL_OF[kind], kind, project, target, detail });
  };
  const { projects, reposByProject } = listAll(db);
  for (const project of projects) {
    const repos = reposByProject.get(project.id) ?? [];

    // registered documents: drift stays a warning (legacy change detection)
    for (const entry of computeSpecStatuses(listSpecsByProject(db, project.id))) {
      if (entry.status === "changed" || entry.status === "missing") {
        add("drift", project.name, entry.spec.path, `spec ${entry.status}: ${entry.spec.path} (${entry.spec.repo_name})`);
      }
    }

    for (const task of listTasksByProject(db, project.id)) {
      if (task.status !== "doing") continue;
      const age = daysSince(task.updated_at.slice(0, 10));
      if (age >= STUCK_DAYS) {
        add("stuck", project.name, `#${task.id}`, `task #${task.id} "${task.title}" doing for ${age} days`);
      }
    }

    // the spec gate: one finding per project for the requirements that block it
    const gate = await evaluateGate(
      {
        label: project.name,
        project: project.name,
        repos: repos.map((repo) => ({ name: repo.name, path: repo.path })),
      },
      undefined,
      false,
    );
    const specBlockers = gate.findings.filter((finding) => finding.level === "block" && finding.kind !== "repo-missing");
    if (specBlockers.length > 0) {
      const labels: string[] = [];
      for (const finding of specBlockers) {
        const label = finding.requirement ?? (finding.kind === "empty" ? "no requirements" : `${finding.kind} error`);
        if (!labels.includes(label)) labels.push(label);
      }
      add("blockers", project.name, project.name, `${specBlockers.length} blocker(s): ${labels.slice(0, 3).join(", ")}`);
    }

    for (const repo of repos) {
      if (!existsSync(repo.path)) {
        add("missing", project.name, repo.name, `repo directory not found: ${repo.path}`);
        continue;
      }
      const toplevel = await gitToplevel(repo.path);
      if (toplevel !== null && seenToplevels.has(toplevel)) {
        // nested registration of an already-reported worktree: skip
        continue;
      }
      const state = await inspectGitState(repo.path);
      if (toplevel !== null) seenToplevels.add(toplevel);
      if ((await gitOriginUrl(repo.path)) === null) {
        add("no-remote", project.name, repo.name, `${repo.name}: no origin remote`);
      }
      if (state.dirtyFiles !== null && state.dirtyFiles > 0) {
        add("dirty", project.name, repo.name, `${repo.name}: ${state.dirtyFiles} uncommitted file(s)`);
      }
      if (state.behind !== null && state.behind > 0) {
        add("behind", project.name, repo.name, `${repo.name}: ${state.behind} commit(s) behind upstream`);
      }
      if (state.ahead !== null && state.ahead > 0) {
        add("unpushed", project.name, repo.name, `${repo.name}: ${state.ahead} unpushed commit(s)`);
      }
      if (state.lastCommitDate !== null) {
        const age = daysSince(state.lastCommitDate);
        if (age >= STALE_DAYS) {
          add("stale", project.name, repo.name, `${repo.name}: no commit since ${state.lastCommitDate} (${age} days)`);
        }
      }
    }
  }
  findings.sort(
    (a, b) =>
      (a.level === b.level ? 0 : a.level === "block" ? -1 : 1) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.project.localeCompare(b.project) ||
      a.target.localeCompare(b.target),
  );
  const blockers = findings.filter((finding) => finding.level === "block").length;
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "ls-attention",
    findings,
    summary: { projects: projects.length, findings: findings.length, blockers, warnings: findings.length - blockers },
  };
}

export function formatAttentionText(report: AttentionReport): string {
  const note = `(Deterministic thresholds: stale >= ${STALE_DAYS} days without a commit, stuck >= ${STUCK_DAYS} days in doing.)`;
  const lines: string[] = [];
  if (report.findings.length === 0) {
    lines.push(`All ${report.summary.projects} project(s) healthy - nothing needs attention.`);
    lines.push(note);
    return lines.join("\n");
  }
  lines.push(`Needs attention (${report.summary.findings} finding(s) across ${report.summary.projects} project(s)):`);
  for (const level of ["block", "warn"] as const) {
    const tier = report.findings.filter((finding) => finding.level === level);
    if (tier.length === 0) continue;
    lines.push(`${level === "block" ? "Blockers" : "Warnings"} (${tier.length}):`);
    for (const finding of tier) {
      lines.push(`  [${finding.kind}] ${finding.project} - ${finding.detail}`);
    }
  }
  lines.push(note);
  return lines.join("\n");
}

export function formatLsText(db: DatabaseSync, query?: string): string {
  const { projects, reposByProject } = listAll(db);
  const currentRepoId = resolveContext(db).repo?.id;
  const lines: string[] = [];
  let repoCount = 0;
  let projectCount = 0;
  for (const project of projects) {
    const allRepos = reposByProject.get(project.id) ?? [];
    const { keep, repos } = filterForQuery(project, allRepos, query);
    if (!keep) continue;
    projectCount++;
    lines.push(`${project.name}  [${project.status}]  since ${project.start_date}`);
    for (const repo of repos) {
      repoCount++;
      const marker = repo.id === currentRepoId ? "  (current)" : "";
      const remote = repo.url ?? "(no remote)";
      const branch = repo.branch ? `  [${repo.branch}]` : "";
      lines.push(`  ${repo.name}  ${remote}${branch}${marker}`);
    }
  }
  const scope = query !== undefined && query.length > 0 ? ` matching "${query}"` : "";
  lines.push(`${projectCount} project(s), ${repoCount} repo(s)${scope}`);
  return lines.join("\n");
}

export function writeUnregisteredHint(db: DatabaseSync, writeErr: (text: string) => void): void {
  const { repo } = resolveContext(db);
  if (!repo) {
    writeErr(NOT_REGISTERED_HINT);
  }
}
