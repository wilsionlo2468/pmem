import { existsSync } from "node:fs";
import { openDb, getProjectById, listNotes, listSpecsByProject, listTasksByProject, listRulesByProject, type NoteKind, type NoteWithProject } from "./db.js";
import { computeSpecStatuses } from "./specs.js";
import { runStack } from "./stack.js";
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
  specs: {
    total: number;
    ok: number;
    changed: number;
    missing: number;
    entries: BriefSpecLine[];
  };
  stack: {
    languages: string[];
    frameworks: string[];
    packageManagers: string[];
  };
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

/** One-command session-opener: registry + specs + drift + stack + memory. */
export function runBrief(opts: BriefOptions): BriefReport {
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

  const stackSummary = runStack({ project: scope.projectName ?? undefined, root: opts.root }).summary;

  const tasks = listTasksByProject(db, scope.projectId);
  const countBy = (status: string) => tasks.filter((task) => task.status === status).length;
  const doingTitles = tasks
    .filter((task) => task.status === "doing")
    .slice(0, 5)
    .map((task) => `#${task.id} ${task.title}`);
  const ruleCount = listRulesByProject(db, scope.projectId).length;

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
    stack: {
      languages: stackSummary.languages,
      frameworks: stackSummary.frameworks,
      packageManagers: stackSummary.packageManagers,
    },
    tasks: {
      backlog: countBy("backlog"),
      todo: countBy("todo"),
      doing: countBy("doing"),
      done: countBy("done"),
      doingTitles,
    },
    rules: { count: ruleCount },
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
  if (report.specs.total === 0) {
    lines.push("## Specs: none registered");
  } else {
    lines.push(`## Specs (${report.specs.total}; ${report.specs.changed} changed, ${report.specs.missing} missing)`);
    for (const spec of report.specs.entries) {
      const title = spec.title.length > 0 ? ` - ${spec.title}` : "";
      lines.push(`- [${spec.status}] ${spec.path}${title}`);
    }
  }

  lines.push("");
  lines.push("## Stack");
  const { languages, frameworks, packageManagers } = report.stack;
  lines.push(
    `languages ${languages.length > 0 ? languages.join(", ") : "(none)"} | frameworks ${frameworks.length > 0 ? frameworks.join(", ") : "(none)"} | package managers ${packageManagers.length > 0 ? packageManagers.join(", ") : "(none)"}`,
  );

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
