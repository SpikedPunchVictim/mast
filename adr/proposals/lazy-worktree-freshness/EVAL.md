# ADR 024 — instruments

What was tried and what came of it, dead ends included, is in `EXPERIMENTS.md`.

| Spike | Question | Script | Output |
|---|---|---|---|
| s01 | What does freshness cost through git and through mast's walk, and does a cloned index equal a full one? | `spikes/s01-git-cost-and-seed/probe.mjs` | `nest`, `n8n`, `vscode`, `n8n-latency`, `vscode-latency` `.out.txt` |
| s01 | Does `core.fsmonitor` start a daemon per worktree? | `spikes/s01-git-cost-and-seed/fsmonitor.sh` | `fsmonitor-n8n.out.txt` |
| s02 | Which replaced files does an mtime comparison miss? | `spikes/s02-change-detection/check.sh` | `check.out.txt`, `check-after-fix.out.txt` |
| s03 | Does extraction depend on whether the binding returns one object per node? | `spikes/s03-node-identity/identity.mjs` | `before.out.txt`, `after.out.txt` |
| s04 | Why is an index slower than the figure on record, and since when? | `spikes/s04-index-time/extract-time.mjs`, `top.mjs`, `callers.mjs` | `results.txt` |
| s04 | What does a catch-up spend its time on, and how much of it changes anything? | `spikes/s04-index-time/sql-cost.mjs`, `needed.mjs`, `split.mjs` | `results.txt` |
| s05 | Can the query decide which files to resolve first? | `spikes/s05-query-scope/name-in-file.mjs`, `query-scope.mjs`, `resolve-named.mjs` | `RESULTS.md` |
| s06 | What does indexing only the changed files cost, and what shortens it? | `spikes/s06-changed-files/changed-only.mjs`, `patch.mjs`, `parallel-extract.mjs` | `RESULTS.md` |
| s07 | How long does a callers question take while files are waiting, and is it right? | `spikes/s07-callers-tool/ask.mjs` | to be run again; no output kept |
| s08 | What does the first question in a new worktree cost, and what do many worktrees cost one server? | `spikes/s08-many-worktrees/first.mjs`, `hashcost.mjs`, `accept.mjs` | `RESULTS.md` |
| s13 | Does a copy of the syntax tree in plain objects say what tree-sitter says, and what does it save? | `spikes/s13-copied-tree/treecmp.mjs`, `outcmp.mjs`, `exprof.mjs`, `copy.cjs` | `RESULTS.md` |
| s14 | What does a question straight after an edit cost, and where does the time go? | `spikes/s14-after-an-edit/rounds2.mjs` (time), `rounds-sql.mjs` (queries), `rounds-pm.mjs` with `tl.mjs`, `ptop.mjs` (CPU), `pair3.mjs` (two files), `dumpcmp.py` (two graphs equal?) | `EXPERIMENTS.md` |
| s15 | Can the text index do without its own copy of the source? | `spikes/s15-text-index/ftsext.mjs` (reads `chunks`), `ftsopt.mjs` and `ftsdiff.mjs` (no copy at all) | `EXPERIMENTS.md` |
| s16 | Does the text index without its copy change size, time or answers in the whole of mast? | `spikes/s16-external-content/{searchdiff.mjs,rewrite.sh}` | `EXPERIMENTS.md`, X-15 |
| s17 | How much time does one commit for a batch of files save in a full index? | `spikes/s17-one-commit-per-batch/turns.sh` | `EXPERIMENTS.md`, X-16 |
| s18 | What does linking again cost in the database, does reading the index file through help the first questions, and which copies drop SQLite's locks? | `spikes/s18-warm-index/relink.mjs`, `first-questions.mjs`, `dropped-locks.mjs` | `EXPERIMENTS.md`, X-17 and X-18 |
| s19 | Does starting mast through `npx` slow its answers or its start? | `spikes/s19-npx-start/npx-cost.mjs` | `EXPERIMENTS.md`, X-19 |
| — | How long does indexing take, and how long does an agent wait? The source of the README's Benchmarks section | `eval-suite/benchmark.mjs` | `benchmark-2026-12-26/` (X-44); earlier runs: `benchmark-2026-12-23-second-run/`, and `benchmark-2026-12-23/` from before T-19 to T-23 |
| s20 | Can links into an edited file be kept when nothing other files see of it changed? | `spikes/s20-keep-links/face.mjs`, `attack.mjs`, `prototype.diff` | X-21 in `EXPERIMENTS.md` |
| s21 | When an edit does change what others see, how many of its users use what changed? | `spikes/s21-changed-names/changed-names.mjs`, `affected.mjs`, `grid.mjs`, `time-change.sh`, `ask-change.mjs`, `prototype.diff` | X-22 in `EXPERIMENTS.md` |
| s22 | When a class member is renamed or removed, which files have to be linked again? How common are such edits? | `spikes/s22-changed-members/member-grid.mjs`, `only-tie.mjs`, `member-edits.mjs`, `unreadable.mjs` (D340), `ask-tool.mjs` (D341), `prototype.diff` | X-23 in `EXPERIMENTS.md` |
| s23 | When a file has a parse error, which of its top-level calls can be trusted? | `spikes/s23-unreadable-code/lost-calls.mjs`, `leak-fuzz.mjs` | X-24 in `EXPERIMENTS.md` |
| s24 | When a class's fields change, how many files are linked again without need? | `spikes/s24-changed-fields/field-edits.mjs` | X-25 in `EXPERIMENTS.md` |
| s25 | How long may a question spend linking files before it is answered? | `spikes/s25-question-limit/limits.sh`, `n8n-limits.sh` | X-26 in `EXPERIMENTS.md` |
| s26 | How many files does a real edit affect, and what does a question cost after an ordinary one? | `spikes/s26-how-wide/how-wide.mjs`, `usual-edit.mjs`, `second-question.mjs` | X-27 and X-28 in `EXPERIMENTS.md` |
| s27 | What would make the first scan of a repository faster: database settings, fewer commits, another parser? | `spikes/s27-first-scan/settings.sh`, `groups.sh`, `commits.sh`, `other-parsers.mjs`; the change that commits by time, as it went into mast: `commit-by-time.diff`; `written.py` counts bytes written and instructions; `server-during-scan.mjs` | X-29 to X-33 and X-35 in `EXPERIMENTS.md` |
| s28 | Can one process build a first index while the others wait for it? | `spikes/s28-one-builder/prototype.diff`, `cases.mjs`, `two-servers.mjs`; also `spikes/s27-first-scan/server-during-scan.mjs` | X-34 in `EXPERIMENTS.md` |
| s29 | Do questions to a server get slower when only one index run may work at a time? | `spikes/s29-one-run-at-a-time/ask-during-run.mjs` | X-36 in `EXPERIMENTS.md` |
| s29 | Does one run at a time hold on n8n with many processes? | `spikes/s29-one-run-at-a-time/many-writers.mjs`; also `docs/defects/repro/2026-12-25-bug-hunt/par2.mjs` and the scripts of s28 | X-37 in `EXPERIMENTS.md` |
| s30 | Are links right after tsconfig.json or a workspace package changes, and what does noticing it cost? | `spikes/s30-import-settings/prototype.diff`, `grid.mjs`, `target-later.mjs`, `settings-commits.mjs`, `ask-cost.mjs`, `cost.mjs`, `walk.mjs` | X-38 in `EXPERIMENTS.md` |
| s31 | Does a server notice that its index was deleted or made again? | `spikes/s31-replaced-index/replaced.mjs`; the change is in the patch of s30 | X-38 in `EXPERIMENTS.md` |
| s32 | What does it cost a question to link the waiting files that carry its answer without naming the symbol? | `spikes/s32-files-that-carry-the-answer/ask-commits.mjs`, `prototype.diff`, `few-left.diff`; `eval-suite/ask-after-edit.mjs` | X-40 in `EXPERIMENTS.md` |
| s33 | What do filters inside the ranking query change, in results and in time? | `spikes/s33-filters-in-query/ask-both.mjs` | X-41 in `EXPERIMENTS.md` |
| s34 | Which verdicts of `--checker` change when every use is judged? | `spikes/s34-checker-uses/compare.py` | X-42 in `EXPERIMENTS.md` |
| s35 | How many calls of a method does an answer leave unmentioned, and what does counting them cost? | `spikes/s35-unlinked-calls/final.mjs`; before building, `as-built.mjs`, `places.mjs`, `count.mjs` | X-43 in `EXPERIMENTS.md` |

The scripts worth keeping were rewritten as tools in `eval-suite/`, where its README describes
them. The ones above stay as they were run.

| Tool | Made from |
|---|---|
| `compare-indexes.mjs` | s14 `dumpcmp.py` |
| `ask-after-edit.mjs` | s21 `ask-change.mjs` |
| `worktrees.mjs` | s08 `accept.mjs` |
| `profile.mjs` | s14 `sqlwin.mjs`, `profmain.mjs` |
| `compare-builds.mjs` | s17 `turns.sh` |
| `parse-errors.mjs` | s22 `unreadable.mjs` |
| `mutants.mjs`, `gate-snapshot.mjs` | scripts used while building T-25 to T-27, not saved before |

None writes into `eval/results/`. The full indexes in s01 ran two at a time, so their times are
not comparable with the ones in `FINDINGS.md`.
