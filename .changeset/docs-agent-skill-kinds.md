---
"pman-cli": patch
---

Docs accuracy pass: generated agent docs and CHANGELOG.

The generated agent skill docs (`pman skill install` / `pman setup`) now list only `decision` and `fact` as note kinds and mark `event`/`say` as legacy, matching the v0.10 gate (`note add --kind event` exits 2). The README now states which commands write files into a repo (`skill install`, `rules export`, `setup`): the registry itself never does. Adds `CHANGELOG.md` (history reconstructed back to 0.1.0) to the package.
