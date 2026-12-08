import { existsSync } from "node:fs";
import { openDb, listTasksByProject, listSpecsByProject } from "./db.js";
import { listAll } from "./ls.js";
import { inspectGitState, gitToplevel } from "./git.js";
import { computeSpecStatuses } from "./specs.js";

export class InsightError extends Error {}

/** A repo with no commit for more than this many days is stale. */
export const STALE_DAYS = 90;
/** A task sitting in `doing` for more than this many days is stuck. */
export const STUCK_DAYS = 14;

export type FindingKind = "missing" | "drift" | "dirty" | "behind" | "unpushed" | "stale" | "stuck";

const KIND_ORDER: Record<FindingKind, number> = {
  missing: 0,
  drift: 1,
  dirty: 2,
  behind: 3,
  unpushed: 4,
  stale: 5,
  stuck: 6,
};

export interface InsightFinding {
  kind: FindingKind;
  project: string;
  /** Repo name, or task id for stuck findings, or spec path for drift. */
  target: string;
  detail: string;
}

export interface InsightReport {
  schemaVersion: 1;
  command: "insight";
  findings: InsightFinding[];
  summary: { projects: number; findings: number };
}

function daysSince(date: string): number {
  const then = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(then)) return 0;
  const today = Date.parse(new Date().toISOString().slice(0, 10).concat("T00:00:00Z"));
  return Math.max(0, Math.floor((today - then) / 86_400_000));
}

/** Cross-project attention list: what needs a human's eyes today. */
export async function runInsight(): Promise<InsightReport> {
  const db = openDb();
  const findings: InsightFinding[] = [];
  const seenToplevels = new Set<string>();
  const { projects, reposByProject } = listAll(db);
  for (const project of projects) {
    const repos = reposByProject.get(project.id) ?? [];

    for (const entry of computeSpecStatuses(listSpecsByProject(db, project.id))) {
      if (entry.status === "changed" || entry.status === "missing") {
        findings.push({
          kind: "drift",
          project: project.name,
          target: entry.spec.path,
          detail: `spec ${entry.status}: ${entry.spec.path} (${entry.spec.repo_name})`,
        });
      }
    }

    for (const task of listTasksByProject(db, project.id)) {
      if (task.status !== "doing") continue;
      const age = daysSince(task.updated_at.slice(0, 10));
      if (age >= STUCK_DAYS) {
        findings.push({
          kind: "stuck",
          project: project.name,
          target: `#${task.id}`,
          detail: `task #${task.id} "${task.title}" doing for ${age} days`,
        });
      }
    }
    for (const repo of repos) {
      if (!existsSync(repo.path)) {
        findings.push({
          kind: "missing",
          project: project.name,
          target: repo.name,
          detail: `repo directory not found: ${repo.path}`,
        });
        continue;
      }
      const toplevel = await gitToplevel(repo.path);
      if (toplevel !== null && seenToplevels.has(toplevel)) {
        // nested registration of an already-reported worktree: skip
        continue;
      }
      const state = await inspectGitState(repo.path);
      if (toplevel !== null) seenToplevels.add(toplevel);
      if (state.dirtyFiles !== null && state.dirtyFiles > 0) {
        findings.push({
          kind: "dirty",
          project: project.name,
          target: repo.name,
          detail: `${repo.name}: ${state.dirtyFiles} uncommitted file(s)`,
        });
      }
      if (state.behind !== null && state.behind > 0) {
        findings.push({
          kind: "behind",
          project: project.name,
          target: repo.name,
          detail: `${repo.name}: ${state.behind} commit(s) behind upstream`,
        });
      }
      if (state.ahead !== null && state.ahead > 0) {
        findings.push({
          kind: "unpushed",
          project: project.name,
          target: repo.name,
          detail: `${repo.name}: ${state.ahead} unpushed commit(s)`,
        });
      }
      if (state.lastCommitDate !== null) {
        const age = daysSince(state.lastCommitDate);
        if (age >= STALE_DAYS) {
          findings.push({
            kind: "stale",
            project: project.name,
            target: repo.name,
            detail: `${repo.name}: no commit since ${state.lastCommitDate} (${age} days)`,
          });
        }
      }
    }
  }
  findings.sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.project.localeCompare(b.project) ||
      a.target.localeCompare(b.target),
  );
  return {
    schemaVersion: 1,
    command: "insight",
    findings,
    summary: { projects: projects.length, findings: findings.length },
  };
}

export function formatInsightText(report: InsightReport): string {
  const note = `(Deterministic thresholds: stale >= ${STALE_DAYS} days without a commit, stuck >= ${STUCK_DAYS} days in doing.)`;
  const lines: string[] = [];
  if (report.findings.length === 0) {
    lines.push(`All ${report.summary.projects} project(s) healthy - nothing needs attention.`);
    lines.push(note);
    return lines.join("\n");
  }
  lines.push(`Needs attention (${report.summary.findings} finding(s) across ${report.summary.projects} project(s)):`);
  for (const finding of report.findings) {
    lines.push(`  [${finding.kind}] ${finding.project} - ${finding.detail}`);
  }
  lines.push(note);
  return lines.join("\n");
}
