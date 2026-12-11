# Changesets

This repo uses [Changesets](https://github.com/changesets/changesets) for versioning and publishing.

## Workflow

1. After a change, run `npm run changeset` and describe the impact (patch / minor / major).
2. Commit the generated markdown file with your PR.
3. When the PR merges to `main`, CI opens a **Version Packages** PR that bumps versions and aggregates changelogs.
4. Merging the **Version Packages** PR triggers `npm run release` (changeset publish) with npm provenance.

## Rules

- Every user-visible change ships with a changeset.
- Changelogs are generated: `changeset version` turns each changeset's summary into a release note in the package's `CHANGELOG.md` (`packages/<name>/CHANGELOG.md`). Write the summary for end users - its first line is the entry they read.
- Breaking changes to a package's documented contract (exit codes, `--json` shape, `schemaVersion`) must be a `major` bump.
