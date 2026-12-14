#!/usr/bin/env node
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { openDb, DbVersionError, SqliteBusyError, isSqliteBusy, listTasksByProject } from "./db.js";
import { resolveContext, NOT_REGISTERED_HINT } from "./context.js";
import { runInit, InitError, type InitOptions } from "./init.js";
import { writeUnregisteredHint } from "./ls.js";
import { buildLsReportWithStatus, formatLsTextWithStatus, runAttention, formatAttentionText } from "./ls.js";
import { buildStatusReport, formatStatusText } from "./status.js";
import { inspectGitState } from "./git.js";
import { runRm, RmError, type RmOutcome } from "./rm.js";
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
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { formatSpecGateText, runSpecGate, toGateReport, SpecGateError, type GateEvaluation } from "./specgate.js";
import { compareRequirements, formatContractError, SPEC_DIR, type Requirement } from "./specfiles.js";
import { runBrief, BriefError, formatBriefText } from "./brief.js";
import { runSkillInstall, SkillError, SKILL_TARGETS, MARKED_TARGETS, type SkillTarget } from "./skill.js";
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
import { isInteractive, selectList, openInEditor, stripTemplateComments } from "./interactive.js";
import { ScopeError } from "./scope.js";
import { NOTE_KINDS, NOTE_SOURCES, getSpecById, getTaskById, getRuleById, getProjectByName, isEmptyShell, deleteProject, type NoteKind, type NoteSource } from "./db.js";
import { canPrompt, confirm } from "./prompt.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

class CliError extends Error {}

const COMMANDS = ["init", "ls", "status", "update", "rm", "note", "recall", "spec", "brief", "skill", "todo", "rule", "rules", "setup", "version", "help"] as const;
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
  board: boolean;
  attention: boolean;
  documents: boolean;
  priority?: string;
  assignee?: string;
  all: boolean;
  positional: string[];
  yes: boolean;
  json: boolean;
  ci: boolean;
  help: boolean;
  version: boolean;
}

const HELP_SHORT = `pman - project manager: project memory for humans and agents.

Usage:
  pman [command] [options]
  pman help            Full manual: every command and option

The workflow: set up once with "setup", open every session with "brief",
write back with "note / todo", and let "spec check --ci" gate what blocks.

Commands:
  setup                Register this repo + install agent docs + export rules
  brief                THE session opener: repos, spec gate, open work, notes
  n <text>             Quick capture anywhere (lands in inbox outside a repo)
  note add/rm          Record / delete project memory (decision, fact)
  recall [query]       Full-text recall of notes (FTS)
  todo add/ls/mv/done/rm   Tasks; todo ls --board renders the kanban
  spec ls/show/check   Specs in the repo: requirements, and the gate (--ci
                       exits 2 on any blocker)
  spec add/update/rm   Legacy: registered documents pman watches for changes
  rule add/ls/rm       Project rules; rules export renders agent files
  skill install        Agent skill docs (claude/agents/copilot/generic)
  ls [--attention]     Every project's running status; --attention = today's list
  status               Current directory's project/repo context
  update / rm          Refresh repo info / unregister (asks to confirm)
  init                 Register the current repo only

Global options:
  --project <name>     Scope to a project (init/setup: attach to it)
  --all                Cross-project scope (recall, todo, spec ls --documents)
  --root <dir>         Operate on <dir> instead of the current directory
  --yes, -y            Never prompt; required for rm outside a terminal
  --json               Machine-readable stdout (schemaVersion included)
  -h, --help           This summary
  -v, --version        Show version

Exit codes: 0 ok | 1 not registered | 2 usage error, not a git repository, or
spec-check blocker under --ci | 3 internal
stdout carries results only; prompts and hints go to stderr.
`;

