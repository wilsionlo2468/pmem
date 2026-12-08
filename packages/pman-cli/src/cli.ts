#!/usr/bin/env node
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { openDb, DbVersionError, SqliteBusyError, isSqliteBusy } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { runInit, InitError, type InitOptions } from "./init.js";
import { writeUnregisteredHint } from "./ls.js";
import { buildLsReportWithStatus, formatLsTextWithStatus } from "./ls.js";
import { buildStatusReport, formatStatusText } from "./status.js";
import { inspectGitState } from "./git.js";
import { runRm, RmError, type RmOutcome } from "./rm.js";
import { buildShowReport, formatShowText } from "./show.js";
import { runUpdate, formatUpdateText, type UpdateResult } from "./update.js";
import { runNoteAdd, runNoteRemove, findNote, NoteError, formatNoteAdded, type NoteWithProject } from "./notes.js";
import { runRecall, RecallError, formatRecallText } from "./recall.js";
import {
  runSpecAdd,
  runSpecList,
  runSpecCheck,
  runSpecRemove,
  runSpecUpdate,
  SpecError,
  formatSpecListText,
  formatSpecCheckText,
  type SpecWithRepo,
} from "./specs.js";
import { runStack, StackError, formatStackText } from "./stack.js";
import { runBrief, BriefError, formatBriefText } from "./brief.js";
import { runSkillInstall, SkillError, SKILL_TARGETS, MARKED_TARGETS, type SkillTarget } from "./skill.js";
import { startUi, UiError } from "./ui.js";
import {
  runTodoAdd,
  runTodoList,
  runTodoMove,
  runTodoRemove,
  TodoError,
  formatTodoListText,
  formatBoardText,
} from "./todos.js";
import { runRuleAdd, runRuleList, runRuleRemove, runRulesExport, RuleError, formatRuleListText } from "./rules.js";
import { runSetup, SetupError, formatSetupText } from "./setup.js";
import { runInsight, InsightError, formatInsightText } from "./insight.js";
import { isInteractive, selectList, openInEditor, stripTemplateComments } from "./interactive.js";
import { interactiveBoard } from "./todo-interactive.js";
import { ScopeError } from "./scope.js";
import { NOTE_KINDS, NOTE_SOURCES, getSpecById, getTaskById, getRuleById, getProjectByName, countRepos, countNotesByProject, listTasksByProject, listSpecsByProject, listRulesByProject, deleteProject, type NoteKind, type NoteSource } from "./db.js";
import { canPrompt, confirm } from "./prompt.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

class CliError extends Error {}

const COMMANDS = ["init", "ls", "status", "show", "update", "rm", "note", "recall", "spec", "stack", "brief", "skill", "ui", "todo", "board", "rule", "rules", "setup", "insight", "version", "help"] as const;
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
  title?: string;
  target?: SkillTarget;
  print: boolean;
  port?: number;
  noOpen: boolean;
  priority?: string;
  assignee?: string;
  links?: string;
  all: boolean;
  positional: string[];
  yes: boolean;
  json: boolean;
  ci: boolean;
  help: boolean;
  version: boolean;
}

