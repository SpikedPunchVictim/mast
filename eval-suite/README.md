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
| `compare-indexes.mjs` | Do two indexes hold the same graph? | `node eval-suite/compare-indexes.mjs <state a> <state b>` |
| `worktrees.mjs` | Does one server answer for many git worktrees, with no file watchers and without mixing them up? | `node eval-suite/worktrees.mjs <git checkout> [--count 20]` |
| `mutants.mjs` | Would the tests notice if this rule were broken? The breaks are listed in `mutations/` | `node eval-suite/mutants.mjs eval-suite/mutations/changed-member.json` |

## Tools for performance work

They come from the work on worktrees and speed (ADR 024). Most need `dist/`. They only read the
checkout they are given.

| Tool | What it answers | Run |
|---|---|---|
| `ask-after-edit.mjs` | How long does "who calls this?" take straight after an edit, and does an incomplete answer say so? | `node eval-suite/ask-after-edit.mjs <git checkout> <file> <from> <to> <symbol>...` |
| `compare-builds.mjs` | Is one build faster than another at a full index, and is the graph the same? | `node eval-suite/compare-builds.mjs <git checkout> <build a> <build b>` |
| `profile.mjs` | Where does a run, or one question, spend its time? SQL per statement, and a CPU profile | `node --import ./eval-suite/profile.mjs dist/cli/index.js index <dir> --state-dir <dir>` |
| `parse-errors.mjs` | Which files does the parser read as broken? For before and after a grammar upgrade. Needs no `dist/` | `node eval-suite/parse-errors.mjs <git checkout>` |
| `compare-engines.mjs` | Do two parsers, grammar versions or extractors read the same out of every file of a repository? | `node eval-suite/compare-engines.mjs <git checkout> <build a> <build b>` |
| `gate-snapshot.mjs` | Does the gate pass on what is staged, while the working tree moves on? With `--linux`, in Docker | `node eval-suite/gate-snapshot.mjs [--linux]` |

`workbench.mjs` holds what they share: a scratch clone, a timed index run and a real server
to ask. Use it for the next tool.

How to measure, learned the hard way (the numbers are in
`adr/proposals/lazy-worktree-freshness/EXPERIMENTS.md`):

- Read the "not worth trying again" list there first.
- Let two builds take turns, a b b a. Side by side they slow each other.
- Look at the load. Above about 10 on a 12-core machine, elapsed times settle nothing; CPU
  time still says something.
- Profile to find what to change, then time it without the profiler to say what it gained.
- After any change to linking: `replay-check.mjs` on several repositories,
  `MAST_GENERATED_SEEDS=100-300` with `generated-edits.test.ts`, and a list in `mutations/`.
- Never copy the files of an index that this same process has open. Closing the copy drops
  SQLite's locks, and later writes can be lost though they report success.
