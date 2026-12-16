---
"pman-cli": major
---

Specs live in the repo: `pman spec check` is the gate.

`docs/specs/*.md` now hold requirements: a heading with an ID plus the fields `Source`, `Priority`, `Status`, `Acceptance` and optional `Owner` and evidence. `pman spec check` reads those files and git state only, so the same scope gives the same verdict on a laptop and in CI; with `--ci` it exits 2 on any blocker, an empty set included. `pman spec ls` lists requirements and `pman spec show <ID>` prints one. `pman brief` gains a Spec check section, and `pman ls --attention` splits blockers from warnings.

**Breaking:** the `spec check --json` and `spec ls --json` shapes changed - they now carry requirements and gate findings, not registry rows.

**Changed behavior:** `pman spec check` used to compare registered documents with their recorded hash and exit 2 on drift. That mechanism is now legacy. `pman spec add`, `pman spec update` and `pman spec rm` are unchanged, drift is reported as a warning by `pman brief` and `pman ls --attention`, and it never affects the gate. `pman spec ls` lists requirements (its `--json` carries `command: "spec-requirements"`); pass `--documents` for the old listing.