const USAGE = `pman - project manager: project memory for humans and agents.

Usage:
  pman [command] [options]

With no command, pman resolves the current directory: registered repos get a
status summary; unregistered repos are offered registration (interactive
sessions only).

The workflow in one line: set up once with "setup", open every session with
"brief", write back with "note / todo / spec update", and let "spec check --ci"
guard against drift.

Commands:
  ls [query]
     Cross-project running status: per project - repos, open/doing tasks,
     spec drift, git activity, uncommitted files; then its repos. The
     current repo is marked. Optional filter on project/repo names.
  insight
     What needs attention today, across every project: spec drift, dirty
     worktrees, unpushed/behind repos, stale repos (>= 90 days without a
     commit), tasks stuck in doing (>= 14 days). Deterministic thresholds.

Set up once:
  setup [--project P] [--target T] [--yes]
         Make this repo agent-ready: register it (when missing), install
         skill docs (claude + agents + copilot by default; --target limits),
         and export rules (when any exist). Idempotent - safe to re-run.
  init  Register the current repo and attach it to a project only.
  rule add <text> [--tags a,b]
         Record a project rule (constraint every session must follow).
  rule ls [query] / rule rm <id>
         List / delete rules.
  rules export [--target claude|agents|copilot|opencode|generic] [--print]
         Render rules into agent instruction files with an idempotent marked
         section: CLAUDE.md (claude), AGENTS.md (agents/opencode),
         .github/copilot-instructions.md (copilot), .pman/rules.md (generic).

Session opener:
  brief [--project P] [--limit N]
         THE status surface: project metadata, repos, specs with drift
         status, stack overview, open work (tasks + rules), recent notes
         (decisions first), and the agent write-back contract. Deterministic
         output; --json carries schemaVersion 1.
  recall [query]
         Full-text recall of notes (text + tags). Without a query: the most
         recent notes. Scope: current project, or --project <name>, or --all
         for cross-project recall.

Quick capture:
  n <text> [--kind K] [--tags a,b]
         Alias for: pman note add <text>. The shortest way to record a
         thought. Works anywhere: outside a registered repo it lands in the
         inbox project (created on first use).

Write back (during a session):
  note add [<text>] [--kind K] [--tags a,b] [--source S]
         Record a project memory: decision (default), fact, event, or say.
         Without text in a terminal: opens $EDITOR with a template, then a
         kind picker (git-commit style). Non-interactive requires <text>.
  note rm <id>
         Delete a note by id (confirmation / --yes like rm).
  todo (interactive)
         In a terminal with no subcommand: opens the interactive kanban -
         single-key hotkeys (n new / d done / m move / v view / x delete),
         arrows to navigate columns and tasks, / to filter, Enter for the
         action menu, q to quit. Non-interactive requires a subcommand.
  todo add <title> [--status S] [--priority P] [--assignee A]
         Create a task for the context project. Status: backlog | todo
         (default) | doing | done. Priority: low | normal | high (default).
  todo ls [query] [--status S|--status all]
         List tasks (priority first). S filters one column; default: all.
  todo mv <id> <status>
         Move a task to another column.
  todo done <id> / todo rm <id>
         Complete a task / delete it (confirmation / --yes).
  spec add <path> [...] [--title T]
         Register (or re-baseline) spec documents. The file must live inside
         a registered repo; content is hashed (sha256) as the baseline.
  spec update <id>
         Re-baseline one spec after an intentional (human-reviewed) edit.
  spec rm <id>
         Remove a spec registration (confirmation / --yes like rm).

Guardrails:
  spec check [--ci]
         Verify every spec in scope against its registered content hash.
         With --ci: deterministic output and exit code 2 when any spec
         changed or is missing (CI gate).
  spec ls [query]
         List registered specs with staleness status (ok / changed / missing).
  board [--project P | --all]
         Kanban: in a terminal the interactive picker (same as bare todo);
         non-interactive: side-by-side backlog | todo | doing | done,
         priority-sorted. --json gives columns with counts.

Visualize:
  ui [--port N] [--no-open]
         Read-only web dashboard for all projects (localhost only): project
         sidebar, repos, specs with drift badges, stack overview, notes
         timeline with kind filters. JSON API endpoints mirror CLI reports
         (schemaVersion 1). Default port 7800; --port 0 picks a free port;
         Ctrl+C stops the server.
  stack [--project P | --all]
         Tech stack overview from manifests (package.json, pyproject.toml,
         go.mod, Cargo.toml) plus lockfile-derived package managers and
         framework hints. Best-effort, read-only, never stored.

Registry maintenance:
  ls [query]
         List projects with their repos; optional case-insensitive filter.
  update [options]
         Re-inspect registered repos and refresh url/branch/name from git.
  rm <repo> | rm --project <name>
         Unregister a repo (by path or unique name) or delete a whole project
         with its repos. Requires confirmation, or --yes non-interactively.

Deprecated:
  show <name>
         Superseded by: pman brief --project <name>. Will be removed before
         1.0.

Note kinds: decision | fact | event | say
Note sources: human | agent | cli

Options:
  --root <dir>            Operate on <dir> instead of the current directory
  --project <name>        init/setup: attach to project <name> (created from
                          the template when missing); update/rm: scope to
                          <name>; note/recall/brief/board: project scope
  --start-date <date>     init: project start date, YYYY-MM-DD
                          (template default: first commit date)
  --description <text>    init: project description (template default: empty)
  --status <text>         init: project status (template default: active);
                          todo add: initial column (default todo);
                          todo ls: filter one column or "all" (default all)
  --kind <kind>           note add: note kind (default: decision);
                          recall: filter by kind
  --tags <list>           note/rule add: comma-separated tags
  --tag <tag>             recall: filter by tag
  --since <date>          recall: only notes created on/after ISO date-time
  --limit <n>             recall: max notes (default: 20);
                          brief: max recent notes (default: 10)
  --source <source>       note add: human (default) | agent | cli
  --title <text>          spec add: override the spec title (default: first
                          markdown heading, else the file name)
  --target <target>       skill install / rules export / setup: claude
                          (default) | agents | copilot | opencode | generic
  --priority <priority>   todo add: low | normal (default) | high
  --assignee <name>       todo add: who owns the task
  --print                 skill install / rules export: print to stdout,
                          write nothing
  --port <n>              ui: server port (default 7800; 0 = pick a free port)
  --no-open               ui: do not open the browser automatically
  --ci                    spec check: deterministic output; exits 2 on drift
  --all                   recall: search every project, not just the context;
                          stack/board/spec: scope to every project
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
  2  error - bad usage, not a git repository, invalid input, or spec drift
     under spec check --ci
  3  internal - unexpected failure

stdout carries results only; prompts and hints go to stderr.
`;

function getVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  return pkg.version ?? "0.0.0";
}

function parseArgs(argv: readonly string[]): Options {
  const opts: Options = { all: false, positional: [], yes: false, json: false, ci: false, print: false, noOpen: false, help: false, version: false };
  let sawCommand = false;
  let pendingNoteAdd = false;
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
        if (arg === "n") {
          // quick-capture alias: pman n <text...> === pman note add <text...>
          opts.command = "note";
          sawCommand = true;
          pendingNoteAdd = true;
          continue;
        }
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
      case "--ci":
        opts.ci = true;
        break;
      case "--title":
        opts.title = valueOf("--title");
        break;
      case "--target": {
        const target = valueOf("--target");
        if (!(SKILL_TARGETS as readonly string[]).includes(target)) {
          throw new CliError(`Unknown agent target: ${target} (expected: ${SKILL_TARGETS.join(", ")})`);
        }
        opts.target = target as SkillTarget;
        break;
      }
      case "--print":
        opts.print = true;
        break;
      case "--port": {
        const parsed = Number.parseInt(valueOf("--port"), 10);
        if (Number.isNaN(parsed) || parsed < 0 || parsed > 65535) {
          throw new CliError("Invalid --port (expected 0-65535; 0 picks a free port)");
        }
        opts.port = parsed;
        break;
      }
      case "--no-open":
        opts.noOpen = true;
        break;
      case "--status":
        opts.status = valueOf("--status");
        break;
      case "--priority":
        opts.priority = valueOf("--priority");
        break;
      case "--assignee":
        opts.assignee = valueOf("--assignee");
        break;
      case "--links":
        opts.links = valueOf("--links");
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
  if (pendingNoteAdd) opts.positional.unshift("add");
  if (opts.all && opts.project !== undefined) {
    throw new CliError("Use either --all or --project <name>, not both.");
  }
  if (opts.since !== undefined && Number.isNaN(Date.parse(opts.since))) {
    throw new CliError(`Invalid --since "${opts.since}" (expected an ISO date or date-time)`);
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
    case "insight":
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
    case "setup":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "note": {
      const sub = pos[0];
      if (sub !== "add" && sub !== "rm") {
        throw new CliError(`Unknown note subcommand: ${sub ?? "(none)"} (expected: add, rm)`);
      }
      if (sub === "add" && pos.length < 1) throw new CliError("Missing note text (usage: pman note add <text>)");
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing note id (usage: pman note rm <id>)");
      break;
    }
    case "recall":
      break;
    case "spec": {
      const sub = pos[0];
      if (sub !== "add" && sub !== "ls" && sub !== "rm" && sub !== "check" && sub !== "update") {
        throw new CliError(`Unknown spec subcommand: ${sub ?? "(none)"} (expected: add, ls, rm, check, update)`);
      }
      if (sub === "add" && pos.length < 2) throw new CliError("Missing spec path (usage: pman spec add <path> [...])");
      if (sub === "ls" && pos.length > 2) throw new CliError(`Unexpected argument: ${pos[2]}`);
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing spec id (usage: pman spec rm <id>)");
      if (sub === "update" && pos.length !== 2) throw new CliError("Missing spec id (usage: pman spec update <id>)");
      break;
    }
    case "stack":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "brief":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "skill": {
      const sub = pos[0];
      if (sub !== "install") {
        throw new CliError(`Unknown skill subcommand: ${sub ?? "(none)"} (expected: install)`);
      }
      if (pos.length > 1) throw new CliError(`Unexpected argument: ${pos[1]}`);
      break;
    }
    case "ui":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "todo": {
      const sub = pos[0];
      if (sub !== undefined && sub !== "add" && sub !== "ls" && sub !== "mv" && sub !== "done" && sub !== "rm") {
        throw new CliError(`Unknown todo subcommand: ${sub} (expected: add, ls, mv, done, rm)`);
      }
      if (sub === "add" && pos.length < 2) throw new CliError("Missing task title (usage: pman todo add <title>)");
      if (sub === "ls" && pos.length > 2) throw new CliError(`Unexpected argument: ${pos[2]}`);
      if (sub === "mv" && pos.length !== 3) throw new CliError("Usage: pman todo mv <id> <status>");
      if (sub === "done" && pos.length !== 2) throw new CliError("Missing task id (usage: pman todo done <id>)");
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing task id (usage: pman todo rm <id>)");
      break;
    }
    case "board":
      if (pos.length > 0) throw new CliError(`Unexpected argument: ${pos[0]}`);
      break;
    case "rule": {
      const sub = pos[0];
      if (sub !== "add" && sub !== "ls" && sub !== "rm") {
        throw new CliError(`Unknown rule subcommand: ${sub ?? "(none)"} (expected: add, ls, rm)`);
      }
      if (sub === "add" && pos.length < 2) throw new CliError("Missing rule text (usage: pman rule add <text>)");
      if (sub === "ls" && pos.length > 2) throw new CliError(`Unexpected argument: ${pos[2]}`);
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing rule id (usage: pman rule rm <id>)");
      break;
    }
    case "rules": {
      const sub = pos[0];
      if (sub !== "export") {
        throw new CliError(`Unknown rules subcommand: ${sub ?? "(none)"} (expected: export)`);
      }
      if (pos.length > 1) throw new CliError(`Unexpected argument: ${pos[1]}`);
      break;
    }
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
    let text = opts.positional.slice(1).join(" ").trim();
    if (text.length === 0 && canPrompt() && !opts.json) {
      // Interactive: open the editor with a template, then pick the kind
      const template = [
        "# pman note",
        "# Lines starting with # are ignored.",
        "# Save and close to record; an empty note cancels.",
        "",
      ].join("\n");
      const edited = stripTemplateComments(openInEditor(template) ?? "");
      if (edited.length === 0) {
        writeOut("Cancelled.");
        return EXIT_CODES.ok;
      }
      let kind = opts.kind;
      if (!kind) {
        const picked = await selectList({
          title: "Note kind:",
          items: NOTE_KINDS as unknown as string[],
          renderItem: (item) => item,
          filterable: false,
          hint: "Enter select - Esc cancel",
        });
        if (picked === undefined) {
          writeOut("Cancelled.");
          return EXIT_CODES.ok;
        }
        kind = picked as NoteKind;
      }
      const created = await runNoteAdd({
        text: edited,
        kind,
        tags: opts.tags,
        source: opts.source,
        project: opts.project,
        root: opts.root,
      });
      if (opts.json) {
        writeOut(JSON.stringify({ schemaVersion: 1, command: "note-add", note: toNoteJson(created) }, null, 2));
      } else {
        writeOut(formatNoteAdded(created));
      }
      return EXIT_CODES.ok;
    }
    const note = await runNoteAdd({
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

function specToProjectJson(spec: SpecWithRepo): Record<string, unknown> {
  return {
    id: spec.id,
    path: spec.path,
    title: spec.title,
    repo: spec.repo_name,
    project: spec.project_name,
    bytes: spec.bytes,
    registeredAt: spec.registered_at,
    updatedAt: spec.updated_at,
  };
}

async function specFlow(db: DatabaseSync, opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  if (sub === "add") {
    const entries = runSpecAdd({
      paths: opts.positional.slice(1),
      title: opts.title,
      project: opts.project,
      root: opts.root,
    });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "spec-add", specs: entries }, null, 2));
    } else {
      for (const entry of entries) {
        writeOut(`${entry.created ? "Registered" : "Re-baselined"} spec #${entry.id}: ${entry.path} (${entry.repo})`);
      }
    }
    return EXIT_CODES.ok;
  }

  if (sub === "ls") {
    const result = runSpecList({ project: opts.project, all: opts.all, root: opts.root, query: opts.positional[1] });
    if (opts.json) {
      const changed = result.entries.filter((entry) => entry.status === "changed").length;
      const missing = result.entries.filter((entry) => entry.status === "missing").length;
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "spec-ls",
            project: result.projectName,
            specs: result.entries.map((entry) => ({
              id: entry.spec.id,
              status: entry.status,
              path: entry.spec.path,
              title: entry.spec.title,
              repo: entry.spec.repo_name,
              bytes: entry.bytes || entry.spec.bytes,
              registeredAt: entry.spec.registered_at,
            })),
            summary: { count: result.entries.length, changed, missing },
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(formatSpecListText(result));
    }
    return EXIT_CODES.ok;
  }

  if (sub === "check") {
    const result = runSpecCheck({ project: opts.project, all: opts.all, root: opts.root, ci: opts.ci });
    if (opts.json) {
      const summary = {
        total: result.entries.length,
        ok: result.entries.filter((entry) => entry.status === "ok").length,
        changed: result.entries.filter((entry) => entry.status === "changed").length,
        missing: result.entries.filter((entry) => entry.status === "missing").length,
      };
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "spec-check",
            project: result.projectName,
            ci: result.ci,
            results: result.entries.map((entry) => ({
              id: entry.spec.id,
              status: entry.status,
              path: entry.spec.path,
              repo: entry.spec.repo_name,
              title: entry.spec.title,
            })),
            summary,
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(formatSpecCheckText(result));
    }
    return result.ci && result.drift ? EXIT_CODES.error : EXIT_CODES.ok;
  }

  if (sub === "update") {
    const id = Number.parseInt(opts.positional[1]!, 10);
    const result = runSpecUpdate({ id });
    if (opts.json) {
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "spec-update",
            spec: specToProjectJson(result.spec),
            hash: result.hash,
            bytes: result.bytes,
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(`Re-baselined spec #${id}: ${result.spec.path} (${result.bytes} bytes)`);
    }
    return EXIT_CODES.ok;
  }

  // sub === "rm"
  const id = Number.parseInt(opts.positional[1]!, 10);
  const existing = getSpecById(db, id);
  if (!existing) {
    writeErr(`No spec #${id}`);
    return EXIT_CODES.error;
  }
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to remove spec #${id} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Remove spec #${id} [${existing.path}]?`, false);
    if (!proceed) {
      writeOut("Cancelled.");
      return EXIT_CODES.ok;
    }
  }
  const removed = runSpecRemove({ id });
  if (!removed) {
    writeErr(`No spec #${id}`);
    return EXIT_CODES.error;
  }
  if (opts.json) {
    writeOut(JSON.stringify({ schemaVersion: 1, command: "spec-rm", removed: specToProjectJson(removed) }, null, 2));
  } else {
    writeOut(`Removed spec #${id}: ${removed.path}`);
  }
  return EXIT_CODES.ok;
}

