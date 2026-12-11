---
"pman-cli": patch
---

`pman ls` now shows the real worktree state of every project when two projects register the same worktree (for example a monorepo root and one of its packages). The first project listed used to claim the worktree, and the others showed `activity: unknown` with no uncommitted-file count. `ls --attention` is unchanged: it still reports one finding per worktree.
