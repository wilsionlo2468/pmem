# pman (pman-cli)

> Personal, local project manager: capture fast, see every project's running status, get meaningful insight.

`pman` keeps one SQLite database of every project you run and every repo it
contains — plus curated project state: specs (hash-gated), notes, rules, and
tasks. One project can span many repos. Local-first, no cloud, no daemon,
zero runtime dependencies.

The workflow in one line: **`pman ls` to see what's running, `pman insight`
for what needs attention, `pman n "<text>"` to capture in one shot, and
`spec check --ci` to guard specs.**

## Install

```bash
npm i -g pman-cli   # installs the `pman` command
```

Requires Node.js >= 22.5 (built-in `node:sqlite`). Zero runtime dependencies.

## Quick start

```bash
cd path/to/your/repo

pman setup           # one command: register this repo + make it agent-ready
pman ls              # every project's running status at a glance
pman insight         # what needs attention today (drift/dirty/stale/stuck)
pman n "idea: cache the API responses"   # quick capture, one shot
pman board           # interactive kanban (terminal)
pman spec check --ci # drift gate: exit 2 while any spec differs from baseline
```

Non-interactive (scripts, agents):

```bash
pman setup --project my-product --yes             # template defaults, no prompts
pman brief --json                                 # deterministic machine output
```

## Commands

### Set up once

| Command | Description |
|---|---|
| `pman setup` | One-shot agent-readiness: register the repo (when missing), install skill docs (`claude` + `agents` + `copilot` by default; `--target` limits), export rules (when any exist). Idempotent. |
| `pman init` | Register the current repo and attach it to a project only. `--project` selects/creates the target. |
| `pman rule add <text>` | Record a project rule (constraint every session must follow); `--tags a,b`. |
| `pman rule ls / rule rm <id>` | List / delete rules. |
| `pman rules export` | Render rules into agent instruction files with an idempotent marked section: `CLAUDE.md` (claude), `AGENTS.md` (agents/opencode), `.github/copilot-instructions.md` (copilot), `.pman/rules.md` (generic). `--print` previews. |

### Session opener

| Command | Description |
|---|---|
| `pman brief` | THE status surface: project metadata, repos, specs with drift status, stack overview, open work (tasks + rules), recent notes (decisions first), and the agent write-back contract. Deterministic; `--json` carries schemaVersion 1. |
| `pman recall [query]` | Full-text recall over notes (FTS5, text + tags). Without a query: most recent notes. Scope: current project, `--project <name>`, or `--all`. Filters: `--kind`, `--tag`, `--since`, `--limit`. |

### Write back during a session

| Command | Description |
|---|---|
| `pman note add` | Record a project memory: `--kind decision` (default) / `fact` / `event` / `say`, `--tags a,b`, `--source human/agent/cli`. **In a terminal without text:** opens `$EDITOR` with a template (git-commit style) then a kind picker. |
| `pman note rm <id>` | Delete a note by id (confirmation / `--yes`). |
| `pman todo` | **Interactive kanban** (terminal): single-key hotkeys — `n` new, `d` done, `m` move, `v` view, `x` delete — arrows navigate, `/` filter, Enter opens the action menu, `q` quits. Repaints after every action. |
| `pman todo add <title>` | Create a task (`--status backlog/todo/doing/done`, `--priority low/normal/high`, `--assignee`, `--links`). |
| `pman todo ls [query]` | List tasks, priority first; `--status` filters one column or `all` (default). |
| `pman todo mv <id> <status>` / `todo done <id>` | Move a task between columns / complete it. |
| `pman todo rm <id>` | Delete a task (confirmation / `--yes`). |
| `pman spec add <path> [...]` | Register spec documents (must live inside a registered repo). Title comes from `--title`, the first markdown heading, or the file name. Content is sha256-hashed as the staleness baseline. Re-adding a path re-baselines it. |
| `pman spec update <id>` | Re-baseline one spec after an intentional (human-reviewed) edit. |
| `pman spec rm <id>` | Remove a spec registration (confirmation / `--yes`). |