function taskToJson(task: TaskWithProjectJson): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    assignee: task.assignee,
    links: task.links,
    project: task.project_name,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

type TaskWithProjectJson = import("./db.js").TaskWithProject;

async function todoFlow(db: DatabaseSync, opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  if (sub === undefined) {
    // Interactive board (Backlog.md-style): pick a task, pick an action
    if (isInteractive() && !opts.json) {
      try {
        await interactiveBoard({ project: opts.project, all: opts.all, root: opts.root });
        return EXIT_CODES.ok;
      } catch (error) {
        if (error instanceof TodoError) {
          writeErr(error.message);
          return EXIT_CODES.error;
        }
        throw error;
      }
    }
    throw new CliError("Missing todo subcommand (usage: pman todo add|ls|mv|done|rm; or run interactively in a terminal)");
  }
  if (sub === "add") {
    const task = runTodoAdd({
      title: opts.positional.slice(1).join(" "),
      status: opts.status,
      priority: opts.priority,
      assignee: opts.assignee,
      links: opts.links,
      project: opts.project,
      root: opts.root,
    });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "todo-add", task: taskToJson(task) }, null, 2));
    } else {
      writeOut(`Task #${task.id} created [${task.status}/${task.priority}] in project ${task.project_name}`);
    }
    return EXIT_CODES.ok;
  }
  if (sub === "ls") {
    const result = runTodoList({
      project: opts.project,
      all: opts.all,
      root: opts.root,
      status: opts.status,
      query: opts.positional[1],
    });
    if (opts.json) {
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "todo-ls",
            project: result.projectName,
            status: result.status,
            tasks: result.tasks.map(taskToJson),
            summary: { count: result.tasks.length },
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(formatTodoListText(result));
    }
    return EXIT_CODES.ok;
  }
  if (sub === "mv" || sub === "done") {
    const id = Number.parseInt(opts.positional[1]!, 10);
    const status = sub === "done" ? "done" : opts.positional[2]!;
    const task = runTodoMove({ id, status });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "todo-move", task: taskToJson(task) }, null, 2));
    } else {
      writeOut(`Task #${id} moved to ${task.status}`);
    }
    return EXIT_CODES.ok;
  }

  // sub === "rm"
  const id = Number.parseInt(opts.positional[1]!, 10);
  const existing = getTaskById(db, id);
  if (!existing) {
    writeErr(`No task #${id}`);
    return EXIT_CODES.error;
  }
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to delete task #${id} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Delete task #${id} [${existing.status}] "${existing.title.slice(0, 60)}"?`, false);
    if (!proceed) {
      writeOut("Cancelled.");
      return EXIT_CODES.ok;
    }
  }
  const removed = runTodoRemove({ id });
  if (!removed) {
    writeErr(`No task #${id}`);
    return EXIT_CODES.error;
  }
  if (opts.json) {
    writeOut(JSON.stringify({ schemaVersion: 1, command: "todo-rm", removed: taskToJson(removed) }, null, 2));
  } else {
    writeOut(`Deleted task #${id}`);
  }
  return EXIT_CODES.ok;
}

