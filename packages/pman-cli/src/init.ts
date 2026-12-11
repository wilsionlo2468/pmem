import { resolve } from "node:path";
import { openDb, getProjectByName, getRepoByPath, insertProject, upsertRepo, normalizePathKey, isEmptyShell, deleteProject } from "./db.js";
import { inspectGit } from "./git.js";
import { templateFor, isValidDate } from "./template.js";
import type { ProjectRow, RepoRow } from "./db.js";
import { canPrompt, chooseProject, input } from "./prompt.js";

export interface InitOptions {
  root?: string;
  project?: string;
  startDate?: string;
  description?: string;
  status?: string;
  yes: boolean;
  json: boolean;
}

export class InitError extends Error {}

export interface InitOutcome {
  project: ProjectRow;
  repo: RepoRow;
  projectCreated: boolean;
  moved: boolean;
  updated: boolean;
}

/** Register (or update) the current repo in a project. */
export async function runInit(opts: InitOptions): Promise<InitOutcome> {
  const db = openDb();
  const dir = resolve(opts.root ?? process.cwd());
  const gitInfo = await inspectGit(dir);
  if (!gitInfo.isRepo) {
    throw new InitError(`Not a git repository: ${dir}. pman manages git repositories.`);
  }
  if (opts.startDate !== undefined && !isValidDate(opts.startDate)) {
    throw new InitError(`Invalid --start-date "${opts.startDate}" (expected YYYY-MM-DD)`);
  }

  const existingRepo = getRepoByPath(db, dir);
  let moved = false;
  if (existingRepo && opts.project !== undefined && existingRepo.project_name !== opts.project) {
    moved = true;
  }

  let project: ProjectRow | undefined;
  let projectCreated = false;

  if (opts.project !== undefined) {
    project = getProjectByName(db, opts.project);
    if (!project) {
      const fields = templateFor(gitInfo, {
        name: opts.project,
        description: opts.description,
        start_date: opts.startDate,
        status: opts.status,
      });
      project = insertProject(db, fields);
      projectCreated = true;
    }
  } else if (existingRepo) {
    project = { id: existingRepo.project_id, name: existingRepo.project_name, description: "", start_date: existingRepo.project_start_date, status: existingRepo.project_status, created_at: "", updated_at: "" };
  } else if (canPrompt()) {
    const choice = await chooseProject(db, gitInfo.suggestedName);
    if (choice.mode === "existing" && choice.project) {
      project = choice.project;
    } else {
      const name = (await input("Project name", choice.name ?? gitInfo.suggestedName)).trim();
      if (name.length === 0) throw new InitError("Project name must not be empty");
      const description = await input("Description", "");
      const startDate = await input("Start date (YYYY-MM-DD)", templateFor(gitInfo).start_date);
      if (!isValidDate(startDate)) throw new InitError(`Invalid start date "${startDate}"`);
      const status = (await input("Status", "active")).trim() || "active";
      project = insertProject(db, { name, description, start_date: startDate, status });
      projectCreated = true;
    }
  } else if (opts.yes) {
    // non-interactive default: apply the template as-is
    const fields = templateFor(gitInfo, {
      description: opts.description,
      start_date: opts.startDate,
      status: opts.status,
    });
    project = insertProject(db, fields);
    projectCreated = true;
  } else {
    throw new InitError("Refusing to run non-interactive init without --yes (template defaults would be applied silently).");
  }

  // when the repo moves to another project, drop a source project left with
  // nothing: no repos and no recorded state (notes/tasks/specs/rules)
  const previousProjectId = existingRepo && moved ? existingRepo.project_id : undefined;
  const repo = upsertRepo(db, {
    pathKey: normalizePathKey(dir),
    name: gitInfo.suggestedName,
    projectId: project.id,
    url: gitInfo.url,
    branch: gitInfo.branch,
  });
  if (previousProjectId !== undefined && previousProjectId !== project.id && isEmptyShell(db, previousProjectId)) {
    deleteProject(db, previousProjectId);
  }

  return { project, repo, projectCreated, moved, updated: existingRepo !== undefined && !projectCreated };
}
