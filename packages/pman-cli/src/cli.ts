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
import { runNoteAdd, runNoteRemove, findNote, NoteError, formatNoteAdded, type NoteWithProject } from "./notes.js";
import { runRecall, RecallError, formatRecallText } from "./recall.js";
import { NOTE_KINDS, NOTE_SOURCES, type NoteKind, type NoteSource } from "./db.js";
import { canPrompt, confirm } from "./prompt.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

class CliError extends Error {}

const COMMANDS = ["init", "ls", "status", "show", "update", "rm", "note", "recall"] as const;
type Command = (typeof COMMANDS)[number];

interface Options {
  command?: Command;
  root?: string;
  project?: string;
  startDate?: string;
  description?: string;
  status?: string;
  kind?: NoteKind;
  tag?: string;
  tags?: string;
  since?: string;
  limit?: number;
  source?: NoteSource;
  all: boolean;
  positional: string[];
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
  note add <text> [--kind K] [--tags a,b] [--source S]
         Record a project memory: decision (default), fact, event, or say.
         Project is resolved from the current directory, or --project.
  note rm <id>
         Delete a note by id (confirmation / --yes like rm).
  recall [query]
         Full-text recall of notes (text + tags). Without a query: the most
         recent notes. Scope: current project, or --project <name>, or --all
         for cross-project recall.

Note kinds: decision | fact | event | say
Note sources: human | agent | cli

Options:
  --root <dir>            Operate on <dir> instead of the current directory
  --project <name>        init: attach to project <name> (created from the
                          template when missing); update/rm: scope to <name>;
                          note/recall: explicit project scope
  --start-date <date>     init: project start date, YYYY-MM-DD
                          (template default: first commit date)
  --description <text>    init: project description (template default: empty)
  --status <text>         init: project status (template default: active)
  --kind <kind>           note add: note kind (default: decision);
                          recall: filter by kind
  --tags <list>           note add: comma-separated tags
  --tag <tag>             recall: filter by tag
  --since <date>          recall: only notes created on/after ISO date-time
  --limit <n>             recall: max notes (default: 20)
  --source <source>       note add: human (default) | agent | cli
  --all                   recall: search every project, not just the context
  --yes, -y               Non-interactive: accept template defaults, never
                          prompt; required for rm/note rm outside a terminal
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
  const opts: Options = { all: false, positional: [], yes: false, json: false, help: false, version: false };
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
      opts.positional.push(arg);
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
      case "--all":
        opts.all = true;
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
      case "--kind": {
        const kind = valueOf("--kind");
        if (!(NOTE_KINDS as readonly string[]).includes(kind)) {
          throw new CliError(`Unknown note kind: ${kind} (expected: ${NOTE_KINDS.join(", ")})`);
        }
        opts.kind = kind as NoteKind;
        break;
      }
      case "--tag":
        opts.tag = valueOf("--tag");
        break;
      case "--tags":
        opts.tags = valueOf("--tags");
        break;
      case "--since":
        opts.since = valueOf("--since");
        break;
      case "--limit": {
        const parsed = Number.parseInt(valueOf("--limit"), 10);
        if (Number.isNaN(parsed) || parsed < 1) throw new CliError("Invalid --limit (expected a positive integer)");
        opts.limit = parsed;
        break;
      }
      case "--source": {
        const source = valueOf("--source");
        if (!(NOTE_SOURCES as readonly string[]).includes(source)) {
          throw new CliError(`Unknown note source: ${source} (expected: ${NOTE_SOURCES.join(", ")})`);
        }
        opts.source = source as NoteSource;
        break;
      }
      default:
        throw new CliError(`Unknown option: ${arg}`);
    }
  }
  validatePositionals(opts);
  return opts;
}