async function ruleFlow(db: DatabaseSync, opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  if (sub === "add") {
    const rule = runRuleAdd({
      text: opts.positional.slice(1).join(" "),
      tags: opts.tags,
      project: opts.project,
      root: opts.root,
    });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "rule-add", rule: { id: rule.id, text: rule.text, tags: rule.tags.split(",").filter(Boolean), project: rule.project_name } }, null, 2));
    } else {
      writeOut(`Rule #${rule.id} recorded in project ${rule.project_name}`);
    }
    return EXIT_CODES.ok;
  }
  if (sub === "ls") {
    const result = runRuleList({ project: opts.project, all: opts.all, root: opts.root, query: opts.positional[1] });
    if (opts.json) {
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "rule-ls",
            project: result.projectName,
            rules: result.rules.map((rule) => ({ id: rule.id, text: rule.text, tags: rule.tags.split(",").filter(Boolean), project: rule.project_name })),
            summary: { count: result.rules.length },
          },
          null,
          2,
        ),
      );
    } else {
      writeOut(formatRuleListText(result));
    }
    return EXIT_CODES.ok;
  }

  // sub === "rm"
  const id = Number.parseInt(opts.positional[1]!, 10);
  const existing = getRuleById(db, id);
  if (!existing) {
    writeErr(`No rule #${id}`);
    return EXIT_CODES.error;
  }
  if (!opts.yes) {
    if (!canPrompt()) {
      throw new CliError(`Refusing to delete rule #${id} without --yes (non-interactive session).`);
    }
    const proceed = await confirm(`Delete rule #${id} "${existing.text.slice(0, 60)}"?`, false);
    if (!proceed) {
      writeOut("Cancelled.");
      return EXIT_CODES.ok;
    }
  }
  const removed = runRuleRemove({ id });
  if (!removed) {
    writeErr(`No rule #${id}`);
    return EXIT_CODES.error;
  }
  if (opts.json) {
    writeOut(JSON.stringify({ schemaVersion: 1, command: "rule-rm", removed: { id: removed.id, text: removed.text } }, null, 2));
  } else {
    writeOut(`Deleted rule #${id}`);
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
  if (opts.command === "help") {
    writeOut(USAGE);
    return EXIT_CODES.ok;
  }
  if (opts.command === "version") {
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
      const report = await buildLsReportWithStatus(db, query);
      writeOut(JSON.stringify(report, null, 2));
    } else {
      writeOut(await formatLsTextWithStatus(db, query));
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
    writeErr("Deprecation: `pman show` will be removed before 1.0; use `pman brief --project <name>`.");
    const report = buildShowReport(db, name);
    if (!report) {
      writeErr(`Unknown project: ${name}`);
      return EXIT_CODES.error;
    }
    writeOut(opts.json ? JSON.stringify(report, null, 2) : formatShowText(report));
    return EXIT_CODES.ok;
  }

  if (opts.command === "update") {
    if (opts.project !== undefined && getProjectByName(db, opts.project) === undefined) {
      writeErr(`Unknown project: ${opts.project}`);
      return EXIT_CODES.error;
    }
    const result = await runUpdate(db, { project: opts.project });
    if (opts.json) {
      writeOut(JSON.stringify({ schemaVersion: 1, command: "update", ...result }, null, 2));
    } else {
      writeOut(formatUpdateText(result));
    }
    return EXIT_CODES.ok;
  }

  if (opts.command === "rm") {
    if (opts.project !== undefined && opts.positional[0] !== undefined) {
      writeErr("rm takes either a repo name/path or --project <name>, not both (removing a project unregisters ALL its repos).");
      return EXIT_CODES.error;
    }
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
    // keep `ls` clean: a project left with no repos and no recorded state
    // (notes/tasks/specs/rules) is an empty shell - drop it, consistent
    // with the move path in init.
    if (outcome.kind === "repo" && outcome.repo) {
      const projectId = outcome.repo.projectId;
      if (
        countRepos(db, projectId) === 0 &&
        countNotesByProject(db, projectId) === 0 &&
        listTasksByProject(db, projectId).length === 0 &&
        listSpecsByProject(db, projectId).length === 0 &&
        listRulesByProject(db, projectId).length === 0
      ) {
        deleteProject(db, projectId);
        if (!opts.json) writeErr(`Project ${outcome.repo.project} had nothing left and was removed.`);
      }
    }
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

  if (opts.command === "spec") {
    try {
      return await specFlow(db, opts);
    } catch (error) {
      if (error instanceof SpecError || error instanceof ScopeError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "stack") {
    try {
      const report = runStack({ project: opts.project, all: opts.all, root: opts.root });
      if (opts.json) {
        writeOut(JSON.stringify(report, null, 2));
      } else {
        writeOut(formatStackText(report));
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof StackError || error instanceof ScopeError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "brief") {
    try {
      const report = runBrief({ project: opts.project, root: opts.root, limit: opts.limit });
      writeOut(opts.json ? JSON.stringify(report, null, 2) : formatBriefText(report));
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof BriefError || error instanceof ScopeError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "skill") {
    try {
      const result = runSkillInstall({ target: opts.target, root: opts.root, print: opts.print });
      if (opts.print) {
        writeOut(result.doc);
      } else if (opts.json) {
        writeOut(
          JSON.stringify(
            { schemaVersion: 1, command: "skill-install", target: result.target, path: result.path, wrote: result.wrote, updated: result.updated },
            null,
            2,
          ),
        );
      } else {
        writeOut(`${result.updated ? "Updated" : "Wrote"} ${result.path}`);
        if (MARKED_TARGETS.includes(result.target)) {
          writeErr("Embedded the pman section between pman markers (surrounding content preserved).");
        }
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof SkillError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "ui") {
    try {
      const url = await startUi({ port: opts.port, open: !opts.noOpen, root: opts.root });
      writeOut(`pman ui serving ${url} (Ctrl+C to stop)`);
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof UiError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "todo") {
    try {
      return await todoFlow(db, opts);
    } catch (error) {
      if (error instanceof TodoError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "board") {
    try {
      if (isInteractive() && !opts.json) {
        await interactiveBoard({ project: opts.project, all: opts.all, root: opts.root });
        return EXIT_CODES.ok;
      }
      const result = runTodoList({ project: opts.project, all: opts.all, root: opts.root, status: "all" });
      if (opts.json) {
        const columns = (["backlog", "todo", "doing", "done"] as const).map((status) => {
          const columnTasks = result.tasks.filter((task) => task.status === status);
          return {
            status,
            count: columnTasks.length,
            tasks: columnTasks.map(taskToJson),
          };
        });
        writeOut(
          JSON.stringify(
            { schemaVersion: 1, command: "board", project: result.projectName, columns, summary: { total: result.tasks.length } },
            null,
            2,
          ),
        );
      } else {
        writeOut(formatBoardText(result.tasks, result.projectName));
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof TodoError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "rule") {
    try {
      return await ruleFlow(db, opts);
    } catch (error) {
      if (error instanceof RuleError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "rules") {
    try {
      const result = runRulesExport({ target: opts.target, root: opts.root, print: opts.print });
      if (opts.print) {
        writeOut(result.doc);
      } else if (opts.json) {
        writeOut(
          JSON.stringify(
            { schemaVersion: 1, command: "rules-export", target: result.target, path: result.path, wrote: result.wrote, updated: result.updated, count: result.count },
            null,
            2,
          ),
        );
      } else {
        writeOut(`${result.updated ? "Updated" : "Wrote"} ${result.path} (${result.count} rule(s))`);
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof RuleError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "setup") {
    try {
      const result = await runSetup({ project: opts.project, yes: opts.yes, root: opts.root, target: opts.target, skipSkill: false, skipRules: false });
      if (opts.json) {
        writeOut(
          JSON.stringify(
            { schemaVersion: 1, command: "setup", project: result.project, skills: result.skills, rules: result.rules },
            null,
            2,
          ),
        );
      } else {
        writeOut(formatSetupText(result));
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof SetupError || error instanceof SkillError || error instanceof RuleError || error instanceof InitError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
  }

  if (opts.command === "insight") {
    try {
      const report = await runInsight();
      if (opts.json) {
        writeOut(JSON.stringify(report, null, 2));
      } else {
        writeOut(formatInsightText(report));
      }
      return EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof InsightError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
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
    if (error instanceof DbVersionError || error instanceof SqliteBusyError) {
      writeErr(`pman: ${error.message}`);
      process.exitCode = EXIT_CODES.error;
      return;
    }
    if (isSqliteBusy(error)) {
      writeErr("pman: database is busy: another pman process is writing (retry in a moment).");
      process.exitCode = EXIT_CODES.error;
      return;
    }
    if (
      error instanceof InitError ||
      error instanceof NoteError ||
      error instanceof RecallError ||
      error instanceof SpecError ||
      error instanceof StackError ||
      error instanceof BriefError ||
      error instanceof SkillError ||
      error instanceof UiError ||
      error instanceof TodoError ||
      error instanceof RuleError ||
      error instanceof ScopeError
    ) {
      writeErr(`pman: ${error.message}`);
      process.exitCode = EXIT_CODES.error;
      return;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeErr(`pman: internal error: ${detail}`);
    process.exitCode = EXIT_CODES.internal;
  },
);
