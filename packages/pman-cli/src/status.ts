import type { Context } from "./context.js";
import { OUTPUT_SCHEMA_VERSION } from "./ls.js";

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
}

export function buildStatusReport(ctx: Context): StatusJsonReport {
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
  };
}

export function formatStatusText(ctx: Context): string {
  if (!ctx.repo) {
    return "Not registered.";
  }
  const lines = [
    `Project: ${ctx.repo.project_name}  [${ctx.repo.project_status}]  since ${ctx.repo.project_start_date}`,
    `Repo: ${ctx.repo.name}  ${ctx.repo.url ?? "(no remote)"}${ctx.repo.branch ? `  [${ctx.repo.branch}]` : ""}`,
    `Path: ${ctx.repo.path}`,
  ];
  return lines.join("\n");
}