function validatePositionals(opts: Options): void {
  const pos = opts.positional;
  switch (opts.command) {
    case undefined:
    case "init":
    case "status":
    case "update":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "ls":
      if (pos.length > 1) throw new CliError(`Unexpected argument: ${pos[1]}`);
      break;
    case "rm":
      if (opts.project === undefined && pos.length !== 1) {
        throw new CliError("Missing repo name/path (usage: pman rm <repo> | pman rm --project <name>)");
      }
      break;
    case "show":
      if (pos.length !== 1) throw new CliError("Missing project name (usage: pman show <name>)");
      break;
    case "note": {
      const sub = pos[0];
      if (sub !== "add" && sub !== "rm") {
        throw new CliError(`Unknown note subcommand: ${sub ?? "(none)"} (expected: add, rm)`);
      }
      if (sub === "add" && pos.length < 2) throw new CliError("Missing note text (usage: pman note add <text>)");
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing note id (usage: pman note rm <id>)");
      break;
    }
    case "recall":
      break;
  }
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

async function removeFlow(db: DatabaseSync, opts: Options, target: string | undefined): Promise<RmOutcome | "cancelled"> {
  const scope = opts.project !== undefined ? `project "${opts.project}" (all its repos)` : `repo "${target}"`;
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to remove ${scope} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Remove ${scope}?`, false);
    if (!proceed) {
      return "cancelled";
    }
  }
  return runRm({ root: opts.root, project: opts.project, target });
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

function toNoteJson(note: NoteWithProject): Record<string, unknown> {
  return {
    id: note.id,
    kind: note.kind,
    text: note.text,
    tags: note.tags.split(",").filter((tag) => tag.length > 0),
    source: note.source,
    createdAt: note.created_at,
    project: note.project_name,
  };
}

async function noteFlow(db: DatabaseSync, opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  if (sub === "add") {
    const note = runNoteAdd({
      text: opts.positional.slice(1).join(" "),
      kind: opts.kind,
      tags: opts.tags,
      source: opts.source,
      project: opts.project,
      root: opts.root,
    });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "note-add", note: toNoteJson(note) }, null, 2));
    } else {
      writeOut(formatNoteAdded(note));
    }
    return EXIT_CODES.ok;
  }

  // sub === "rm"
  const id = Number.parseInt(opts.positional[1]!, 10);
  const existing = findNote(id);
  if (!existing) {
    writeErr(`No note #${id}`);
    return EXIT_CODES.error;
  }
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to delete note #${id} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Delete note #${id} [${existing.kind}] "${existing.text.slice(0, 60)}"?`, false);
    if (!proceed) {
      writeOut("Cancelled.");
      return EXIT_CODES.ok;
    }
  }
  const removed = runNoteRemove({ id });
  if (!removed) {
    writeErr(`No note #${id}`);
    return EXIT_CODES.error;
  }
  if (opts.json) {
    writeOut(JSON.stringify({ schemaVersion: 1, command: "note-rm", removed: toNoteJson(removed) }, null, 2));
  } else {
    writeOut(`Deleted note #${id}`);
  }
  return EXIT_CODES.ok;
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
    const query = opts.positional[0];
    if (opts.json) {
      const { reposByProject } = listAll(db);
      const repoCounts = new Map<number, number>();
      for (const [id, repos] of reposByProject) repoCounts.set(id, repos.length);
      writeOut(JSON.stringify(buildLsReport(db, repoCounts, query), null, 2));
    } else {
      writeOut(formatLsText(db, query));
      writeUnregisteredHint(db, writeErr);
    }
    return EXIT_CODES.ok;
  }

  if (opts.command === "show") {
    const name = opts.positional[0];
    if (name === undefined) {
      writeErr("Missing project name (usage: pman show <name>)\n\nRun `pman --help` for usage.");
      return EXIT_CODES.error;
    }
    const report = buildShowReport(db, name);
    if (!report) {
      writeErr(`Unknown project: ${name}`);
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
    const target = opts.project !== undefined ? undefined : opts.positional[0];
    let outcome: RmOutcome | "cancelled";
    try {
      outcome = await removeFlow(db, opts, target);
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

  if (opts.command === "note") {
    try {
      return await noteFlow(db, opts);
    } catch (error) {
      if (error instanceof NoteError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "recall") {
    const result = runRecall({
      query: opts.positional.length > 0 ? opts.positional.join(" ") : undefined,
      all: opts.all,
      project: opts.project,
      kind: opts.kind,
      tag: opts.tag,
      since: opts.since,
      limit: opts.limit ?? 20,
      root: opts.root,
    });
    if (opts.json) {
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "recall",
            query: result.query ?? null,
            scope: { all: result.scope.all, project: result.scope.projectName ?? null },
            notes: result.notes.map(toNoteJson),
            summary: { count: result.notes.length },
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(formatRecallText(result));
    }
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
    if (error instanceof InitError || error instanceof NoteError || error instanceof RecallError) {
      writeErr(`pman: ${error.message}`);
      process.exitCode = EXIT_CODES.error;
      return;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeErr(`pman: internal error: ${detail}`);
    process.exitCode = EXIT_CODES.internal;
  },
);
