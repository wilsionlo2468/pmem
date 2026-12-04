import type { Context } from "./context.js";
import { OUTPUT_SCHEMA_VERSION } from "./ls.js";
import { EMPTY_GIT_STATE, type GitState } from "./git.js";

export interface StatusJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "status";
  registered: boolean;
  project?: {
    name: string;
    status: string;
    startDate: string;
    description: string;
  };
  repo?: {
    name: string;
    url: string | null;
    branch: string | null;
    path: string;
    registeredAt: string;
  };
  git?: GitState;
}

export function buildStatusReport(ctx: Context, state: GitState = EMPTY_GIT_STATE): StatusJsonReport {
  if (!ctx.repo) {
    return { schemaVersion: OUTPUT_SCHEMA_VERSION, command: "status", registered: false };
  }
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "status",
    registered: true,
    project: {
      name: ctx.repo.project_name,
      status: ctx.repo.project_status,
      startDate: ctx.repo.project_start_date,
      description: ctx.repo.project_description,
    },
    repo: {
      name: ctx.repo.name,
      url: ctx.repo.url,
      branch: ctx.repo.branch,
      path: ctx.repo.path,
      registeredAt: ctx.repo.registered_at,
    },
    git: state,
  };
}

export function formatStatusText(ctx: Context, state: GitState = EMPTY_GIT_STATE): string {
  if (!ctx.repo) {
    return "Not registered.";
  }
  const lines = [
    `Project: ${ctx.repo.project_name}  [${ctx.repo.project_status}]  since ${ctx.repo.project_start_date}`,
  ];
  if (ctx.repo.project_description.length > 0) {
    lines.push(`Description: ${ctx.repo.project_description}`);
  }
  const remote = ctx.repo.url ?? "(no remote)";
  const branch = ctx.repo.branch ? `  [${ctx.repo.branch}]` : "";
  lines.push(`Repo: ${ctx.repo.name}  ${remote}${branch}`);
  lines.push(`Path: ${ctx.repo.path}`);
  if (state.lastCommitDate !== null || state.lastCommitSubject !== null) {
    lines.push(`Last commit: ${state.lastCommitDate ?? "?"}  ${state.lastCommitSubject ?? ""}`.trimEnd());
  }
  if (state.dirtyFiles !== null) {
    lines.push(`Worktree: ${state.dirtyFiles} changed file(s)`);
  }
  if (state.ahead !== null || state.behind !== null) {
    lines.push(`Upstream: ${state.ahead ?? "?"} ahead / ${state.behind ?? "?"} behind`);
  }
  return lines.join("\n");
}
