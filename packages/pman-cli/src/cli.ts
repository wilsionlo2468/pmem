#!/usr/bin/env node
import { createRequire } from "node:module";
import { openDb } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { runInit, InitError, type InitOptions } from "./init.js";
import { listAll, buildLsReport, formatLsText, writeUnregisteredHint } from "./ls.js";
import { buildStatusReport, formatStatusText } from "./status.js";
import { canPrompt, confirm } from "./prompt.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

class CliError extends Error {}

const COMMANDS = ["init", "ls", "status"] as const;
type Command = (typeof COMMANDS)[number];

interface Options {
  command?: Command;
  root?: string;
  project?: string;
  startDate?: string;
  description?: string;
  status?: string;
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
  ls     List all projects with their repos. The current repo is marked;
         an unregistered current directory gets a hint on stderr.
  status Show the project/repo context of the current directory.

Options:
  --root <dir>            Operate on <dir> instead of the current directory
  --project <name>        init: attach to project <name> (created from the
                          template when missing)
  --start-date <date>     init: project start date, YYYY-MM-DD
                          (template default: first commit date)
  --description <text>    init: project description (template default: empty)
  --status <text>         init: project status (template default: active)
  --yes, -y               Non-interactive: accept template defaults, never prompt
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
      if (sawCommand) throw new CliError(`Unexpected argument: ${arg}`);
      if (!(COMMANDS as readonly string[]).includes(arg)) {
        throw new CliError(`Unknown command: ${arg} (expected: ${COMMANDS.join(", ")})`);
      }
      opts.command = arg as Command;
      sawCommand = true;
      continue;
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
    if (opts.json) {
      writeOut(JSON.stringify(buildStatusReport(ctx), null, 2));
    } else {
      writeOut(formatStatusText(ctx));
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
      writeOut(JSON.stringify(buildLsReport(db, repoCounts), null, 2));
    } else {
      writeOut(formatLsText(db));
      writeUnregisteredHint(db, writeErr);
    }
    return EXIT_CODES.ok;
  }

  // command === "status"
  const ctx = resolveContext(db, opts.root);
  if (!ctx.repo) {
    writeErr(NOT_REGISTERED_HINT);
    return EXIT_CODES.contextMiss;
  }
  if (opts.json) {
    writeOut(JSON.stringify(buildStatusReport(ctx), null, 2));
  } else {
    writeOut(formatStatusText(ctx));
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
