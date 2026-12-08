# pmem

> The deterministic layer of AI code review.

AI-generated code is usually syntactically correct and architecturally clean —
the expensive part is **human review time**. `pmem` is a monorepo of small,
zero-noise CLI tools that make the mechanical parts of review deterministic,
so humans (and AI agents) can spend their attention where it matters.

## Packages

| Package | Status | What it does |
|---|---|---|
| [pman-cli](packages/pman-cli/README.md) | **v0.7 - the product** | Project manager (`pman`): registry + curated project memory (notes/FTS5 recall), hash-gated specs, tasks/rules, agent skill docs + one-shot `setup`, session-opener `brief`, read-only web UI — SQLite-backed, zero-dep |
| [repo-lens](packages/repo-lens/README.md) | v0.1, to be absorbed into pman-cli | Spec-code drift gate: fail only on new broken references between docs and code (`contracts`); future: folds into `pman spec check` as its deeper mode |
| [todo-ratchet](packages/todo-ratchet/README.md) | parked | TODO baseline gate: fail only on **new** TODOs, never on existing ones (kept as the template reference; agent-first repos mostly leave stubs and spec drift instead of TODOs) |

Scope cuts (2026-12 consolidation): `git-sweeper` removed from the roadmap —
its scenario is covered elsewhere; one CLI, one story.

## Design contract

Every package in this monorepo follows the same contract:

- **Exit codes are API.** The exit code table is documented in each README and never changes within a major version.
- **`--json` always carries a `schemaVersion`.** Machine-readable output is a stable contract, a candidate standard for delta gates.
- **stdout carries results only.** Diagnostics and progress go to stderr.
- **`--ci` output is deterministic.** Sorted, color-free, timestamp-free — identical input, identical output.
- **Destructive operations default to dry-run** (or are explicit commands with a `--dry-run` preview).
- **Delta-only.** Gates report changes relative to a baseline, never absolute scores.
- **Every claim is traceable.** Findings carry `file:line:column`; no heuristic guessing.
- **Zero runtime dependencies.** CLIs install fast and audit clean.

## Development

```bash
npm install        # install all workspaces
npm test           # build + run all package tests
npm run lint:pkg   # publint + @arethetypeswrong checks per package
npm run changeset  # create a changeset for your PR
```

### Release flow

Releases use [Changesets](https://github.com/changesets/changesets):

1. Open a PR with a changeset (`npm run changeset`).
2. On merge to `main`, CI opens a **Version Packages** PR.
3. Merging that PR publishes to npm with **provenance** (`NPM_CONFIG_PROVENANCE=true`, OIDC-backed).

## Bootstrap checklist (one-time)

- [ ] Create the GitHub repository and push this monorepo.
- [ ] Register npm package names: `pman-cli`, `repo-lens`.
- [ ] Create an npm automation token and add it as the `NPM_TOKEN` repository secret.
- [ ] (Optional) Enable the `@changesets/changelog-github` plugin once the repo slug is known.

## License

MIT — see [LICENSE](LICENSE).