const HELP_FULL = `pman - full manual: every command and option.

Quick summary: pman -h

Usage:
  pman [command] [options]

With no command, pman resolves the current directory: registered repos get a
status summary; unregistered repos are offered registration (interactive
sessions only).

The workflow in one line: set up once with "setup", open every session with
"brief", write back with "note / todo", and let "spec check --ci" gate what
blocks.

Commands:
  ls [query] [--attention]
     Cross-project running status: per project - repos, open/doing tasks,
     spec drift, git activity, uncommitted files; then its repos. The
     current repo is marked. Optional filter on project/repo names.
     --attention: what needs attention today across every project (spec
     drift, dirty worktrees, unpushed/behind repos, stale repos, tasks
     stuck in doing). Deterministic thresholds (90d/14d).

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
         THE status surface: project metadata, repos, the spec gate
         (blockers, warnings, next fixes), registered documents, open work
         (tasks + rules), recent notes (decisions first), and the agent
         write-back contract. Deterministic output; --json carries
         schemaVersion 1.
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
         Record a project memory: decision (default) or fact. event/say are
         legacy kinds - existing notes stay readable and recallable, but new
         notes no longer accept them.
         Without text in a terminal: opens $EDITOR with a template, then a
         kind picker (git-commit style). Non-interactive requires <text>.
  note rm <id>
         Delete a note by id (confirmation / --yes like rm).
  todo add <title> [--status S] [--priority P] [--assignee A]
         Create a task for the context project. Status: backlog | todo
         (default) | doing | done. Priority: low | normal | high (default).
  todo ls [query] [--status S|--status all] [--board]
         List tasks (priority first). S filters one column; default: all.
         --board renders the kanban projection instead (side-by-side
         backlog | todo | doing | done); bare "pman todo --board" is sugar.
  todo mv <id> <status>
         Move a task to another column.
  todo done <id> / todo rm <id>
         Complete a task / delete it (confirmation / --yes).
  spec add <path> [...] [--title T]        (legacy: registered documents)
         Register (or re-baseline) a document so brief can report later
         changes. The file must live inside a registered repo; content is
         hashed (sha256) as the baseline. Never register a spec file.
  spec update <id>
         Re-baseline one registered document after an intentional
         (human-reviewed) edit.
  spec rm <id>
         Remove a document registration (confirmation / --yes like rm).

Spec files:
  docs/specs/*.md hold requirements. A requirement is a heading that starts
  with an ID ("### R-007 Streamable HTTP transport") whose body holds
  list-item fields: Source (user | incident | compliance | nfr [+ detail]),
  Priority (P0 | P1 | P2), Status (accepted | implemented | verified |
  dropped), Acceptance (nested list), plus optional Owner, Test / CI /
  Report (repo paths that must exist) and Manual. A P0 counts as verified
  only with Test, CI or Report evidence. Any heading ends a requirement.

Guardrails:
  spec check [path...] [--project P] [--ci]
         THE gate. Reads spec files and git state; never the registry unless
         --project widens the scope to every repo of a project. Without a
         flag the scope is the worktree containing the current directory,
         registered or not. Prints blockers, then warnings. With --ci: exit
         code 2 on any blocker, an empty set included.
  spec ls [query] [--project P]
         List requirements, P0 first. The query matches ID, title, source.
  spec show <ID>
         Print one requirement: body, evidence paths, and the open tasks
         whose title mentions its ID.
  spec ls --documents [query] [--all]
         Legacy: list registered documents with change status
         (ok / changed / missing).

Registry maintenance:
  update [options]
         Re-inspect registered repos and refresh url/branch/name from git.
  rm <repo> | rm --project <name>
         Unregister a repo (by path or unique name) or delete a whole project
         with its repos. Requires confirmation, or --yes non-interactively.

Note kinds: decision | fact (new notes); event | say (legacy, readable and recallable)
Note sources: human | agent | cli

Options:
  --root <dir>            Operate on <dir> instead of the current directory
  --project <name>        init/setup: attach to project <name> (created from
                          the template when missing); update/rm: scope to
                          <name>; note/recall/brief: project scope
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
  --board                 todo ls: kanban projection (columns with counts)
  --attention             ls: cross-project needs-attention list instead of
                          the per-project status view
  --ci                    spec check: exits 2 on any blocker (gate)
  --documents             spec ls: list registered documents (legacy) instead
                          of requirements
  --all                   recall: search every project, not just the context;
                          todo / spec ls --documents: scope to every project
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
  2  error - bad usage, not a git repository, invalid input, or a blocker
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
  const opts: Options = { all: false, positional: [], yes: false, json: false, ci: false, print: false, board: false, attention: false, documents: false, help: false, version: false };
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
      case "--board":
        opts.board = true;
        break;
      case "--attention":
        opts.attention = true;
        break;
      case "--documents":
        opts.documents = true;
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
  const specSub = opts.command === "spec" ? opts.positional[0] : undefined;
  if (opts.documents && specSub !== "ls") {
    throw new CliError("--documents applies to `pman spec ls` only (it lists registered documents).");
  }
  if (opts.all && readsRequirements(opts)) {
    throw new CliError("--all applies to registered documents only; the spec gate checks one worktree or one project (--project <name>).");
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
      if (sub !== "add" && sub !== "ls" && sub !== "rm" && sub !== "check" && sub !== "update" && sub !== "show") {
        throw new CliError(`Unknown spec subcommand: ${sub ?? "(none)"} (expected: add, ls, show, check, update, rm)`);
      }
      if (sub === "add" && pos.length < 2) throw new CliError("Missing spec path (usage: pman spec add <path> [...])");
      if (sub === "ls" && pos.length > 2) throw new CliError(`Unexpected argument: ${pos[2]}`);
      if (sub === "rm" && pos.length !== 2) throw new CliError("Missing spec id (usage: pman spec rm <id>)");
      if (sub === "update" && pos.length !== 2) throw new CliError("Missing spec id (usage: pman spec update <id>)");
      if (sub === "show" && pos.length !== 2) throw new CliError("Missing requirement id (usage: pman spec show <ID>)");
      break;
    }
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
          items: ["decision", "fact"],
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

/** Spec commands that read the repo, not the registry: check, show, and ls without --documents. */
function readsRequirements(opts: Options): boolean {
  if (opts.command !== "spec") return false;
  const sub = opts.positional[0];
  return sub === "check" || sub === "show" || (sub === "ls" && !opts.documents);
}

function evidenceExists(root: string | undefined, evidence: Requirement["evidence"][number]): boolean | null {
  if (evidence.key === "manual" || root === undefined) return null;
  const path = evidence.key === "ci" ? (evidence.path.split("#")[0] ?? "") : evidence.path;
  return path.length > 0 && existsSync(resolve(root, path));
}

function requirementJson(requirement: Requirement, rootOf: (repo: string) => string | undefined): Record<string, unknown> {
  const root = rootOf(requirement.repo);
  return {
    id: requirement.id,
    title: requirement.title,
    file: requirement.file,
    line: requirement.line,
    repo: requirement.repo,
    source: requirement.source ?? null,
    priority: requirement.priority ?? null,
    status: requirement.status ?? null,
    owner: requirement.owner ?? null,
    acceptance: requirement.acceptance,
    evidence: requirement.evidence.map((evidence) => ({
      key: evidence.key,
      path: evidence.path,
      exists: evidenceExists(root, evidence),
    })),
  };
}

/** Open tasks whose title mentions a requirement ID; empty when no registry resolves. */
function tasksMentioning(id: string, evaluation: GateEvaluation, opts: Options): { id: number; title: string; status: string }[] {
  try {
    const db = openDb();
    const projectId =
      evaluation.scope.project !== null
        ? opts.project === undefined
          ? undefined
          : getProjectByName(db, opts.project)?.id
        : resolveContext(db, opts.root).repo?.project_id;
    if (projectId === undefined) return [];
    const mention = new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    return listTasksByProject(db, projectId)
      .filter((task) => task.status !== "done" && mention.test(task.title))
      .map((task) => ({ id: task.id, title: task.title, status: task.status }));
  } catch {
    // no registry to consult: the requirement alone is still a complete answer
    return [];
  }
}

/** `spec check`, `spec ls`, `spec show`: the repo-only spec surface. The registry is opened only by `--project`. */
async function specGateFlow(opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  const evaluation = await runSpecGate({
    root: opts.root,
    project: opts.project,
    paths: sub === "check" ? opts.positional.slice(1) : undefined,
  });
  const roots = new Map(evaluation.scope.repos.map((repo) => [repo.name, repo.path]));
  const rootOf = (repo: string) => roots.get(repo);

  if (sub === "check") {
    writeOut(opts.json ? JSON.stringify(toGateReport(evaluation), null, 2) : formatSpecGateText(evaluation));
    return opts.ci && evaluation.summary.blockers > 0 ? EXIT_CODES.error : EXIT_CODES.ok;
  }

  if (sub === "ls") {
    const query = opts.positional[1]?.toLowerCase();
    const all = evaluation.parsed.requirements;
    const requirements = (
      query === undefined || query.length === 0
        ? all
        : all.filter(
            (requirement) =>
              requirement.id.toLowerCase().includes(query) ||
              requirement.title.toLowerCase().includes(query) ||
              (requirement.source ?? "").toLowerCase().includes(query),
          )
    ).sort(compareRequirements);
    const scope = { project: evaluation.scope.project, repos: evaluation.scope.repos.map((repo) => repo.name) };
    if (opts.json) {
      writeOut(
        JSON.stringify(
          {
            schemaVersion: 1,
            command: "spec-requirements",
            scope,
            requirements: requirements.map((requirement) => requirementJson(requirement, rootOf)),
            errors: evaluation.parsed.errors.map((error) => ({
              repo: error.repo,
              file: error.file,
              line: error.line,
              requirement: error.requirement ?? null,
              message: error.message,
            })),
            summary: { count: requirements.length, p0: requirements.filter((requirement) => requirement.priority === "P0").length },
          },
          null,
          2,
        ),
      );
      return EXIT_CODES.ok;
    }
    if (requirements.length === 0) {
      writeOut(`No requirements for ${evaluation.scope.label}.`);
      writeOut(`Write a spec under ${SPEC_DIR}/: a heading "### R-001 <title>" plus Source, Priority, Status and Acceptance.`);
    } else {
      writeOut(`Requirements for ${evaluation.scope.label}:`);
      for (const requirement of requirements) {
        const where = evaluation.scope.repos.length > 1 ? `${requirement.repo}/` : "";
        writeOut(
          `  ${requirement.id.padEnd(10)} ${(requirement.priority ?? "?").padEnd(2)}  ${(requirement.status ?? "?").padEnd(11)} ${requirement.title}  (${where}${requirement.file}:${requirement.line})`,
        );
      }
      const p0 = requirements.filter((requirement) => requirement.priority === "P0").length;
      writeOut(`Total: ${requirements.length} requirement(s), ${p0} P0`);
    }
    for (const error of evaluation.parsed.errors) writeOut(`  ! ${error.repo ? `${error.repo}/` : ""}${formatContractError(error)}`);
    return EXIT_CODES.ok;
  }

  // sub === "show"
  const id = opts.positional[1]!;
  const requirement = evaluation.parsed.requirements.find((entry) => entry.id === id);
  if (!requirement) {
    writeErr(`No requirement ${id} in scope (${evaluation.scope.label}).`);
    return EXIT_CODES.error;
  }
  const tasks = tasksMentioning(id, evaluation, opts);
  const root = rootOf(requirement.repo);
  if (opts.json) {
    writeOut(
      JSON.stringify(
        { schemaVersion: 1, command: "spec-show", requirement: { ...requirementJson(requirement, rootOf), body: requirement.body }, tasks },
        null,
        2,
      ),
    );
    return EXIT_CODES.ok;
  }
  const fields = [
    `Priority: ${requirement.priority ?? "?"}`,
    `Status: ${requirement.status ?? "?"}`,
    requirement.owner ? `Owner: ${requirement.owner}` : null,
    requirement.source ? `Source: ${requirement.source}` : null,
  ].filter(Boolean);
  writeOut(`${requirement.id} ${requirement.title}  (${requirement.file}:${requirement.line})`);
  writeOut(fields.join("  "));
  if (requirement.body.length > 0) {
    writeOut("");
    writeOut(requirement.body);
  }
  if (requirement.evidence.length > 0) {
    writeOut("");
    writeOut("Evidence:");
    for (const evidence of requirement.evidence) {
      const state = evidenceExists(root, evidence);
      writeOut(`  ${evidence.key}: ${evidence.path}${state === null ? "" : state ? "  (found)" : "  (missing)"}`);
    }
  }
  writeOut("");
  if (tasks.length === 0) {
    writeOut(`Tasks mentioning ${id}: none`);
  } else {
    writeOut(`Tasks mentioning ${id}: ${tasks.map((task) => `#${task.id} "${task.title}" [${task.status}]`).join(", ")}`);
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
    project: task.project_name,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

type TaskWithProjectJson = import("./db.js").TaskWithProject;

/** Kanban projection of the tasks table: todo ls --board (todo --board sugar). */
function renderTodoBoard(opts: Options): ExitCode {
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
}

async function todoFlow(db: DatabaseSync, opts: Options): Promise<ExitCode> {
  const sub = opts.positional[0];
  if (sub === undefined) {
    if (opts.board) return renderTodoBoard(opts);
    throw new CliError("Missing todo subcommand (usage: pman todo add|ls|mv|done|rm)");
  }
  if (sub === "add") {
    const task = runTodoAdd({
      title: opts.positional.slice(1).join(" "),
      status: opts.status,
      priority: opts.priority,
      assignee: opts.assignee,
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
    if (opts.board) return renderTodoBoard(opts);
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
    writeOut(HELP_SHORT);
    return EXIT_CODES.ok;
  }
  if (opts.version) {
    writeOut(getVersion());
    return EXIT_CODES.ok;
  }
  if (opts.command === "help") {
    writeOut(HELP_FULL);
    return EXIT_CODES.ok;
  }
  if (opts.command === "version") {
    writeOut(getVersion());
    return EXIT_CODES.ok;
  }

  if (opts.command === undefined) {
    return defaultFlow(opts);
  }

  // the spec gate runs before the registry is opened: it must give the same
  // verdict in an unregistered directory and on a machine without a registry
  if (opts.command === "spec" && readsRequirements(opts)) {
    try {
      return await specGateFlow(opts);
    } catch (error) {
      if (error instanceof SpecGateError || error instanceof CliError) {
        writeErr(error.message);
        return EXIT_CODES.error;
      }
      throw error;
    }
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
    if (opts.attention) {
      const report = await runAttention(db);
      writeOut(opts.json ? JSON.stringify(report, null, 2) : formatAttentionText(report));
      return EXIT_CODES.ok;
    }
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
      if (isEmptyShell(db, projectId)) {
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

  if (opts.command === "brief") {
    try {
      const report = await runBrief({ project: opts.project, root: opts.root, limit: opts.limit });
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
      const result = await runSkillInstall({ target: opts.target, root: opts.root, print: opts.print });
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
      error instanceof BriefError ||
      error instanceof SkillError ||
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
