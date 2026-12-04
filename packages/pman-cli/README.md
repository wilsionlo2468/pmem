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

## Options

| Option | Applies to | Description |
|---|---|---|
| `--root <dir>` | all | Operate on `<dir>` instead of the current directory. |
| `--project <name>` | init, update, rm | init: attach to project `<name>`; created from the template when missing. update/rm: scope to `<name>`. |
| `--start-date <date>` | init | Project start date `YYYY-MM-DD`. |
| `--description <text>` | init | Project description. |
| `--status <text>` | init | Project status (template default: `active`). |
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
| `2` | Error — bad usage, not a git repository, or invalid input. |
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
