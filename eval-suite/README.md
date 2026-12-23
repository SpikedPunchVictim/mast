# eval-suite

Checks meant to be run again and again, to validate a change. The experiments, and the
results they published, are in `eval/`.

Rules:

- Nothing here writes into `eval/results/`. A run writes to `eval-suite/out/` (ignored by
  git) or to a path it is given. `__tests__/suite-rule.test.mjs` pins this, because
  `eval/results-writers.mjs` does not scan this directory.
- Shared helpers are imported from `../eval/`, not copied.
- Pure logic is tested in `__tests__/`, which `pnpm gate` runs. The checks themselves are
  not part of the gate: they index real repositories and take minutes.
- Each check is also listed in the `EVAL.md` of the proposal it came from.

| Check | What it answers | Run |
|---|---|---|
| `replay-check.mjs` | Does a run of real commits, indexed one at a time, leave the graph a full index would build? | `node eval-suite/replay-check.mjs` (needs `dist/`; see the file header) |
| `graph-scorecard.mjs` | For each kind of symbol, edge and import mast stores, how much agrees with the TypeScript compiler, and what a change moved | See [`GRAPH-SCORECARD.md`](GRAPH-SCORECARD.md). Baselines are in `baselines/` |
| `markdown-boundaries.mjs` | Do the built Markdown chunker's heading chunks start on the lines a separate reading of the file (`markdown-boundaries-lib.mjs`) gives, across every `.md` file under the roots? It walks more than mast indexes (only `node_modules` and `.git` are skipped; on this repo that includes 1,768 files of untracked `integration/results/`), so a pass covers the indexed files too. | `node eval-suite/markdown-boundaries.mjs [--strict] <root>...` (needs `dist/`; see the file header) |
| `benchmark.mjs` | How big is a repository, how long does mast take to index it, and how long does an agent wait for an answer? The source of the README's Benchmarks section | `node eval-suite/benchmark.mjs <git checkout> --name <name>` (needs `dist/`; see the file header) |
