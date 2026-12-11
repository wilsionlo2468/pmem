---
"pman-cli": patch
---

`pman rm --project` now deletes the whole project: its notes, tasks, specs and rules are removed with it instead of staying in the database as invisible rows. The same guard now covers re-init: moving a repo to another project keeps the source project when it still has recorded state, instead of dropping it and orphaning that state. Only empty shells (no repos, no notes, no tasks, no specs, no rules) are dropped automatically.
