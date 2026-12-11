# todo-ratchet

> TODO baseline gate: fail only on **new** TODOs, never on the existing ones.

Code review tools report absolute state — "this repo has 214 TODOs" — which is
useless as a gate: you cannot fix 214 TODOs in one PR, so nobody wires the check
up at all. `todo-ratchet` inverts the model:

1. Capture the current TODOs as a **baseline** (once, explicitly).
2. From then on, CI fails **only when a TODO is added** beyond the baseline.
3. Numbers only ever go down. The ratchet never turns.

This is the deterministic layer of AI code review: AI coding agents happily
leave fresh TODOs behind; this gate makes each one a visible, blocking, and
traceable event (`file:line:column`).

## Install

> **Not published yet.** The package is `private`, so `npm i -D todo-ratchet`
> and `npx todo-ratchet` fail until it ships. Until then, build this monorepo
> (`npm install`, `npm run build --workspace todo-ratchet`) and run
> `node packages/todo-ratchet/dist/cli.js <command>` wherever these docs say
> `todo-ratchet <command>`.

```bash
npm i -D todo-ratchet
# or run directly
npx todo-ratchet check
```

Requires Node.js >= 20. Zero runtime dependencies.

## Quick start

```bash
# 1. Accept the current state as the starting point (writes .todo-baseline.json)
todo-ratchet update-baseline

# 2. Commit the baseline file
git add .todo-baseline.json

# 3. Gate: exit code 1 if any NEW TODO appears
todo-ratchet check
```

GitHub Actions step:

```yaml
- name: TODO ratchet
  run: npx todo-ratchet check --ci
```

## Commands

| Command | Description |
|---|---|
| `todo-ratchet check` | Compare current TODOs against the baseline; fail on new ones. **Default command.** |
| `todo-ratchet scan` | List every TODO found in the tree (informational, always exits 0). |
| `todo-ratchet update-baseline` | Write current TODOs to the baseline file (accept current state). |

## Options

| Option | Applies to | Description |
|---|---|---|
| `--baseline <path>` | check, update-baseline | Baseline file path (default `.todo-baseline.json`, relative to `--root`). |
| `--root <dir>` | all | Directory to scan (default: current working directory). |
| `--tags <list>` | all | Comma-separated tags, case-sensitive (default `TODO,FIXME`). |
| `--json` | all | Machine-readable JSON on stdout; always includes `schemaVersion`. |
| `--ci` | all | Deterministic output: sorted, no color, no timestamps. |
| `--dry-run` | update-baseline | Preview what would be written without writing. |
| `-h`, `--help` | — | Show help. |
| `-v`, `--version` | — | Show version. |

## Exit codes

Exit codes are API. They will not change in a major version.

| Code | Meaning |
|---|---|
| `0` | Success — gate passed / command completed. |
| `1` | Gate failed — `check` found TODOs beyond the baseline. |
| `2` | Error — bad usage, or baseline file missing / malformed. |
| `3` | Internal — unexpected failure (please report a bug). |

stdout carries results only; diagnostics go to stderr.

## JSON output

All `--json` reports carry a top-level `schemaVersion` field (`1`).

`scan --json`:

```json
{
  "schemaVersion": 1,
  "command": "scan",
  "items": [
    { "id": "9d4f…", "file": "src/app.ts", "line": 12, "column": 5, "tag": "TODO", "text": "extract parser" }
  ],
  "summary": { "filesScanned": 42, "itemCount": 1 }
}
```

`check --json`:

```json
{
  "schemaVersion": 1,
  "command": "check",
  "passed": false,
  "added": [ { "id": "9d4f…", "file": "src/new.ts", "line": 4, "column": 3, "tag": "TODO", "text": "handle timeout" } ],
  "resolvedCount": 2,
  "baselineItemCount": 10,
  "currentItemCount": 9
}
```

`update-baseline --json` adds `written`, `baseline`, `itemCount`, `addedCount`, `resolvedCount`.

## Baseline file

`.todo-baseline.json` is committed to the repo and is part of the code review
surface — a PR that resolves TODOs shrinks it, a PR that adds TODOs must justify
them or update it deliberately.

```json
{
  "schemaVersion": 1,
  "items": [
    { "id": "9d4f…", "file": "src/app.ts", "tag": "TODO", "text": "extract parser" }
  ]
}
```

**Identity rule:** an item's `id` is a hash of `file + tag + text` — **not** the
line number. Moving code around does not fail the gate; editing the TODO text
creates a new item (and fails the gate on purpose: the comment changed, someone
should look at it).

## What counts as a TODO

- Tags are matched case-sensitively as whole words anywhere in a text file's line (default `TODO`, `FIXME`; extend via `--tags HACK,XXX`).
- Skipped: hidden files/directories (dot-prefixed), the ignored directories `node_modules`, `.git`, `dist`, `build`, `coverage`, `out`, `.cache`, symlinks, and binary files (NUL-byte probe on the first 4 KiB, plus a fixed list of binary extensions such as `.png`, `.pdf`, `.zip`; `.svg` is text and still scanned).
- The baseline file itself is excluded from scanning.
- Identical `file + tag + text` occurrences within a file are reported once.

## Design contract

Same contract as every package in the pmem monorepo: documented exit codes,
`schemaVersion` on all JSON, results on stdout / noise on stderr, deterministic
`--ci` output, dry-run for the writing command, delta-only reporting (the gate
decision never uses absolute counts — they are shown as context only), and every
finding traceable to `file:line:column`.

## How it compares

Scanners like `leasot` are **reporters** — they list all TODOs. `todo-ratchet`
is a **gate** — it answers one binary CI question: "did this change make the
TODO count go up?" Use both if you like; only one of them can be wired to fail a build on day one.

## License

MIT