### Guardrails and views

| Command | Description |
|---|---|
| `pman spec check` | Verify every spec in scope against its registered hash. Report only by default; add `--ci` for a gate: deterministic output, exit 2 on any drift. |
| `pman spec ls [query]` | List registered specs with staleness status (`ok` / `changed` / `missing`). |
| `pman board` | Text kanban: **interactive picker in terminals** (same as bare `pman todo`); non-interactive: side-by-side `backlog \| todo \| doing \| done`, priority-sorted; `--json` gives columns with counts. |
| `pman ui` | Read-only web dashboard (localhost): project sidebar, repos, specs with drift badges, stack overview, notes timeline with kind filters. `--port` (default 7800, `0` = free port), `--no-open` for headless. JSON API: `/api/projects`, `/api/brief?project=`, `/api/notes?project=` (schemaVersion 1). |
| `pman stack` | Tech stack overview per repo from manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`): languages, frameworks, package managers (from lockfiles). Best-effort and read-only; never stored. |

### Agent integration

| Command | Description |
|---|---|
| `pman skill install` | Generate an agent skill document for this repo: session-start instructions, the write-back contract, and an embedded `pman brief` snapshot (agents work without pman installed). Targets: `claude` → `.claude/skills/pman/SKILL.md` (default), `agents`/`opencode` → `AGENTS.md`, `copilot` → `.github/copilot-instructions.md`, `generic` → `.pman/SKILL.md`. Idempotent marked sections in shared files. `--print` previews without writing. |

### Registry maintenance

| Command | Description |
|---|---|
| `pman` (no command) | Resolve the current directory: registered → status summary; unregistered → offer init (interactive) or hint (non-interactive, exit 1). Works from any subdirectory of a registered repo. |
| `pman ls [query]` | List projects with their repos; optional case-insensitive filter; `(current)` marks this directory's repo. |
| `pman status` | Show the project/repo context of the current directory, including worktree state (changed files, ahead/behind upstream, last commit). |
| `pman update` | Re-inspect registered repos and refresh url/branch/name from git. Scope with `--project <name>`. |
| `pman rm <repo>` / `pman rm --project <name>` | Unregister a repo or delete a whole project. Requires confirmation, or `--yes` non-interactively. |
| `pman show <name>` | **Deprecated** — superseded by `pman brief --project <name>`; will be removed before 1.0. |

## Options

| Option | Applies to | Description |
|---|---|---|
| `--root <dir>` | all | Operate on `<dir>` instead of the current directory. |
| `--project <name>` | init, setup, update, rm, note, recall, spec, stack, board, brief | init/setup: attach to project `<name>` (created from the template when missing). update/rm: scope to `<name>`. others: explicit project scope. |
| `--start-date <date>` | init | Project start date `YYYY-MM-DD`. |
| `--description <text>` | init | Project description. |
| `--status <text>` | init, todo | init: project status (template default: `active`). todo add: initial column (`todo`). todo ls: filter one column or `all` (default). |
| `--all` | recall, spec, stack, board | Scope to every project (cross-project recall / repo-wide aggregation). |
| `--title <text>` | spec add | Override the spec title (default: first markdown heading, else file name). |
| `--ci` | spec check | Deterministic output; exits 2 when any spec changed or is missing (gate). |
| `--target <target>` | skill install, rules export, setup | `claude` (default) / `agents` / `copilot` / `opencode` / `generic`. setup default: all three main surfaces. |
| `--priority <priority>` / `--assignee <name>` / `--links <ids>` | todo add | Task fields. |
| `--yes`, `-y` | all | Non-interactive: template defaults, never prompt; **required for `rm` outside a terminal**. |
| `--json` | all | Machine-readable JSON on stdout; includes `schemaVersion`. |
| `-h`, `--help` / `-v`, `--version` | — | Help / version. |

## Project memory

`pman` is not a session recorder. It stores **curated, structured, project-scoped
memories** — the durable facts a human or agent wants to remember about a
project, independent of any chat session:

| Kind | Use it for |
|---|---|
| `decision` | Choices with a rationale: "Chose Hono over Express", "Migrations stay manual" |
| `fact` | Conventions and constraints: "always use pnpm", "ports are assigned by infra" |
| `event` | What happened: "shipped v0.9", "migrated dataset to v2 format" |
| `say` | What someone (or some agent) said: commitments, warnings, requirements |

```bash
pman note add "Chose Hono over Express for routing" --kind decision --tags api,perf --source agent
pman recall hono                      # FTS5 search in the current project
pman recall "always use" --all        # cross-project memory
pman recall --kind decision --since 2026-12-01
pman recall --json                    # for tools and agents
```

Every note carries `source` (who wrote it), `created_at`, its project, and —
when recorded inside a registered repo — which repo it came from. Storage is
the same `pman.db` SQLite file; search is SQLite FTS5, so recall works offline
with zero dependencies.

## Specs

Specs are the "what did we agree to build" layer. Register the documents that
describe your project; pman hashes their content so drift is detectable:

```bash
pman spec add docs/requirements.md docs/architecture.md
pman spec ls                     # ok / changed / missing per spec
pman spec check --ci             # CI gate: exit 2 if any spec drifted
pman spec update 1               # re-baseline after an intentional edit
```

This pairs naturally with agent workflows: agents edit specs, humans review the
diff, `spec check --ci` fails until someone consciously re-baselines with
`spec update` (or re-runs `spec add`). The registry lives in `pman.db`; the
documents stay where they are — nothing is copied.

## Stack overview

`pman stack` answers "what is this project built with" straight from the
manifests, aggregated across every repo of the project:

```bash
pman stack                       # per-repo manifests + project-level overview
pman stack --json                # schemaVersion 1
```

Read-only and best-effort: unknown manifests are skipped, never guessed.

> SBOM generation was removed in v0.7: dedicated tools (`cyclonedx-npm`,
> `syft`) do it better, and pman stays focused on project memory.

## The default template

`pman init` fills missing project fields from a template so you can accept
defaults with Enter (or `--yes`) and refine later:

| Field | Template default |
|---|---|
| `name` | Directory basename (or `--project` value) |
| `description` | empty |
| `start_date` | Date of the repo's first commit, else today |
| `status` | `active` |

## Storage

One SQLite database (WAL mode), schema versioned via `user_version`:

| Platform | Location |
|---|---|
| Windows | `%APPDATA%\pman\pman.db` |
| macOS | `~/Library/Application Support/pman/pman.db` |
| Linux | `$XDG_DATA_HOME/pman/pman.db` (default `~/.local/share/pman`) |

Override the location with the `PMAN_HOME` environment variable (one directory).
Repos are keyed by absolute path (case-folded on Windows); re-running `pman init`
updates the registration instead of duplicating it. Nothing is ever written
inside your repos.

## Exit codes

Exit codes are API. They will not change in a major version.

| Code | Meaning |
|---|---|
| `0` | Success. |
| `1` | Context miss — current directory is not registered. |
| `2` | Error — bad usage, not a git repository, invalid input, or spec drift under `spec check --ci`. |
| `3` | Internal — unexpected failure (please report a bug). |

stdout carries results only; prompts and hints go to stderr. Prompts appear only
on interactive terminals (`--yes` forces the template path everywhere).

## Design contract

Same contract as every package in the pmem monorepo: documented exit codes,
`schemaVersion` on all JSON, results on stdout / noise on stderr, deterministic
non-interactive behavior (`--yes`), and no hidden writes (the only artifact is
the database in `PMAN_HOME`).

## License

MIT
