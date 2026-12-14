import { existsSync } from "node:fs";
import { openDb, getProjectById, listNotes, listSpecsByProject, listTasksByProject, listRulesByProject, type NoteKind, type NoteWithProject } from "./db.js";
import { computeSpecStatuses } from "./specs.js";
import { evaluateGate, formatGateFindingLines, suggestFix, type GateFinding } from "./specgate.js";
import { ScopeError, resolveScope } from "./scope.js";

export type { ScopeError };

export class BriefError extends Error {}

/** Decision-carrying notes surface first: agents need the "why" up front. */
const KIND_PRIORITY: Record<NoteKind, number> = {
  decision: 0,
  fact: 1,
  event: 2,
  say: 3,
};

export interface BriefNoteLine {
  id: number;
  kind: NoteKind;
  text: string;
  tags: string[];
  source: string;
  createdAt: string;
}

export interface BriefRepoLine {
  name: string;
  path: string;
  branch: string | null;
  url: string | null;
  missing: boolean;
}

export interface BriefSpecLine {
  id: number;
  path: string;
  title: string;
  status: "ok" | "changed" | "missing";
}

export interface BriefSpecCheck {
  blockers: GateFinding[];
  warnings: GateFinding[];
  /** At most three fixes, one per finding, blockers first. */
  next: string[];
  /** Requirement ID to title, for rendering findings in text. */
  titles: Record<string, string>;
  summary: { requirements: number; p0: number; verified: number };
}

export interface BriefReport {
  schemaVersion: 1;
  command: "brief";
  project: {
    name: string;
    description: string;
    startDate: string;
    status: string;
  };
  repos: BriefRepoLine[];
  /** Legacy key: registered documents. Specs in the repo live under `specCheck`. */
  specs: {
    total: number;
    ok: number;
    changed: number;
    missing: number;
    entries: BriefSpecLine[];
  };
  specCheck: BriefSpecCheck;
  tasks: {
    backlog: number;
    todo: number;
    doing: number;
    done: number;
    doingTitles: string[];
  };
  rules: { count: number };
  notes: BriefNoteLine[];
  writeBack: string[];
}

/** The agent write-back contract: what sessions may and may not mutate. */
const WRITE_BACK_CONTRACT = [
  "record state: pman note add \"<text>\" --kind decision --source agent",
  "after editing a spec (human-reviewed): pman spec update <id>",
  "never remove without explicit human approval: pman rm / pman spec rm / pman note rm",
];

export interface BriefOptions {
  project?: string;
  root?: string;
  limit?: number;
}

/** One-command session-opener: registry + specs + gate + memory. */
export async function runBrief(opts: BriefOptions): Promise<BriefReport> {
  const db = openDb();
  const scope = resolveScope(db, { project: opts.project, all: false, root: opts.root });
  if (scope.projectId === undefined) {
    throw new BriefError("pman brief targets one project; pass --project <name> or run inside a registered repo.");
  }
  const project = getProjectById(db, scope.projectId);
  if (!project) throw new BriefError(`Project vanished: ${scope.projectName}`);

  const repos: BriefRepoLine[] = scope.repos.map((repo) => ({
    name: repo.name,
    path: repo.path,
    branch: repo.branch,
    url: repo.url,
    missing: !existsSync(repo.path),
  }));

  const specEntries = computeSpecStatuses(listSpecsByProject(db, scope.projectId));
  const specs = {
    total: specEntries.length,
    ok: specEntries.filter((entry) => entry.status === "ok").length,
    changed: specEntries.filter((entry) => entry.status === "changed").length,
    missing: specEntries.filter((entry) => entry.status === "missing").length,
    entries: specEntries.map((entry) => ({
      id: entry.spec.id,
      path: entry.spec.path,
      title: entry.spec.title,
      status: entry.status,
    })),
  };

  const tasks = listTasksByProject(db, scope.projectId);
  const countBy = (status: string) => tasks.filter((task) => task.status === status).length;
  const doingTitles = tasks
    .filter((task) => task.status === "doing")
    .slice(0, 5)
    .map((task) => `#${task.id} ${task.title}`);
  const ruleCount = listRulesByProject(db, scope.projectId).length;

  // The spec gate runs on the project's repos; the registry only adds the
  // "no task" detail (open tasks mention a requirement ID in their title).
  const gate = await evaluateGate({
    label: project.name,
    project: project.name,
    repos: scope.repos.map((repo) => ({ name: repo.name, path: repo.path })),
  });
  const openTasks = tasks.filter((task) => task.status !== "done");
  const mentioned = (id: string) => openTasks.some((task) => new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(task.title));
  const withTaskHint = (finding: GateFinding): GateFinding =>
    finding.requirement !== null && (finding.kind === "p0-open" || finding.kind === "evidence") && !mentioned(finding.requirement)
      ? { ...finding, detail: `${finding.detail}, no task` }
      : finding;
  const specCheck: BriefSpecCheck = {
    blockers: gate.findings.filter((finding) => finding.level === "block").map(withTaskHint),
    warnings: gate.findings.filter((finding) => finding.level === "warn"),
    next: [],
    titles: Object.fromEntries(gate.parsed.requirements.map((requirement) => [requirement.id, requirement.title])),
    summary: { requirements: gate.summary.requirements, p0: gate.summary.p0, verified: gate.summary.verified },
  };
  specCheck.next = [...specCheck.blockers, ...specCheck.warnings]
    .map((finding) => suggestFix(finding, scope.repos.length > 1))
    .filter((fix): fix is string => fix !== null)
    .slice(0, 3);

  const fetched = listNotes(db, { projectId: scope.projectId, limit: 200 });
  const sorted = [...fetched].sort((a, b) => {
    const kindDiff = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    if (kindDiff !== 0) return kindDiff;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return b.id - a.id;
  });
  const limit = opts.limit ?? 10;
  const notes: BriefNoteLine[] = sorted.slice(0, limit).map(toBriefNoteLine);

  return {
    schemaVersion: 1,
    command: "brief",
    project: {
      name: project.name,
      description: project.description,
      startDate: project.start_date,
      status: project.status,
    },
    repos,
    specs,
    tasks: {
      backlog: countBy("backlog"),
      todo: countBy("todo"),
      doing: countBy("doing"),
      done: countBy("done"),
      doingTitles,
    },
    rules: { count: ruleCount },
    specCheck,
    notes,
    writeBack: WRITE_BACK_CONTRACT,
  };
}

