# pman (pman-cli)

> Project manager: a persistent registry of your projects and their repos.

`pman` keeps one SQLite database of every project you run and every repo it
contains — names, descriptions, start dates, remote URLs, branches. One project
can span many repos. No config files inside your repos, no cloud, no daemon:
just `pman.db` in your home directory.

Built for people (and agents) who juggle multiple repos per product and want a
single command to answer "where is everything and when did it start?".

## Install

```bash
npm i -g pman-cli   # installs the `pman` command
```

Requires Node.js >= 22.5 (built-in `node:sqlite`). Zero runtime dependencies.

## Quick start

```bash
cd path/to/your/repo

pman                 # context view: unregistered? it offers to init (interactive)
pman init            # register this repo; creates a project from the template
pman ls              # all projects with their repos, current one marked
pman ls frag         # filtered: only projects/repos matching "frag"
pman status          # project context + worktree state of this directory
pman show my-product # full project detail
pman update          # refresh url/branch from git for every registered repo
pman rm old-repo     # unregister (asks for confirmation in a terminal)
pman rm --project old-product --yes   # remove a whole project non-interactively
```

Non-interactive (scripts, agents):

```bash
pman init --yes                                   # template defaults, no prompts
pman init --project my-product --yes              # attach to (or create) a project
pman init --project my-product \
  --start-date 2026-01-15 \
  --description "Main product" \
  --status active --yes
```

## Commands

| Command | Description |
|---|---|
| `pman brief` | One-command session opener for humans and agents: project metadata, repos, specs with drift status, stack overview, recent notes (decisions first), and the agent write-back contract. Deterministic; `--json` carries schemaVersion 1. |
| `pman skill install` | Generate an agent skill document for this repo: session-start instructions, the write-back contract, and an embedded `pman brief` snapshot (agents work without pman installed). Targets: `claude` → `.claude/skills/pman/SKILL.md` (default), `agents`/`opencode` → `AGENTS.md`, `copilot` → `.github/copilot-instructions.md`, `generic` → `.pman/SKILL.md`. Shared files embed the doc in an idempotent marked section. `--print` previews without writing. |
| `pman todo add <title>` | Create a task (`--status backlog/todo/doing/done`, `--priority low/normal/high`, `--assignee`, `--links`). Project resolved from context or `--project`. |
| `pman todo ls [query]` | List tasks, priority first; `--status` filters one column or `all` (default). |
| `pman todo mv <id> <status>` / `todo done <id>` | Move a task between columns / complete it. |
| `pman todo rm <id>` | Delete a task (confirmation / `--yes`). |
| `pman board` | Text kanban: side-by-side `backlog \| todo \| doing \| done`, priority-sorted; `--json` gives columns with counts. |
| `pman rule add <text>` | Record a project rule (constraint every session must follow); `--tags a,b`. |
| `pman rule ls / rule rm <id>` | List / delete rules. |
| `pman rules export` | Render rules into agent instruction files with an idempotent marked section: `CLAUDE.md` (claude), `AGENTS.md` (agents/opencode), `.github/copilot-instructions.md` (copilot), `.pman/rules.md` (generic). `--print` previews. |
| `pman ui` | Read-only web dashboard (localhost): project sidebar, repos, specs with drift badges, stack overview, notes timeline with kind filters. `--port` (default 7800, `0` = free port), `--no-open` for headless. JSON API mirrors CLI reports. |
| `pman` (no command) | Resolve the current directory: registered → status summary; unregistered → offer init (interactive) or hint (non-interactive, exit 1). Works from any subdirectory of a registered repo. |
| `pman init` | Register the current repo and attach it to a project. `--project` selects/creates the target. |
| `pman ls [query]` | List projects with their repos; optional case-insensitive filter on project/repo names; `(current)` marks this directory's repo. |
| `pman status` | Show the project/repo context of the current directory, including worktree state (changed files, ahead/behind upstream, last commit). |
| `pman show <name>` | Full detail of one project: metadata and every registered repo. |
| `pman update` | Re-inspect registered repos and refresh url/branch/name from git. Scope with `--project <name>`. |
| `pman rm <repo>` | Unregister a repo (by path or unique name; ambiguous names list their paths). Requires confirmation, or `--yes` non-interactively. |
| `pman rm --project <name>` | Delete a whole project and unregister all its repos. Same confirmation rules. |
| `pman note add <text>` | Record a project memory: `--kind decision` (default) / `fact` / `event` / `say`, `--tags a,b`, `--source human/agent/cli`. Project resolved from the current directory or `--project`. |
| `pman note rm <id>` | Delete a note by id (confirmation / `--yes`). |
| `pman recall [query]` | Full-text recall over notes (FTS5, text + tags). Without a query: most recent notes. Scope: current project, `--project <name>`, or `--all` for cross-project memory. Filters: `--kind`, `--tag`, `--since`, `--limit`. |
| `pman spec add <path> [...]` | Register spec documents (must live inside a registered repo). Title comes from `--title`, the first markdown heading, or the file name. Content is sha256-hashed as the staleness baseline. Re-adding a path re-baselines it. |
| `pman spec ls [query]` | List registered specs with staleness status (`ok` / `changed` / `missing`); filter on path/title/repo. |
| `pman spec check` | Verify every spec in scope against its registered hash. Report only by default; add `--ci` for a gate: deterministic output, exit 2 on any drift. |
| `pman spec update <id>` | Re-baseline one spec after an intentional edit. |
| `pman spec rm <id>` | Remove a spec registration (confirmation / `--yes`). |
| `pman stack` | Tech stack overview per repo from manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`): languages, frameworks, package managers (from lockfiles). Best-effort and read-only; never stored. |
| `pman sbom` | CycloneDX 1.5 SBOM built from lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `go.sum`, `Cargo.lock`, `poetry.lock`, `uv.lock`). Deduplicated, sorted, deterministic under `--ci`. `--out <file>` writes it to disk. |

## Options

| Option | Applies to | Description |
|---|---|---|
| `--root <dir>` | all | Operate on `<dir>` instead of the current directory. |
| `--project <name>` | init, update, rm, note, recall, spec, stack, sbom | init: attach to project `<name>`; created from the template when missing. update/rm: scope to `<name>`. note/recall/spec/stack/sbom: explicit project scope. |
| `--start-date <date>` | init | Project start date `YYYY-MM-DD`. |
| `--description <text>` | init | Project description. |
| `--status <text>` | init | Project status (template default: `active`). |
| `--all` | recall, spec, stack, sbom | Scope to every project (cross-project recall / repo-wide aggregation). |
| `--title <text>` | spec add | Override the spec title (default: first markdown heading, else file name). |
| `--out <file>` | sbom | Write the CycloneDX document to `<file>`. |
| `--format <format>` | sbom | Output format (default: `cyclonedx`). |
| `--ci` | spec check, sbom | Deterministic output; `spec check --ci` exits 2 when any spec changed or is missing (gate); `sbom --ci` omits the wall-clock timestamp. |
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

## Stack overview and SBOM

`pman stack` answers "what is this project built with" straight from the
manifests, aggregated across every repo of the project; `pman sbom` produces a
standards-compliant CycloneDX 1.5 inventory from the lockfiles:

```bash
pman stack                       # per-repo manifests + project-level overview
pman stack --json                # schemaVersion 1
pman sbom --json                 # raw CycloneDX document on stdout
pman sbom --out bom.cdx.json --ci  # deterministic file for pipelines
```

Both are read-only and best-effort: unknown manifests are skipped, never
guessed. `sbom --ci` derives the serial number from the sorted component list
and omits the timestamp, so identical inputs produce byte-identical output.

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
