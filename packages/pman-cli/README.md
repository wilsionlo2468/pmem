# pman (pman-cli)

> Personal, local project manager: capture fast, see every project's running status, get meaningful insight.

`pman` keeps one SQLite database of every project you run and every repo it
contains — plus curated project state: notes, rules, and tasks. Specs live in
the repo as files of requirements; `pman spec check` turns them into blockers
and warnings. One project can span many repos. Local-first, no cloud, no
daemon, zero runtime dependencies.

The workflow in one line: **`pman ls` to see what's running (`ls --attention`
for what needs attention), `pman n "<text>"` to capture in one shot, and
`spec check --ci` to gate what blocks.**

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
pman n "idea: cache the API responses"   # quick capture, one shot
pman todo ls --board # kanban projection of open tasks
pman spec check --ci # the gate: exit 2 on any blocker (works before registration)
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
| `pman brief` | THE status surface: project metadata, repos, the spec gate (blockers, warnings, next fixes), registered documents, open work (tasks + rules), recent notes (decisions first), and the agent write-back contract. Deterministic; `--json` carries schemaVersion 1. |
| `pman recall [query]` | Full-text recall over notes (FTS5, text + tags). Without a query: most recent notes. Scope: current project, `--project <name>`, or `--all`. Filters: `--kind`, `--tag`, `--since`, `--limit`. |

### Write back during a session

| Command | Description |
|---|---|
| `pman note add` | Record a project memory: `--kind decision` (default) or `fact`, `--tags a,b`, `--source human/agent/cli`. event/say are legacy: existing notes stay readable and recallable, new notes don't accept them. **In a terminal without text:** opens `$EDITOR` with a template (git-commit style) then a kind picker. |
| `pman note rm <id>` | Delete a note by id (confirmation / `--yes`). |
| `pman todo add <title>` | Create a task (`--status backlog/todo/doing/done`, `--priority low/normal/high`, `--assignee`). |
| `pman todo ls [query]` | List tasks, priority first; `--status` filters one column or `all` (default); `--board` renders the kanban projection (side-by-side columns; bare `pman todo --board` is sugar). |
| `pman todo mv <id> <status>` / `todo done <id>` | Move a task between columns / complete it. |
| `pman todo rm <id>` | Delete a task (confirmation / `--yes`). |

### The spec gate

| Command | Description |
|---|---|
| `pman spec check [path...] [--project <name>]` | The gate. Reads spec files (`docs/specs/*.md`) and git state; never the registry unless `--project` widens the scope to every repo of a project. Scope without a flag: the worktree containing the current directory, registered or not. Prints blockers, then warnings. |
| `pman spec check --ci` | The gate as CI runs it: exit 2 on any blocker, an empty set included. Without `--ci` the report exits 0. |
| `pman spec ls [query]` | List requirements, P0 first then by ID. The query matches ID, title and source. `--json` carries `command: "spec-requirements"`. |
| `pman spec show <ID>` | One requirement: its body, evidence paths (found or missing), and the open tasks whose title mentions the ID. |

### Legacy: registered documents

| Command | Description |
|---|---|
| `pman spec add <path> [...]` | Register a document so `pman brief` can report later changes. Title comes from `--title`, the first markdown heading, or the file name. Content is sha256-hashed as the baseline. Never register a spec file: specs are reviewed as diffs. |
| `pman spec ls --documents [query]` | List registered documents with change status (`ok` / `changed` / `missing`). |
| `pman spec update <id>` / `pman spec rm <id>` | Re-baseline one after an intentional (human-reviewed) edit / remove a registration (confirmation / `--yes`). |

### Agent integration

| Command | Description |
|---|---|
| `pman skill install` | Generate an agent skill document for this repo: session-start instructions, the write-back contract, and an embedded `pman brief` snapshot (agents work without pman installed). Targets: `claude` → `.claude/skills/pman/SKILL.md` (default), `agents`/`opencode` → `AGENTS.md`, `copilot` → `.github/copilot-instructions.md`, `generic` → `.pman/SKILL.md`. Idempotent marked sections in shared files. `--print` previews without writing. |

### Registry maintenance