function toBriefNoteLine(note: NoteWithProject): BriefNoteLine {
  return {
    id: note.id,
    kind: note.kind,
    text: note.text,
    tags: note.tags.split(",").filter((tag) => tag.length > 0),
    source: note.source,
    createdAt: note.created_at,
  };
}

function formatNoteBriefLine(note: BriefNoteLine): string {
  const date = note.createdAt.slice(0, 10);
  const tags = note.tags.length > 0 ? ` ${note.tags.map((tag) => `#${tag}`).join(" ")}` : "";
  return `- #${note.id} [${note.kind}] ${date} ${note.text}${tags} (${note.source})`;
}

export function formatBriefText(report: BriefReport): string {
  const lines: string[] = [];
  lines.push(`# ${report.project.name} - project brief`);
  const desc = report.project.description.length > 0 ? ` | ${report.project.description}` : "";
  lines.push(`status: ${report.project.status} | started ${report.project.startDate}${desc}`);

  lines.push("");
  lines.push(`## Repos (${report.repos.length})`);
  for (const repo of report.repos) {
    if (repo.missing) {
      lines.push(`- ${repo.name} - directory missing (${repo.path})`);
      continue;
    }
    const remote = repo.url ?? "(no remote)";
    const branch = repo.branch ? ` [${repo.branch}]` : "";
    lines.push(`- ${repo.name} ${remote}${branch} - ${repo.path}`);
  }

  lines.push("");
  const gate = report.specCheck;
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const target = (finding: GateFinding): string => {
    if (finding.requirement === null) return finding.repo;
    const title = gate.titles[finding.requirement] ?? "";
    return title.length > 0 ? `${finding.requirement} ${title}` : finding.requirement;
  };
  const gateHead = `${plural(gate.blockers.length, "blocker")}, ${plural(gate.warnings.length, "warning")}; ${plural(gate.summary.requirements, "requirement")}, ${gate.summary.p0} P0`;
  lines.push(`## Spec check (${gateHead})`);
  lines.push(...formatGateFindingLines([...gate.blockers, ...gate.warnings], target));
  for (const fix of gate.next) lines.push(`  next:  ${fix}`);

  lines.push("");
  if (report.specs.total === 0) {
    lines.push("## Registered documents: none registered");
  } else {
    lines.push(`## Registered documents (${report.specs.total}; ${report.specs.changed} changed, ${report.specs.missing} missing)`);
    for (const spec of report.specs.entries) {
      const title = spec.title.length > 0 ? ` - ${spec.title}` : "";
      lines.push(`- [${spec.status}] ${spec.path}${title}`);
    }
  }

  lines.push("");
  lines.push(
    `## Open work: tasks ${report.tasks.todo} todo, ${report.tasks.doing} doing, ${report.tasks.backlog} backlog (${report.tasks.done} done) | rules ${report.rules.count}`,
  );
  for (const title of report.tasks.doingTitles) lines.push(`  doing: ${title}`);

  lines.push("");
  if (report.notes.length === 0) {
    lines.push("## Recent notes: none recorded");
  } else {
    lines.push(`## Recent notes (${report.notes.length}, decisions first)`);
    for (const note of report.notes) lines.push(formatNoteBriefLine(note));
  }

  lines.push("");
  lines.push("## Session write-back contract");
  for (const rule of report.writeBack) lines.push(`- ${rule}`);
  return lines.join("\n");
}
