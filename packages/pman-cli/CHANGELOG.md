# pman-cli

## 1.0.0

### Major Changes

- 9a75337: Specs live in the repo: `pman spec check` is the gate.

  `docs/specs/*.md` now hold requirements: a heading with an ID plus the fields `Source`, `Priority`, `Status`, `Acceptance` and optional `Owner` and evidence. `pman spec check` reads those files and git state only, so the same scope gives the same verdict on a laptop and in CI; with `--ci` it exits 2 on any blocker, an empty set included. `pman spec ls` lists requirements and `pman spec show <ID>` prints one. `pman brief` gains a Spec check section, and `pman ls --attention` splits blockers from warnings.

  **Breaking:** the `spec check --json` and `spec ls --json` shapes changed - they now carry requirements and gate findings, not registry rows.

  **Changed behavior:** `pman spec check` used to compare registered documents with their recorded hash and exit 2 on drift. That mechanism is now legacy. `pman spec add`, `pman spec update` and `pman spec rm` are unchanged, drift is reported as a warning by `pman brief` and `pman ls --attention`, and it never affects the gate. `pman spec ls` lists requirements (its `--json` carries `command: "spec-requirements"`); pass `--documents` for the old listing.

## 0.2.1

### Patch Changes

- bec0b94: Docs accuracy pass: generated agent docs and CHANGELOG.

  The generated agent skill docs (`pman skill install` / `pman setup`) now list only `decision` and `fact` as note kinds and mark `event`/`say` as legacy, matching the v0.10 gate (`note add --kind event` exits 2). The README now states which commands write files into a repo (`skill install`, `rules export`, `setup`): the registry itself never does. Adds `CHANGELOG.md` (history reconstructed back to 0.1.0) to the package.

- bec0b94: `pman ls` now shows the real worktree state of every project when two projects register the same worktree (for example a monorepo root and one of its packages). The first project listed used to claim the worktree, and the others showed `activity: unknown` with no uncommitted-file count. `ls --attention` is unchanged: it still reports one finding per worktree.
- bec0b94: `pman rm --project` now deletes the whole project: its notes, tasks, specs and rules are removed with it instead of staying in the database as invisible rows. The same guard now covers re-init: moving a repo to another project keeps the source project when it still has recorded state, instead of dropping it and orphaning that state. Only empty shells (no repos, no notes, no tasks, no specs, no rules) are dropped automatically.

## 0.2.0

### Minor Changes

- 2a1e9b8: v0.10 trim: cut back to the memory core (brief / note / recall / spec / rules / skill).
  Removed: `pman ui`, `pman stack`, `pman board` (+ the interactive kanban TUI), `pman insight`, `pman show`, and `todo add --links`. Brief drops the Stack section and the `stack` JSON key. Schema v5 drops `tasks.links`. Note kinds `event`/`say` are soft-deprecated: `note add` accepts only `decision|fact`; historical rows stay readable and recallable (`recall --kind` still filters them). The kanban projection lives on as `pman todo ls --board` (`pman todo --board` sugar); insight findings moved to `pman ls --attention` (same ordering, deterministic 90d/14d thresholds). Exit codes unchanged; stdout still carries results only.
  Help is now two-layer: `pman -h` is a one-page summary (workflow, one line per command, global flags); `pman help` is the full manual. A duplicated stale `ls` entry in the command list was removed.
  Also ships the changes recorded under 0.1.2 below, which was never published.

## 0.1.2

Never published to npm; listed for the record (shipped inside 0.2.0).

### Patch Changes

- 7a9da5b: `todo add --links` attaches free-text links to a task (removed again in 0.2.0).
- 7a9da5b: `pman rm` keeps a project that still has recorded state (notes, tasks, specs, rules) and drops a project left with nothing ("had nothing left").
- 7a9da5b: SQLite busy timeout raised from 5 s to 15 s; note writes retry once on `SQLITE_BUSY`.

## 0.1.1

### Patch Changes

- ecd89e6: `pman rm` fixes a project wipe: it takes either a repo or `--project <name>`, never both (removing a project unregisters all its repos). `spec ls --all` and `spec check --all` cover every project.
- ecd89e6: concurrent writers no longer fail fast: SQLite waits up to 5 s on a busy database, then reports `database is busy` instead of crashing.
- ecd89e6: recall finds CJK substrings; `spec add` refuses a symlink that escapes the repo; `help` and `version` work as commands.
- ecd89e6: stricter input: `init` refuses to run non-interactively without `--yes`; `--all` with `--project`, an invalid `--since`, and `update --project <unknown>` all exit 2; moving a repo's only registration to another project drops the emptied source project. Stack parsing fixes for `Cargo.toml` / `go.mod` (`stack` was removed in 0.2.0).

## 0.1.0

### Minor Changes

- 72379a3: First public release: project registry, quick capture (pman n), notes with FTS5
  recall, hash-gated specs with a CI drift gate, tasks + interactive kanban,
  rules with agent-file export, session-opener brief, agent skill docs for
  Claude/Copilot/OpenCode, read-only web dashboard, and cross-project insight.
  SQLite-backed, zero runtime dependencies, Node >= 22.5.
- 72379a3: pman refuses to open a database written by a newer schema version instead of touching it.

---

Entries up to and including 0.2.0 were reconstructed on 2026-12-09 from git
history and the npm publish log (the Changesets changelog was disabled when
they shipped): 0.1.0, 0.1.1 and 0.2.0 were published to npm on 2026-12-08.
npm also holds a `0.0.0-stage` build from that day, which predates 0.1.0 and
is not covered here. Later entries are generated by Changesets.
