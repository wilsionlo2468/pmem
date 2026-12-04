#!/usr/bin/env node
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { runInit, InitError, type InitOptions } from "./init.js";
import { listAll, buildLsReport, formatLsText, writeUnregisteredHint } from "./ls.js";
import { buildStatusReport, formatStatusText } from "./status.js";
import { inspectGitState } from "./git.js";
import { runRm, RmError, type RmOutcome } from "./rm.js";
import { buildShowReport, formatShowText } from "./show.js";
import { runUpdate, formatUpdateText, type UpdateResult } from "./update.js";
import { canPrompt, confirm } from "./prompt.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

class CliError extends Error {}

const COMMANDS = ["init", "ls", "status", "show", "update", "rm"] as const;
type Command = (typeof COMMANDS)[number];

interface Options {
  command?: Command;
  root?: string;
  project?: string;
  startDate?: string;
  description?: string;
  status?: string;
  query?: string;
  target?: string;
  name?: string;
  yes: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
}

const USAGE = `pman - project manager: a persistent registry of your projects and their repos.

Usage:
  pman [command] [options]

With no command, pman resolves the current directory: registered repos get a
status summary; unregistered repos are offered registration (interactive
sessions only).

Commands:
  init   Register the current repo and attach it to a project (creates the
         project from the default template when it does not exist).
  ls [query]
         List projects with their repos; optional case-insensitive filter on
         project/repo names. The current repo is marked.
  status Show the project/repo context of the current directory, including
         worktree state (changed files, ahead/behind, last commit).
  show <name>
         Full detail of one project: metadata and every registered repo.
  update [options]
         Re-inspect registered repos and refresh url/branch/name from git.
  rm <repo> | rm --project <name>
         Unregister a repo (by path or unique name) or delete a whole project
         with its repos. Requires confirmation, or --yes non-interactively.

Options:
  --root <dir>            Operate on <dir> instead of the current directory
  --project <name>        init: attach to project <name> (created from the
                          template when missing); update/rm: scope to <name>
  --start-date <date>     init: project start date, YYYY-MM-DD
                          (template default: first commit date)
  --description <text>    init: project description (template default: empty)
  --status <text>         init: project status (template default: active)
  --yes, -y               Non-interactive: accept template defaults, never
                          prompt; required for rm outside a terminal
  --json                  Machine-readable JSON on stdout (includes schemaVersion)
  -h, --help              Show this help
  -v, --version           Show version

Database:
  SQLite at %APPDATA%\\pman\\pman.db (Windows) / ~/Library/Application Support/pman
  (macOS) / $XDG_DATA_HOME/pman (Linux). Override the location with PMAN_HOME.

Exit codes:
  0  success
  1  context miss - current directory is not registered
  2  error - bad usage, not a git repository, or invalid input
  3  internal - unexpected failure

stdout carries results only; prompts and hints go to stderr.
`;

function getVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  return pkg.version ?? "0.0.0";
}

