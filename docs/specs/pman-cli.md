# pman-cli

What the `pman` command promises, and how far each promise has been checked.
An as-built requirement starts as `implemented`; a person sets `verified`.

### CLI-001 Exit codes are API
- Source: user (README, "Exit codes")
- Priority: P0
- Status: verified
- Owner: wilson
- Test: packages/pman-cli/test/cli.test.ts

0 ok, 1 context miss, 2 error, 3 internal. The table does not change within a
major version.

- Acceptance:
  - A usage error exits 2 and prints the reason on stderr
  - A command that needs registration exits 1 outside a registered repo
  - An internal failure exits 3

### CLI-002 stdout carries results only
- Source: user (README, design contract)
- Priority: P0
- Status: verified
- Owner: wilson
- Test: packages/pman-cli/test/cli.test.ts

Prompts and hints go to stderr.

- Acceptance:
  - With `--json`, stdout is valid JSON and stderr carries no part of the result
  - A hint such as "not registered" appears on stderr only

### CLI-003 The spec gate gives the same verdict anywhere
- Source: nfr (the verdict must not differ between a laptop and CI)
- Priority: P0
- Status: verified
- Owner: wilson
- Test: packages/pman-cli/test/cli.test.ts

`pman spec check` reads spec files and git state only.

- Acceptance:
  - The same scope gives the same exit code and findings with and without a registry
  - `spec check --ci` exits 2 on any blocker, an empty set included
  - Running the gate in an unregistered directory creates no registry

### CLI-004 A P0 counts as verified only with evidence that exists
- Source: user
- Priority: P0
- Status: verified
- Owner: wilson
- Test: packages/pman-cli/test/cli.test.ts

- Acceptance:
  - A P0 `verified` with only `Manual` evidence is a blocker
  - A P0 `verified` whose `Test` path is missing is a blocker

### CLI-005 Quick capture works anywhere
- Source: user
- Priority: P1
- Status: implemented
- Owner: wilson
- Test: packages/pman-cli/test/cli.test.ts

- Acceptance:
  - `pman n "<text>"` outside a registered repo exits 0 and lands in the inbox project