| Command | Description |
|---|---|
| `pman` (no command) | Resolve the current directory: registered → status summary; unregistered → offer init (interactive) or hint (non-interactive, exit 1). Works from any subdirectory of a registered repo. |
| `pman ls [query]` | Cross-project running status: repos, open/doing tasks, spec drift, git activity, uncommitted files; `(current)` marks this directory's repo. `--attention` prints the cross-project needs-attention list in two tiers: blockers (missing repo, no origin remote, spec blockers) and warnings (drift/dirty/behind/unpushed/stale/stuck, deterministic 90d/14d thresholds). |
| `pman status` | Show the project/repo context of the current directory, including worktree state (changed files, ahead/behind upstream, last commit). |
| `pman update` | Re-inspect registered repos and refresh url/branch/name from git. Scope with `--project <name>`. |
| `pman rm <repo>` / `pman rm --project <name>` | Unregister a repo or delete a whole project — its notes, tasks, specs and rules go with it. Requires confirmation, or `--yes` non-interactively. |

## Options

| Option | Applies to | Description |
|---|---|---|
| `--root <dir>` | all | Operate on `<dir>` instead of the current directory. |
| `--project <name>` | init, setup, update, rm, note, recall, spec, todo, brief | init/setup: attach to project `<name>` (created from the template when missing). update/rm: scope to `<name>`. others: explicit project scope. |
| `--start-date <date>` | init | Project start date `YYYY-MM-DD`. |
| `--description <text>` | init | Project description. |
| `--status <text>` | init, todo | init: project status (template default: `active`). todo add: initial column (`todo`). todo ls: filter one column or `all` (default). |
| `--all` | recall, todo, spec ls --documents | Scope to every project (cross-project recall / repo-wide aggregation). The spec gate takes `--project`, not `--all`. |
| `--documents` | spec ls | List registered documents (legacy) instead of requirements. |
| `--title <text>` | spec add | Override the document title (default: first markdown heading, else file name). |
| `--ci` | spec check | Exit 2 on any blocker (the gate). An empty set is a blocker. |
| `--target <target>` | skill install, rules export, setup | `claude` (default) / `agents` / `copilot` / `opencode` / `generic`. setup default: all three main surfaces. |
| `--priority <priority>` / `--assignee <name>` | todo add | Task fields. |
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
| `event` | *(legacy — readable and recallable, no longer accepted for new notes)* What happened: "shipped v0.9" |
| `say` | *(legacy — readable and recallable, no longer accepted for new notes)* What someone (or some agent) said: commitments, warnings |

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

A spec is a Markdown file in the repo stating what the system must do and how
far it has got. Spec files live in `docs/specs/` (one level, `.md` only;
`spec check <path...>` reads other paths instead). Split them by topic so each
file stays small. A spec without requirements is allowed: the gate ignores
prose.

A requirement is a heading that starts with an ID, followed by list-item
fields:

```markdown
# tokens

### R-001 Tokens are rotated
- Source: compliance (SOC2 CC6.1)
- Priority: P0
- Status: verified
- Owner: wilson
- Test: test/auth.test.ts

- Acceptance:
  - A token older than 7 days is rejected
```

- A requirement heading is an ATX heading whose text starts with an ID and
  whose body holds at least one field. An ID-like heading without fields
  (`## ADR-001 Use SQLite`) is prose. An ID is 1 to 10 upper-case letters or
  digits starting with a letter, a hyphen, then 1 to 6 digits; `R-7` and
  `R-007` are different IDs.
- The body runs to the next heading of any level. No sub-headings inside a
  requirement.
- A field is a top-level list item `- Key: value`. Keys are case-insensitive,
  values exact. A key-like item with an unknown key is prose; when a required
  field is missing, the error lists such items as possible typos.
- `Acceptance` carries its value as nested list items on the following lines.
- Fenced code blocks are skipped. BOM and CRLF are tolerated.