function parseArgs(argv: readonly string[]): Options {
  const opts: Options = { yes: false, json: false, help: false, version: false };
  let sawCommand = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const valueOf = (flag: string): string => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CliError(`Missing value for ${flag}`);
      }
      i++;
      return value;
    };
    if (arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "-y") {
      opts.yes = true;
      continue;
    }
    if (arg === "-v") {
      opts.version = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      if (!sawCommand) {
        if (!(COMMANDS as readonly string[]).includes(arg)) {
          throw new CliError(`Unknown command: ${arg} (expected: ${COMMANDS.join(", ")})`);
        }
        opts.command = arg as Command;
        sawCommand = true;
        continue;
      }
      if (opts.command === "ls") {
        if (opts.query !== undefined) throw new CliError(`Unexpected argument: ${arg}`);
        opts.query = arg;
        continue;
      }
      if (opts.command === "rm") {
        if (opts.target !== undefined) throw new CliError(`Unexpected argument: ${arg}`);
        opts.target = arg;
        continue;
      }
      if (opts.command === "show") {
        if (opts.name !== undefined) throw new CliError(`Unexpected argument: ${arg}`);
        opts.name = arg;
        continue;
      }
      throw new CliError(`Unexpected argument: ${arg}`);
    }
    switch (arg) {
      case "--help":
        opts.help = true;
        break;
      case "--version":
        opts.version = true;
        break;
      case "--yes":
        opts.yes = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--root":
        opts.root = valueOf("--root");
        break;
      case "--project":
        opts.project = valueOf("--project");
        break;
      case "--start-date":
        opts.startDate = valueOf("--start-date");
        break;
      case "--description":
        opts.description = valueOf("--description");
        break;
      case "--status":
        opts.status = valueOf("--status");
        break;
      default:
        throw new CliError(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function writeOut(text: string): void {
  process.stdout.write(`${text}\n`);
}

function writeErr(text: string): void {
  process.stderr.write(`${text}\n`);
}

async function defaultFlow(opts: Options): Promise<ExitCode> {
  const db = openDb();
  const ctx = resolveContext(db, opts.root);
  if (ctx.repo) {
    const state = await inspectGitState(ctx.repo.path);
    if (opts.json) {
      writeOut(JSON.stringify(buildStatusReport(ctx, state), null, 2));
    } else {
      writeOut(formatStatusText(ctx, state));
    }
    return EXIT_CODES.ok;
  }
  if (canPrompt() && !opts.yes) {
    writeErr(NOT_REGISTERED_HINT);
    const proceed = await confirm("Register this repo now?", true);
    if (!proceed) {
      writeOut("Not registered.");
      return EXIT_CODES.ok;
    }
    const outcome = await runInit({ root: opts.root, yes: opts.yes, json: opts.json });
    writeInitOutcome(outcome, opts.json);
    return EXIT_CODES.ok;
  }
  writeErr(NOT_REGISTERED_HINT);
  return EXIT_CODES.contextMiss;
}

function writeInitOutcome(
  outcome: Awaited<ReturnType<typeof runInit>>,
  json: boolean,
): void {
  if (json) {
    writeOut(
      JSON.stringify(
        {
          schemaVersion: 1,
          command: "init",
          project: {
            name: outcome.project.name,
            status: outcome.project.status,
            startDate: outcome.project.start_date,
            description: outcome.project.description,
            created: outcome.projectCreated,
          },
          repo: {
            name: outcome.repo.name,
            url: outcome.repo.url,
            branch: outcome.repo.branch,
            path: outcome.repo.path,
          },
          moved: outcome.moved,
          updated: outcome.updated,
        },
        null,
        2,
      ),
    );
    return;
  }
  const state = outcome.projectCreated ? "new project" : outcome.moved ? "moved" : "existing project";
  writeOut(
    `Project: ${outcome.project.name}  [${outcome.project.status}]  since ${outcome.project.start_date}  (${state})`,
  );
  const remote = outcome.repo.url ?? "(no remote)";
  const branch = outcome.repo.branch ? `  [${outcome.repo.branch}]` : "";
  writeOut(`Repo: ${outcome.repo.name}  ${remote}${branch}`);
  writeOut(`Path: ${outcome.repo.path}`);
}

async function removeFlow(db: DatabaseSync, opts: Options): Promise<RmOutcome | "cancelled"> {
  const scope = opts.project !== undefined ? `project "${opts.project}" (all its repos)` : `repo "${opts.target}"`;
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to remove ${scope} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Remove ${scope}?`, false);
    if (!proceed) {
      return "cancelled";
    }
  }
  return runRm({ root: opts.root, project: opts.project, target: opts.target });
}

function writeRmOutcome(outcome: RmOutcome, json: boolean): void {
  if (json) {
    writeOut(JSON.stringify({ schemaVersion: 1, command: "rm", ...outcome }, null, 2));
    return;
  }
  if (outcome.kind === "project" && outcome.project) {
    writeOut(`Removed project: ${outcome.project.name} (${outcome.project.repoCount} repo(s) unregistered)`);
  } else if (outcome.repo) {
    writeOut(`Removed repo: ${outcome.repo.name} (was in project ${outcome.repo.project})`);
    writeOut(`Path: ${outcome.repo.path}`);
  }
}

async function main(): Promise<ExitCode> {
  let opts: Options;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      writeErr(`${error.message}\n\nRun \`pman --help\` for usage.`);
      return EXIT_CODES.error;
    }
    throw error;
  }
  if (opts.help) {
    writeOut(USAGE);
    return EXIT_CODES.ok;
  }
  if (opts.version) {
    writeOut(getVersion());
    return EXIT_CODES.ok;
  }

  if (opts.command === undefined) {
    return defaultFlow(opts);
  }

  const db = openDb();
  if (opts.command === "init") {
    const initOpts: InitOptions = {
      root: opts.root,
      project: opts.project,
      startDate: opts.startDate,
      description: opts.description,
      status: opts.status,
      yes: opts.yes,
      json: opts.json,
    };
    const outcome = await runInit(initOpts);
    writeInitOutcome(outcome, opts.json);
    return EXIT_CODES.ok;
  }

  if (opts.command === "ls") {
    if (opts.json) {
      const { reposByProject } = listAll(db);
      const repoCounts = new Map<number, number>();
      for (const [id, repos] of reposByProject) repoCounts.set(id, repos.length);
      writeOut(JSON.stringify(buildLsReport(db, repoCounts, opts.query), null, 2));
    } else {
      writeOut(formatLsText(db, opts.query));
      writeUnregisteredHint(db, writeErr);
    }
    return EXIT_CODES.ok;
  }

  if (opts.command === "show") {
    if (opts.name === undefined) {
      writeErr("Missing project name (usage: pman show <name>)\n\nRun `pman --help` for usage.");
      return EXIT_CODES.error;
    }
    const report = buildShowReport(db, opts.name);
    if (!report) {
      writeErr(`Unknown project: ${opts.name}`);
      return EXIT_CODES.error;
    }
    writeOut(opts.json ? JSON.stringify(report, null, 2) : formatShowText(report));
    return EXIT_CODES.ok;
  }

  if (opts.command === "update") {
    const result = await runUpdate(db, { project: opts.project });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "update", ...result }, null, 2));
    } else {
      writeOut(formatUpdateText(result));
    }
    return EXIT_CODES.ok;
  }

  if (opts.command === "rm") {
    let outcome: RmOutcome | "cancelled";
    try {
      outcome = await removeFlow(db, opts);
    } catch (error) {
      if (error instanceof RmError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
    if (outcome === "cancelled") {
      writeOut("Cancelled.");
      return EXIT_CODES.ok;
    }
    writeRmOutcome(outcome, opts.json);
    return EXIT_CODES.ok;
  }

  // command === "status"
  const ctx = resolveContext(db, opts.root);
  if (!ctx.repo) {
    writeErr(NOT_REGISTERED_HINT);
    return EXIT_CODES.contextMiss;
  }
  const state = await inspectGitState(ctx.repo.path);
  if (opts.json) {
    writeOut(JSON.stringify(buildStatusReport(ctx, state), null, 2));
  } else {
    writeOut(formatStatusText(ctx, state));
  }
  return EXIT_CODES.ok;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof InitError) {
      writeErr(`pman: ${error.message}`);
      process.exitCode = EXIT_CODES.error;
      return;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeErr(`pman: internal error: ${detail}`);
    process.exitCode = EXIT_CODES.internal;
  },
);
