---
"pman-cli": minor
---

v0.10 trim: cut back to the memory core (brief / note / recall / spec / rules / skill).

Removed: `pman ui`, `pman stack`, `pman board` (+ the interactive kanban TUI), `pman insight`, `pman show`, and `todo add --links`. Brief drops the Stack section and the `stack` JSON key. Schema v5 drops `tasks.links`. Note kinds `event`/`say` are soft-deprecated: `note add` accepts only `decision|fact`; historical rows stay readable and recallable (`recall --kind` still filters them). The kanban projection lives on as `pman todo ls --board` (`pman todo --board` sugar); insight findings moved to `pman ls --attention` (same ordering, deterministic 90d/14d thresholds). Exit codes unchanged; stdout still carries results only.

Help is now two-layer: `pman -h` is a one-page summary (workflow, one line per command, global flags); `pman help` is the full manual. A duplicated stale `ls` entry in the command list was removed.