| Key | Required | Value |
|---|---|---|
| `Source` | yes | `user`, `incident`, `compliance` or `nfr`, optionally followed by free text |
| `Priority` | yes | `P0` (release blocker), `P1` (should ship), `P2` (backlog) |
| `Status` | yes | `accepted` (agreed, nothing shipped), `implemented` (code exists, acceptance unchecked), `verified`, `dropped` (ignored by the gate) |
| `Acceptance` | yes | one or more nested list items |
| `Owner` | no | a name or handle |
| `Test`, `CI`, `Report` | P0 when `verified` | repo-relative path that must exist; repeatable. `CI` may append `#job-id` |
| `Manual` | no | free text. Never counts for P0 |

`pman spec check` turns the files into findings:

| Finding | Level |
|---|---|
| Spec file cannot be parsed: bad value, missing required field, empty `Acceptance`, repeated key, duplicate ID, evidence path outside the repo | BLOCK |
| No requirement in scope | BLOCK |
| P0 that is `accepted` or `implemented` | BLOCK |
| P0 `verified` without an existing `Test`/`CI`/`Report` | BLOCK |
| Repo has no `origin` remote; repo directory not found (`--project`) | BLOCK |
| No CI config at the repo root (`.github/workflows/*.yml`, `.gitlab-ci.yml`, `.circleci/config.yml`, `azure-pipelines.yml`, `Jenkinsfile`) | WARN |
| Dirty worktree, unpushed commits, behind upstream | WARN |
| P1 without an `Owner` | WARN |

```bash
pman spec check            # report: blockers first, then warnings
pman spec check --ci       # the gate: exit 2 on any blocker
pman spec ls               # requirements, P0 first
pman spec show R-001       # body, evidence, tasks that mention it
```

```text
wasm-lab  spec check  (1 repo: wasm-lab; 4 requirements, 3 P0)
  BLOCK  p0-open    R-008 Module signing      P0 implemented
  BLOCK  p0-open    R-010 Release pipeline    P0 accepted, no owner
  WARN   unowned    R-006 Performance budget  P1 accepted, no owner
OFF TRACK: 2 blocker(s), 1 warning(s)
```

The gate reads the repo only, so the same scope gives the same verdict on a
laptop and in CI:

```yaml
- uses: actions/setup-node@v7
  with:
    node-version: 22
- run: npx --yes pman-cli@0.3.0 spec check --ci
```

Pin the version. The gate never runs evidence: whether a test really proves
the acceptance criteria is a review question. Downgrading P0 to P1, deleting a
requirement or flipping it to `verified` passes the gate; the PR diff is where
a reviewer catches it.

### Registered documents (legacy)

`pman spec add` records a document's hash so `pman brief` and `pman ls
--attention` can report later changes as a warning. Drift never affects the
gate. `pman spec ls --documents` lists them; `pman spec update <id>`
re-baselines one after a human-reviewed edit. The registry lives in `pman.db`;
the documents stay where they are — nothing is copied.

> SBOM generation was removed in v0.7, stack detection in v0.10: dedicated
> tools (`cyclonedx-npm`, `syft`, or just reading the manifests) do it
> better, and pman stays focused on project memory.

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
updates the registration instead of duplicating it. The registry itself never
writes inside your repos — the only files pman puts there are the agent docs
you explicitly generate with `skill install`, `rules export` or `setup`.

## Exit codes

Exit codes are API. They will not change in a major version.

| Code | Meaning |
|---|---|
| `0` | Success. |
| `1` | Context miss — current directory is not registered. |
| `2` | Error — bad usage, not a git repository, invalid input, or a blocker under `spec check --ci`. |
| `3` | Internal — unexpected failure (please report a bug). |

stdout carries results only; prompts and hints go to stderr. Prompts appear only
on interactive terminals (`--yes` forces the template path everywhere).

## Design contract

Same contract as every package in the pmem monorepo: documented exit codes,
`schemaVersion` on all JSON, results on stdout / noise on stderr, deterministic
non-interactive behavior (`--yes`), and no hidden writes (the registry's only
artifact is the database in `PMAN_HOME`; agent docs land in the repo only when
you run `skill install`, `rules export` or `setup`).

## Changelog

Release notes live in [CHANGELOG.md](CHANGELOG.md), generated by Changesets
from each change's summary. Entries up to 0.2.0 were reconstructed from git
history; later ones are written when a version is prepared.

## License

MIT
