# repo-lens

> Spec-code drift gate: fail only on **new** broken references between your docs and your code.

Agent-era development works spec-first: write the spec, build the module, iterate.
The residue is not TODO comments — it is **docs that promise things the code does
not have**, and code that drifted away from what the docs say. The next session
(or the next reviewer, human or AI) reads the stale spec and pays for it.

`repo-lens` makes that drift a deterministic CI gate:

1. **Claims** are extracted from your docs (`.md`, `.mdx`, `.txt`): environment
   variable references and package-manager script invocations, each traced to
   `file:line:column`.
2. **Truth** is extracted from your code: env reads (`process.env`, `import.meta.env`,
   `Deno.env.get`), `.env.example` keys, workflow `secrets`/`vars`, and every
   `package.json` `scripts` block in the tree.
3. A claim with no truth match is **drift**. A baseline records the current drift;
   CI fails **only when new drift appears**. The ratchet never turns.

## Install

> **Not published yet.** The package is `private`, so `npm i -D repo-lens` and
> `npx repo-lens` fail until it ships. Until then, build this monorepo
> (`npm install`, `npm run build --workspace repo-lens`) and run
> `node packages/repo-lens/dist/cli.js <command>` wherever these docs say
> `repo-lens <command>`.

```bash
npm i -D repo-lens
# or run directly
npx repo-lens check
```

Requires Node.js >= 20. Zero runtime dependencies.

## Quick start

```bash
# 1. Accept the current drift as the starting point (writes .repo-lens-baseline.json)
repo-lens update-baseline

# 2. Commit the baseline file
git add .repo-lens-baseline.json

# 3. Gate: exit code 1 if any NEW spec-code drift appears
repo-lens check
```

GitHub Actions step:

```yaml
- name: Spec-code drift
  run: npx repo-lens check --ci
```

## Commands

| Command | Description |
|---|---|
| `repo-lens check` | Compare current drift against the baseline; fail on new items. **Default command.** |
| `repo-lens report` | List every unresolved claim found in the tree (informational, always exits 0). |
| `repo-lens update-baseline` | Write current drift to the baseline file (accept current state). |

## Options

| Option | Applies to | Description |
|---|---|---|
| `--baseline <path>` | check, update-baseline | Baseline file path (default `.repo-lens-baseline.json`, relative to `--root`). |
| `--root <dir>` | all | Directory to scan (default: current working directory). |
| `--kinds <list>` | all | Comma-separated contract kinds (default `env,script`). |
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
| `1` | Gate failed — `check` found drift beyond the baseline. |
| `2` | Error — bad usage, or baseline file missing / malformed. |
| `3` | Internal — unexpected failure (please report a bug). |

stdout carries results only; diagnostics go to stderr.

## Contracts (v1)

### `env`

- **Claim pattern:** `\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b` — UPPER_SNAKE_CASE with at
  least one underscore, found in doc files. The underscore requirement keeps prose
  artifacts (`URL`, `API`, `JSON`) out without a stopword list.
- **Truth:** `process.env.NAME`, `process.env["NAME"]`, `import.meta.env.NAME`,
  `Deno.env.get("NAME")` in any text file; `KEY=` lines in `.env.example` /
  `.env.sample` / `.env.template` (comments skipped); `secrets.NAME` and
  `vars.NAME` in `.github/workflows/*.yml`.
- Matching is case-sensitive.

### `script`

- **Claim patterns:** `npm|pnpm|yarn|bun run <name>` and bare lifecycle
  invocations `npm|pnpm|yarn|bun test|start|restart|stop` in doc files.
- **Truth:** the `scripts` object of every `package.json` found at any depth.

A claim is drift when no truth matches it. Drift identity is `hash(kind + claim)`
— **not** the mention location: rewording or moving docs does not fail the gate;
a claim that gains a code counterpart is resolved; a brand-new unbacked claim
fails the gate on purpose.

## JSON output

All `--json` reports carry a top-level `schemaVersion` field (`1`).

`check --json`:

```json
{
  "schemaVersion": 1,
  "command": "check",
  "passed": false,
  "added": [
    {
      "id": "9d4f…",
      "kind": "env",
      "claim": "REDIS_URL",
      "evidence": [ { "file": "docs/DEPLOYMENT.md", "line": 12, "column": 8, "excerpt": "Set REDIS_URL before starting the worker" } ]
    }
  ],
  "resolvedCount": 2,
  "baselineItemCount": 10,
  "currentItemCount": 9
}
```

`report --json` adds the full drift list and a `summary` block; `update-baseline
--json` adds `written`, `baseline`, `itemCount`, `addedCount`, `resolvedCount`.

## What is scanned

- Docs: `*.md`, `*.mdx`, `*.txt` — claims surface.
- Everything else (text files only): truth surface. Binary extensions and files
  with a NUL byte are skipped; `node_modules`, `.git`, `dist`, `build`,
  `coverage`, `out`, `.cache`, symlinks and hidden entries are skipped — except
  `.github` (workflow truth) and `.env.example`-style files (env truth).
- The baseline file itself is excluded from scanning.

## Design contract

Same contract as every package in the pmem monorepo: documented exit codes,
`schemaVersion` on all JSON, results on stdout / noise on stderr, deterministic
`--ci` output, dry-run for the writing command, delta-only reporting (the gate
decision never uses absolute counts — they are shown as context only), and every
claim traceable to `file:line:column`.

## Roadmap

- `map` (v0.2): 2k-token structural fingerprint of the repo for AI agents.
- `diff` (v0.3): structural change lens between two states, CI-gateable.
- More contract kinds (routes, deps) as they graduate from heuristic to deterministic.

## License

MIT
