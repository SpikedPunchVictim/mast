# ADR 024 — experiment log

What was tried to make mast faster, newest first, whether or not it was kept. `TASKS.md` says what was
decided and `EVAL.md` lists the scripts; this file is where to look before trying something again.

**An entry gives** the question, the setup (build, repository, runs, load), the numbers, and the verdict:
*kept*, *dropped*, *no effect*, or *open*. Add it when the result is read, not at the end of the work.

**Reading the numbers.** "Load" is the machine's load average on 12 cores. Above about 10, compare only
runs made at the same time or alternating, and prefer CPU time to elapsed time. "After an edit" means:
start `mast serve` on a copy of a clean vscode index, append a function to `agentService.ts`, ask at once
who calls `ExtUri.basename`, and repeat. `7.4/0` is 7.4 s with 0 files naming the symbol left unlinked.
The scripts are in `spikes/s14-after-an-edit/`; each starts with a line on how to call it.

## Tried and not worth trying again

| Idea | What happened | Where |
|---|---|---|
| Copying the log back less often, or never (`wal_autocheckpoint`) | Commits get cheaper and the run does not: the work moves to closing the database. Four tests, on 940 vscode files, n8n and vscode | s04, s06, s08, X-09 |
| A larger database cache in the server | Looked like 9.6 s against 14 s until the runs were taken in turns; then no better | s08 |
| A text index that keeps no text (FTS5 contentless) | Smaller, but its row count drifts with every edit and rankings with it | X-13 |
| No full-text merging at commit | Commits 4.8 to 2.9 s, CPU of the run unchanged | s08 |
| One commit for several files, inside a server | Unsafe: a question in the same process waits for the event loop the writer needs | T-5e |
| Keeping symbol ids when a file is rewritten | Would spare at most 363 of 1,964 files. Rejected three times. Keeping the links by name instead was worth it: X-21 | s04 |
| Freshness through `git status` | 2 to 7 times slower than mast's own walk | s01 |
| `core.fsmonitor` | Starts one daemon per checkout, which is what this work removes | s01 |
| A parse cache on disk shared by worktrees | Not built: cannot help changed files, and threads help both | s06 |
| More than 4 parsing threads | 6 is faster on some sets; 4 is the limit so that many worktrees do not take the machine | s06 |
| An index on names that covers every column | As fast as the plain one, 14.0 MB instead of 2.4 MB | s11 |
| Linking 64 parsed files in one timed slice | Parsed files are thrown away when the slice ends early: up to 124 s of CPU against 58 s | s10 |
| TypeScript 7 as the default engine | About 1 GB for each worktree | s12 |
| Not linking callers again when only the text of a signature changed | 2 of 56 files spared over 60 vscode commits, 11 of 260 on n8n | X-27 |
| Making the linking of hundreds of files for one question faster | One of 417 real edits needs it. Half of them affect one file or none | X-27 |
| After a class's fields change, linking only the files that name a changed field | At most 36 files spared over 207 vscode edits and 98 over 456 on n8n | X-25 |
| Writing only the links that changed when a file is linked again | Deleting and inserting links is 4 to 10% of a question, so that is the most it could save, a share of the commits aside. The order of the rows also breaks ties | X-17 |

## 2026-12-25

### X-44 — The README benchmark again, on 1.0.0 — published

`eval-suite/benchmark.mjs`, three index runs and 300 questions per repository, one process at a time.
Same commits of nest, n8n and VS Code as on 2026-12-23. Raw results: `benchmark-2026-12-26/`.

| | nest | n8n | VS Code |
|---|---:|---:|---:|
| Full index, 23 December | 2.53 s | 38 s | 110 s |
| Full index, 1.0.0 | 2.03 s | 34 s | 110 s |
| `mast_callers` median, 23 December | 16 ms | 180 ms | 145 ms |
| `mast_callers` median, 1.0.0 | 18 ms | 196 ms | 188 ms |

The machine was busier: load about 10 at the start against 3 to 5, and other programs on up to 4 of 12
cores, the most during VS Code. So a build from 23 December (not the exact one published that day) and
1.0.0 were run in turns, one index run each time. Means of the runs, 23 December then 1.0.0:

| In turns | nest, 3 runs each | n8n, 2 each | VS Code, 2 each |
|---|---:|---:|---:|
| Full index | 2.57, **2.13 s** | 43.3, **37.6 s** | 132, **113 s** |
| Incremental, nothing changed | 326, 371 ms | 666, 699 ms | 532, 602 ms |
| `mast_callers` | 17, 19 ms | 190, 198 ms | 155, 171 ms |
| `mast_signature` | 19, 21 ms | 190, 199 ms | 159, 164 ms |
| Search by name | 24, 26 ms | 222, 234 ms | 298, 283 ms |
| Search after one edit | 56, 65 ms | 477, 496 ms | 510, 498 ms |

- **The first index is faster on all three.** VS Code's older runs were 122 and 143 s, so its gain is
  the least certain; the slower of the two 1.0.0 runs (115 s) still beat both.
- **`mast_callers` costs 2, 8 and 16 ms more.** Other questions are a few milliseconds slower or within
  the noise. 1.0.0 does more per question: it checks the settings files and that the index file is the
  same one, and counts unlinked calls. Which of these costs what was not measured. Accepted: each closes a
  silent wrong answer.
- **Most of the 43 ms on VS Code in the published run was the machine,** not the version.
- The whole-file token figures fell on n8n and VS Code while the answers stayed about the same size.
  Why was not looked into.

### X-43 — Say how many calls of `.m` mast could not link (`Class.m`) (D397) — built

Asked for `Draft.save`, `mast_callers` neither verifies nor mentions `raw.save()` where `raw` is `any`. ADR 007 chose
qualified names over listing every `.save`, which mixes classes. A count lists nothing, and says that the answer is short.

`spikes/s35-unlinked-calls/as-built.mjs`: the lines with `.m(` in code, less those in a piece of code with a linked call of
some `.m`, found with the text index. No schema change. Stops at 1,000 pieces. 400 random methods each, indexes of
schema 1.6.0, load 9:

| | nest | n8n | vscode |
|---|---|---|---|
| Methods sampled | 373 | 398 | 400 |
| Unlinked calls: none / 1 to 10 / more | 234 / 95 / 44 | 230 / 110 / 58 | 194 / 123 / 83 |
| Median, p90, most | 0, 12, 133 | 0, 39, 3,100 | 1, 78, 1,156 |
| Stopped at the cap | 0 | 3 | 22 |
| No verified caller; of these with unlinked calls | 176; 77 | 172; 90 | 162; 93 |
| Added time: median, p90, most (ms) | 0, 1, 18 | 6, 19, 196 | 28, 134, 743 |

- `places.mjs` prints the lines behind small counts. About 25 methods read by eye, not judged by the compiler: some are
  calls of the method asked about (`this.applicationConfig.addGlobalPipe(pipe)` in nest, whose name one class declares), others
  are of a library or another class. So the count is "may be", never "are".
- It misses calls not written `.m(`: `.m<T>(`, `.m?.(`, a line break. 2.3% of calls in nest, 0.5% in n8n, 1.5% in vscode, by a
  regular expression over random pieces.
- It also misses an unlinked call in a piece that has a linked call of some `.m`: the index keeps one line per caller and
  callee. Not measured.
- Finding the links by scanning every symbol name takes most of a second per method on vscode. Going from the files hit does not.
- `count.mjs` is the first version. It counts pieces, Markdown included, and so counts too many.

**As built, and a correction.** The figures above are too high. The stored text of a piece starts three lines before it
and ends three after, which the spike did not know: it counted some lines twice, and its line numbers were off. The built
version maps text to source lines (checked against the source of every piece in the three repositories; only members of
interfaces differ) and counts a line once. `final.mjs`, the same 1,171 methods, fresh indexes, load 11:

| | nest | n8n | vscode |
|---|---|---|---|
| Unlinked calls: none / 1 to 10 / more | 270 / 61 / 42 | 267 / 73 / 58 | 255 / 77 / 68 |
| Median, p90, most | 0, 12, 125 | 0, 37, 3,077 | 0, 51, 1,147 |
| No verified caller; of these with unlinked calls | 176; 70 | 173; 82 | 165; 71 |
| Added time: median, p90, most (ms) | 0, 1, 12 | 4, 14, 137 | 22, 103, 471 |

All 643 listed lines hold the call in the source, and 4 more are the line of the class whose field makes it.

### X-42 — Every use judged by the compiler, not the first call (D369, D370, D371, D395) — built

`--checker` with the group 1 build and with the fixes, compared by `spikes/s34-checker-uses/compare.py`.

| | nest | n8n |
|---|---|---|
| Verified edges | 13 → 13 | 158 → 159, none lost |
| Dismissed as not a use | 31,354 → 28,690 | 359,764 → 336,907 |
| Dismissed as a use of something else | 2,418 → 4,316 | 17,046 → 30,245 |
| Not settled | 196 → 906 | 7,062 → 16,767 |
| Places no longer dismissed, so back on the review list | 895 | 9,713 |

- The 14 sampled on nest were all real uses.
- **The first n8n run crashed, and its summary did not say so.** `import * as x` names a file, and a file has no
  parent though its type says it has one. nest has no such case among the names checked. It is a test now.
- Time on nest was 7.9 s and 7.5 s. On n8n the two runs were at different loads (326 s and 73 s), so they say
  nothing about speed.
- Not told apart: two declarations of one name on one line. Uses in type positions are still dismissed, by design.

### X-41 — Filters inside the ranking query, and names under three letters (D363, D364) — built
A filter used to be applied to the first rows the ranker had cut to, so a rare kind of declaration was
filtered down to nothing. It is now a condition of the ranking query itself. n8n, one index, median of 5,
on a busy machine, so read the times as rough; the counts are exact.

| `mast_search` | Before | After |
|---|---|---|
| `execute workflow`, no filter | 740 ms | 813 ms, same results |
| `resolve user permission role`, no filter | 1,181 ms | 735 ms, same results |
| `create`, interfaces only | 1,382 ms, 0 found | 546 ms, 10 found |
| type and exported | 1,983 ms, 2 found | 1,108 ms, 10 found |
| `id` | 5,245 ms, 0 found | 403 ms, 10 found |
| `create`, `**/*.ts`, classes only | 4,860 ms, 1 found | 557 ms, 10 found |

The old times are higher where it retried with looser queries after finding nothing. Listing constants in
`mast_project_skeleton` costs 22% more text on the whole of n8n (1,586,715 to 1,941,845 characters) and
names 1,999 files that were left out before. Script: `spikes/s33-filters-in-query/ask-both.mjs`.

### X-40 — Linking the files that carry an answer without naming the symbol (D352) — built

- **Question.** Straight after some edits `mast_callers` misses callers, because the waiting file that decides the answer (a
  re-export, a subclass, a binding) does not name the symbol. What does it cost to link those files before answering?
- **How.** Two patches on d08e99a, in `spikes/s32-files-that-carry-the-answer/`.
  `few-left.diff`: link everything when 50 files or fewer are left. `prototype.diff`: for `Class.member` also link the waiting
  files that name the class, a class below it, a name it is re-exported under, or a constant the member is bound to; look again
  after each round; and resolve a default import again that was stored as leading nowhere.
  `ask-commits.mjs` checks out the last 40 n8n commits in turn under a running server and asks at once about the most called
  symbol of the changed files, which 23 of them have. On vscode, `eval-suite/ask-after-edit.mjs` changed the signature of
  `ExtUri.joinPath`, then of `URI.joinPath`; 4,588 files contain the word `URI`.
- **Accuracy.** The seven saved cases that failed (six in `lead1d.mjs`, `bound` in `lead1c.mjs`) are right with either patch.
  In the n8n commits and the vscode edits every first answer was complete with every build, the unpatched one too. So nothing
  here shows how often a real edit meets the defect; one symbol was asked about for each commit.
- **Time, n8n.** Median and slowest first answer:

  | Build | Median | Slowest |
  |---|---|---|
  | `few-left.diff`, one run, load 14 to 25 | 1,641 ms | 9.6 s |
  | none, the run before it, load 10 to 14 | 1,256 ms | 10.5 s |
  | `prototype.diff`, runs 1 and 4 of 4 in turns, load 11 to 17 | 793 and 868 ms | 6.5 s both |
  | none, runs 2 and 3 | 677 and 797 ms | 6.8 and 5.9 s |

  With `few-left.diff` one question went from 1.2 to 6.5 s.
- **Time, vscode.** Two runs each in turns, load 10 to 13. The question after the edit, and after undoing it:

  | Asked | None | `prototype.diff` |
  |---|---|---|
  | `ExtUri.extname`, first | 3.5 to 4.1 s, 194 files left | 3.4 to 4.3 s, 191 left |
  | `URI.revive`, first | 3.5 to 4.5 s, 93 left | 5.0 to 6.6 s, 0 left in three of four, 16 in one |
  | `URI.joinPath`, second | 2.5 to 3.1 s | 0.4 to 0.6 s in three of four, 2.5 s in one |

- **Verdict.** `few-left.diff` dropped: slower, and no use when more than 50 wait. `prototype.diff` proposed. Its cost shows only
  for a class named in thousands of files, and the next question gets most of it back.
- **Not covered.** A chain through a file that names none of these. When the 2 s run out on files that only name the class, files
  that call the member could be left; not seen here.
- **Built** as `prototype.diff`, with one lookup of the waiting files fewer. The times above are of the patch and were not taken again.

### X-39 — A `declare module` block whose file comes, goes or is replaced (D354) — built

- **Question.** Does storing every block, and resolving the stored specifiers again when a file is added or deleted, give what a full
  index gives, and what does it cost?
- **How.** `generated-edits.ts` now gives half its seeds a file of such blocks, which mostly stays unchanged while the files they name
  come and go. Same seeds with the lookup switched off and on. The lookup alone was timed on an index of VS Code.
- **Result.** Seeds 1 to 60: 23 fail without the lookup, none with it. Seeds 100 to 400: all 301 pass. VS Code has 1,139 stored
  names in 162 files, 1,052 of them leading to no file; the lookup took 18 ms at first and 1.4 to 1.6 ms after (one process, load
  average about 12).
- **Kept.** Schema 1.7.0. The path of a block that leads nowhere is empty and not null, so that the column can be added to an older
  index, which a command-line read may write to before it is rebuilt.

### X-38 — A replaced index, and changed import settings — built

- **Question.** Can a server notice that its index was deleted or made again (D350), and a run that `paths` or a workspace package's
  entry leads elsewhere (D351), and what does each question pay for it?
- **How.** `spikes/s30-import-settings/prototype.diff` holds both. The server compares the device and inode of `graph.db` with those it
  opened, and opens it again if they differ. The settings the links were made with are kept in `import_settings.json` beside the
  index; when they change, only the files that name a changed alias or package are linked again.
- **D350, `spikes/s31-replaced-index/replaced.mjs`.** With `--watch`, `--no-watch`, `--no-startup-reindex` and none, the first answer
  after the deletion is right. Before, it was still old after 8 s. Also right: 60 questions with the deletion among them, and 12
  worktrees made again on another branch, more than a server keeps open.
- **D351, `spikes/s30-import-settings/grid.mjs`.** 10 specifiers, each imported in 13 ways and used through barrels, against 41 edits of
  settings and files. After each edit and each undo, compared with a full index: 46 of 83 differ before, 0 of 83 with the prototype.
- **What the grid found in the first version**, all closed: users of `export * as ns` through an alias that led nowhere; a tsconfig.json
  that cannot be parsed; workspace files made or deleted; `export *` through an alias; two targets for one alias.
- **D358, found by the grid and older than all this.** An import through an alias or of a workspace package, written before its file
  exists, is not linked when the file is made (`target-later.mjs`). The prototype closes it.
- **Real commits that touch settings files** (`settings-commits.mjs`): 30 of nest, 25 of n8n and 10 of vscode, each graph equal to a full
  index. **They are equal without the prototype too**, where that was run (nest, n8n): these commits bump versions or
  bring their users along. Two on n8n made the prototype link 68 and 171 files again, 6.3 and 14.3 s in all.
- **Cost per question** (`ask-cost.mjs`, 60 questions a turn, in turns a b b a, a busy machine): no difference that stands out. Median on
  vscode in ms, as it is 817, 858, 774, 511; prototype 736, 845, 519, 520. On n8n 445 and 967;
  prototype 404 and 386. In the same process, comparing 137 to 207 settings files
  takes 0.4 to 1.0 ms, and collecting them in the walk changes it by about 1 ms on vscode.
- **Cost once.** An index without stored settings links every file that uses an alias or a package again: 7,327 files in 86 s on n8n,
  1,061 in 107 s on vscode, on a busy machine. Only indexes made from the 1.0.0 branch meet this, since older ones are rebuilt.
- **As built.** The walk returns the settings files beside the sources. With `--no-watch --no-startup-reindex` a replaced index is
  opened again and still served as it is, where the prototype indexed it. With `--watch`, an edit to a settings file starts a run;
  the prototype waited for the next source edit. The stored settings are checked when read. The grid is now
  `import-settings.test.ts` (80 comparisons, and 4 cases of a file made after an import of it): on the code before, 41 tests of the
  three changed files failed, and without the part for D358 alone, 14 do.
- **Not covered.** An `extends` that names a package is not followed: an install that changes it goes unnoticed. Two answers cut by
  `limit` can show other rows after files were linked again, as after any edit.
- **Traps.** One process keeps what its resolver read, so a full index made in the process under test can be wrong in the same way; the
  grid clears it. `rmSync` can fail with `ENOTEMPTY` while a server writes there, which looked like a crash of the server.

### X-37 — One index run at a time, as built — kept

- **Question.** Does the lock in mast itself close D348 and D349 on large repositories, and with several servers?
- **How.** The build of this change against `ce76399`. Afterwards every graph was compared with the one it should equal.
- **Two or three index runs at once**, small projects (`par2.mjs`): 0 bad rounds of 55.
- **n8n, `spikes/s29-one-run-at-a-time/many-writers.mjs`.** Two servers asked without pause while 13 index runs follow 200 classes that are
  edited and restored. One run each, one after the other, load 10 to 27, and other tests ran beside both:

  | | Before | Now |
  |---|---|---|
  | All of it | 865 s | 30 s |
  | Questions: median, slowest | 0.46 s, 42.7 s | 3.6 s, 5.1 s |
  | The graph at the end | one row too many | equal |

  The median rose because a question now waits for its turn behind a run that is nearly always there. The row is an
  `UNPLACED_PARENT` for a class that has its parent.
- **vscode, a server started 6 s into the first `mast index`** (one run, load 8 to 14): the index took 194 s, the server was
  up to date 1.5 s after it, and the graph is equal. Every answer before that carried a warning.
- **nest.** A killed run is replaced after about 10 s, one stopped with Ctrl-C at once, a server that is closed while it
  waits ends in 1.3 s. Four servers started at once on no index answer in full after 3.7 s. All graphs equal.
- **Found on the way.** Servers started at the same moment could crash (D356, D357).
- **Trap.** `ExtUri.basename` has two declarations in vscode. Asked without a file, mast answered for the one with 26 callers, and
  names the one with 474 under `other_declarations`.
- **Not measured.** More than two servers on n8n or vscode, Windows, a network drive.
- **Verdict.** Kept.

### X-36 — What one index run at a time costs a server that is asked meanwhile — nothing measurable

- **Question.** D349 would be closed by letting one whole index run work on an index at a time. Do questions to a server get slower, since
  the server's own update then waits for the other run?
- **How.** `spikes/s29-one-run-at-a-time/ask-during-run.mjs` on n8n: edit indexed files, start `mast index` in another process, and ask
  who calls `deepCopy` (81 callers) every 100 ms. The throwaway build takes a folder as a lock around `runIndex`; the other is the same
  source, `ce76399`, without it. In turns a b b a, load 5 to 7.

  | | As it is | One run at a time |
  |---|---|---|
  | 1 file edited, `--incremental` beside it: first question | 443, 411 ms | 402, 388 ms |
  | 300 files edited, the same: first question | 3.6, 3.5 s | 3.3, 3.2 s |
  | the same: the other run | 4.8, 5.6 s | 3.7, 3.7 s |
  | 300 files edited, no other run: first question | 3.2, 3.4 s | 3.4, 3.5 s |
  | Full index beside it, an edit about every 10 s (one run each): slowest question | 12.9 s | 11.5 s |
  | the same: questions over 1 s | 13 of 52 | 4 of 82 |
  | the same: the full index | 95 s | 73 s |

- **While a full index runs**, the answer falls to a few callers and climbs back, with either build. Each such answer carried a warning.
- **With the lock held by hand**, the first question after an edit waits the 10 s a question may wait, and later ones answer at once
  from the old index, with a warning.
- **A first round of this was thrown away.** The script edited the first files by name, which were tests that mast does not index, so
  the server had nothing to do. It now stops unless each file it edits is in the index.
- **Not measured.** vscode, several servers at once, and whether D349 stays closed on n8n.
- **Verdict.** Cost is no reason against it. Not in mast.

### X-35 — X-33 again on a quiet machine — faster on all three, kept

- **Question.** X-33 held the commit by time back after one run on a busy machine, slower on vscode. Is it?
- **How.** Two builds of `d7b32f7` that differ only in `spikes/s27-first-scan/commit-by-time.diff`; `mast index` from nothing, in turns
  a b b a, load 4 to 9, median 5.6. Elapsed time, both runs:

  | | 16 files a commit | By time | Instructions |
  |---|---|---|---|
  | nest | 2.8, 2.8 s | 2.0, 2.0 s | 45 to 42 G |
  | n8n | 50.7, 53.8 s | 35.9, 35.4 s | 745 to 709 G |
  | vscode | 121.0, 116.9 s | 104.8, 105.5 s | 2,001 to 1,952 G |

  Peak memory: n8n 1,208 and 1,195 MB, then 1,168 and 1,322; vscode 1,621 and 1,829 MB, then 2,146 and 1,801. Two runs do not settle it.
- **Graphs.** The first pair of each repository holds the same rows.
- **Verdict.** Kept. What X-33 saw on vscode, 860 s against 702 s at load 8 to 20, was not looked into: a machine short of memory
  may gain nothing or lose.

### X-34 — One process builds a first index, the others wait for it — works, not yet in mast

- **Question.** Two processes that find no finished index both build one, in turns in one file (D348). What if the first claims the
  build and the others wait?
- **How.** `spikes/s28-one-builder/prototype.diff`: a second lock file, held only while an index is built from scratch. A run that finds it held waits, then
  goes on from the finished index, or builds it if the holder died. One run each, load 13 to 25.

  | | Without | With |
  |---|---|---|
  | n8n, `mast index` with a server started 6 s into it | 716 s | 268 s |
  | n8n, until the server answers without a warning | 726 s | 271 s |
  | nest, two servers started at once, until each answers without a warning | 22.4 and 26.5 s | 8.6 and 8.9 s |

  Alone, n8n took 102 s earlier that night. Not measured again at the same load.
- **When the first one stops**, on nest (`cases.mjs`): killed, the second took over and was done 20.0 s after it started, about 10 s of it waiting for the claim to
  go stale. Interrupted, 11.0 s. Both graphs equal one built undisturbed. A server whose client leaves while it waits ends at once.
- **What is left.** Tests. An answer given while the server waits still reports every file as unindexed until the build ends.

### X-33 — X-32 built for real: commit by time, not after 16 files — not faster on vscode, held back

- **Question.** X-32's prototype committed after 1,024 files. The build keeps a transaction open for about 2 s with the lock held, so that no
  other process waits longer than that. Does it keep the gain?
- **How.** `spikes/s27-first-scan/commit-by-time.diff`, against mast without it. `written.py` counts what macOS charges to the
  process. Other projects kept the machine busy, load 8 to 20, so elapsed time settles little. One run each:

  | | Written to disk | Read from disk | Instructions | Elapsed |
  |---|---|---|---|---|
  | nest, as it is | 0.18 GB | 0.02 GB | 46 G | 6.4 s |
  | nest, by time | 0.04 GB | 0.00 GB | 43 G | 3.7 s |
  | n8n, as it is | 6.40 GB | 0.98 GB | 772 G | 102 s |
  | n8n, by time | 2.49 GB | 1.14 GB | 738 G | 82 s |
  | n8n, by time, no savepoints | 2.22 GB | 1.42 GB | 732 G | 95 s |
  | n8n, X-32's prototype | 1.89 GB | 3.03 GB | 765 G | 135 s |
  | vscode, as it is | 19.16 GB | 39.11 GB | 2,454 G | 702 s |
  | vscode, by time | 14.29 GB | 55.47 GB | 2,630 G | 860 s |
  | vscode, by time, no savepoints | 12.61 GB | 76.20 GB | 2,850 G | 1,004 s |
  | vscode, X-32's prototype | 4.78 GB | 44.25 GB | 2,473 G | 730 s |

- **Earlier vscode runs**, elapsed, in turns: as it is 174 and 564 s, by time 220 and 439 s. With a savepoint for each file, 277 and 207 s
  against 187 and 173 s.
- **Graphs.** The version with a savepoint for each file equals the index as it is on nest, n8n and vscode. So does the version in the
  patch, on n8n and vscode.
- **Not explained.** Why it writes three times what the prototype does on vscode. A slow run holds more spans of 2 s, so more commits; that is a
  guess. The large reads suggest that the machine was short of memory for its file cache.
- **Decision.** Not shipped. To try again: a quiet machine, the prototype and the patch in turns, and a limit in files as well as in time.

## 2026-12-24, the first scan of a repository

### X-32 — Fewer commits while an index is built from scratch — promising

- **Question.** A full index commits after every 16 files, in the write pass and in each of the five link passes: 4,476 commits on vscode
  and 5,361 on n8n. What do fewer save, and is the lighter protection of X-29 still needed then?
- **How.** `spikes/s27-first-scan/commits.sh`: a throwaway build that holds one transaction open over several batches of 16. In turns,
  a b c c b a, two runs each, elapsed time. The cache is 256 MiB wherever the journal is in memory.

  | Log kept, as it is today | n8n | vscode |
  |---|---|---|
  | 16 files a commit (today) | 52, 49 s | 155, 156 s |
  | 256 files | 45, 44 s | 139, 135 s |
  | 1,024 files | 39, 40 s | 130, 131 s |

- **One commit for writing and one for linking**, in another session: with the log 41 and 43 s on n8n, 130 and 141 s on vscode; journal
  in memory 33 and 33 s, 109 and 113 s. In that session 1,024 files with the log gave 38 and 41 s on n8n.
- **An earlier session at a higher load**, journal in memory: n8n 72 and 100 s as it is, 40 and 54 s with one commit; vscode 212 and 157 s,
  114 and 115 s.
- **Peak memory**, last session: n8n 0.99 and 0.95 GB as it is, 0.95 and 1.14 GB at 1,024 files; vscode 1.94 and 1.77 GB, 1.59 and 2.04 GB.
- **Graphs** equal to today's, one index compared for 256 files (vscode), 1,024 files and one commit (both repositories).
- **Verdict.** Keep the log and commit less often. The journal in memory would save about 17% more, for a file that a stopped run can damage.
- **Before building.** Another process waits for the open transaction and gives up after 5 s. A commit after a set time and not after a
  number of files bounds that wait: 1,024 files a commit was about 70 commits in 131 s on vscode, one in 1.9 s on average.

### X-31 — Bigger batches, and secondary indexes made late — dropped

- **How.** `spikes/s27-first-scan/groups.sh`, journal in memory and 256 MiB of cache, in turns, two runs each.

  | | n8n | vscode |
  |---|---|---|
  | As in X-29 | 45, 36 s | 201, 305 s |
  | 1,024 files in a link batch | 42, 32 s | 174, 229 s |
  | The same, and three indexes made after the files are written | 35, 35 s | 190, 264 s |
  | The same, and 128 files in a write batch | 56, 51 s | not run |

- A bigger write batch waits for more files to be parsed before it can write. Making the indexes took 0.8 to 1.2 s on n8n and 10 to 20 s
  on vscode. The link batches gain by their fewer commits, which X-32 has without changing the batch.

### X-30 — Another parser: oxc or swc-next in place of tree-sitter — dropped

- **How.** `spikes/s27-first-scan/other-parsers.mjs`, oxc-parser 0.164.0 and @swc-next/core 0.12.0, on 294 vscode files (5,266 KB), median of
  five rounds in turns, tree walked.
- **Speed.** oxc with raw transfer 0.064 ms/KB, without 0.156; tree-sitter with mast's copy of the tree 0.313; the whole of mast's
  extraction 0.628. swc-next is not measured: the script made it read the files as JavaScript.
- **Files with a syntax error**, four short ones: tree-sitter keeps the statements it can read, oxc returned an empty program for all four and
  swc-next threw. A file is often in that state while an agent edits it.
- **Verdict.** Dropped. Extraction runs in threads beside the database work, which is what a first scan waits for (X-29).
- **Kept for the next time.** `parser-boundary.test.ts` holds tree-sitter to the two modules that load it, and
  `eval-suite/compare-engines.mjs` lists what two builds read differently. Tried on a quarter of the files: n8n with two equal builds, no
  difference in 4,910; vscode against a build from before D340, 9 files of 4,165 and 401 calls the older one lost.

### X-29 — Lighter database settings while an index is built from scratch — dropped for X-32

- **Question.** A profiled full n8n index held 69 s of SQL in 117 s, 22 s of it in 5,361 commits, and 47 s of system time. A first index
  protects nothing: if it is interrupted it can be built again. What do `journal_mode = MEMORY` and `synchronous = OFF` save?
- **How.** `spikes/s27-first-scan/settings.sh`, in turns, load 9 to 16, elapsed time. "Cache" is `cache_size` of 256 MiB.

  | | As it is | Memory journal | Memory journal and cache |
  |---|---|---|---|
  | nest | 9.5, 8.2 s | 4.6, 7.0 s | 8.2, 7.4 s |
  | n8n | 142, 58 s | 55, 50 s | 41, 40 s |
  | vscode | 204, 215 s | not run | 169, 202 s |

- **vscode, profiled** with the journal in memory and the cache: 137 s, of which 82 s in SQL. 4,476 commits took 25.5 s, inserting symbols
  22.5 s, chunks 13.9 s, files 4.6 s, edges 2.6 s. The main thread was idle for 10.6 s.
- `synchronous = OFF` alone, with the log kept, gave nest 9.8 and 7.4 s. X-10 found no gain from a larger cache with the log kept.
- **Memory**, peak: n8n 0.80 and 0.97 GB as it is, 1.17 and 1.39 GB; vscode 1.51 and 1.44 GB, 1.57 and 1.52 GB. **Graphs** compared with the
  index as it is, one of each kind: all equal.
- **Why the cache did not help vscode.** With the journal in memory, SQLite walks its page cache after every commit
  (`pcache1TruncateUnsafe`, from `pager_end_transaction`; not with the log). In three 4 s samples that was 14 to 31% of the main thread,
  and a larger cache makes it dearer. Writing the same pages again at each commit was the next largest. Both go by the number of commits.
- **Before building.** Stopping such a run, also with ctrl-C, can leave a damaged file. It has to be built beside the index and moved
  into place when whole.

## 2026-12-24, T-21

### X-28 — What a question costs after an ordinary edit

- **How.** `spikes/s26-how-wide/usual-edit.mjs`: a line is added at the end of a file, then "who calls this?" is asked. The build with
  the 2 s limit, one run each, load 10 to 14.
- **Result.** vscode, three files: 0.73, 1.03 and 0.83 s; with nothing changed 0.29 and 0.41 s. n8n: 0.54, 0.48 and 0.62 s; with nothing
  changed 0.38 and 0.22 s. In a profiled run the last vscode edit and the question after it held 0.24 s of SQL together, of which 0.18 s
  removes the old rows and commits.
- **The second question is slower too, if it is asked at once.** `second-question.mjs`, 12 edits each, load 11 to 17, medians. vscode: nothing
  changed 0.40 s, second question at once 0.69 s, a second later 0.36 s. n8n: 0.33, 0.63 and 0.38 s. The likely cause, read in the code
  and not measured: after a run mast walks the folder again in the background to measure freshness, and the two overlap.
- **Decision.** Left as it is. An agent seldom asks again within a second of an answer.

### X-27 — How often does an edit make over a hundred files wait? — almost never, so left as it is

- **Question.** After a changed signature of `joinPath` in vscode a first answer is still short with a limit of 2 s (X-26). Where does the time go,
  and is it worth making faster?
- **Where it goes.** `eval-suite/profile.mjs`, one question with no limit, load 15, one run: 14.1 s for about 220 files. SQL 6.6 s,
  of which 3.6 s deletes, writes and commits rows, 1.3 s of that in one commit for each file; parsing about 1.9 s. Timing every statement slows the run.
- **How often.** `spikes/s26-how-wide/how-wide.mjs`, the last 200 commits of each, edits that change something others see:

  | | Edits | Files affected by one, median | Largest | Over 100 |
  |---|---|---|---|---|
  | vscode | 156 | 1 | 76 | 0 |
  | n8n | 261 | 1 | 866, then 44 | 1 |

- **The text of a signature.** It counts as a change even when no link depends on it. With `HIDE_SIGNATURE=1`, over 60 commits: vscode 56 files
  to 54, n8n 260 to 249. Not worth the risk of a link that depends on it after all.
- **What this does not show.** The index is of the newest commit, so users of a name that was removed are not counted, nor are the files that
  name a member that was added or removed (T-27). A commit is also not one edit: an agent may pass through wider ones on the way.
- **Decision.** Dropped. The edit of X-26 is a stress test, not a usual one, and its answer says that it is short.

### X-26 — A longer limit on linking for a question — shipped 2026-12-24, 2 s

- **Question.** "Who calls this?" links the waiting files that name the symbol for at most 700 ms. The limit was set to stay under 1 s
  after one edit, when hundreds of files waited. Does a longer one give a whole first answer?
- **How.** `spikes/s25-question-limit/limits.sh`, 27c6091 with the limit at 700, 2,000 and 4,000 ms, in the order a b c c b a, on vscode. The signature
  of one method of `resources.ts` changes, that method is asked about at once, then `ExtUri.basename`, which did not change; then the same with the edit undone.
  So each figure is of four answers. Load 11 to 21: the counts can be trusted more than the times.
- **Result.** Every answer that was short said so.

  | Asked | 700 ms | 2,000 ms | 4,000 ms |
  |---|---|---|---|
  | `extname`, 48 callers | 15 to 25 found, 2.1 to 4.9 s | 48 in all four, 2.8 to 6.1 s | 48 in all four, 3.2 to 5.8 s |
  | `basename` after it, 474 callers | all found, 3.5 to 16.6 s | all found, 0.5 to 0.9 s | all found, 0.4 to 0.8 s |
  | `joinPath`, 410 callers | 89 to 108 found, 3.6 to 4.6 s | 144 to 211 found, 6.0 to 8.7 s | 197 to 275 found, 7.2 to 14.9 s |
  | `basename` after it | all found, 1.6 to 3.0 s | all found, 6.6 to 8.9 s | all found, 6.1 to 17.1 s |

- **Reading.** 2 s is enough when some tens of files wait, and the next question is then quick. When more than a hundred wait
  no limit tried is enough, and both questions take longer. 4 s gains nothing over 2 s in the first case.
- **n8n, 700 against 2,000 ms** (`n8n-limits.sh`, order a b b a, load 12 to 20), two edits to `packages/workflow/src/utils.ts`, then
  `jsonParse`, which did not change. Four answers a cell again; `jsonParse` was whole in all sixteen.

  | Asked | 700 ms | 2,000 ms |
  |---|---|---|
  | `deepCopy`, 81 callers | 36, 67, 81, 81 found, 0.9 to 1.9 s | 81 in all four, 0.9 to 2.7 s |
  | `updateDisplayOptions`, 152 callers | 98, 152, 152, 152 found, 0.9 to 3.5 s | 152 in all four, 0.8 to 2.0 s |

- **Decision.** 2 s, by the user, who accepted that some questions straight after an edit then take more than the 1 s agreed for T-9.

### X-25 — Linking only the files that name a class field that changed — dropped, too little to gain

- **Question.** After T-27 a change to a class's or interface's recorded fields still links every user of it again. What would narrowing save?
- **How.** `spikes/s24-changed-fields/field-edits.mjs`, last 60 commits, declarations of which only the fields changed. Users come from
  an existing index, with those of the members and of the classes below.
- **Result.** vscode, 207 edits: 24 such declarations, 13 with users, 36 files linked again, 2 of them contain a changed name. n8n, 456 edits:
  25, 17, 98 and 9. The largest single case is 36 files (`InstanceAiContext`).
- **Why dropped.** That is under one file an edit. A file can also depend on a field without naming it, so the rule would need more
  exceptions, each a way to leave a wrong link.
- **Not counted.** Declarations the index does not hold, and edits that changed the fields and something else of the same declaration.

### The gate on Linux — passes

- `node eval-suite/gate-snapshot.mjs --linux`, Node 24 in Docker, 4 CPUs and 4 GB, on 673581a: 249 files, 3,984 tests, all passed, 331 s for the tests.
- The two runs before it, with other containers on Docker's 8 cores, failed on time limits only. One cause was not load (D345).

### X-24 — When a file has a parse error, which of its top-level calls can be trusted — shipped 2026-12-24 as D340

- **Question.** One parse error anywhere hid every top-level call of a file. How many calls is that, and can they be given back safely?
- **How many** (`spikes/s23-unreadable-code/lost-calls.mjs`, tests included): n8n 86 files and 653 calls, vscode 41 and 297, nest 2 and 5.
- **Rule.** Refuse only when the error is at the top level, a brace is missing, or an error holds an unpaired brace. Gives
  back 648, 107 and 5 calls. The rest on vscode are in files with an error at the top level.
- **Can it be wrong?** `leak-fuzz.mjs` breaks one token inside a body of a real file (non-test files of n8n and nest, two seeds, 9,600 breaks,
  6,310 unreadable) and asks the extractor who makes each call: none moved from a declaration to the file.
  The first version of the rule missed a tree whose root is the error; the fuzz found it.
- **A first fuzz was wrong**, not the rule: it compared calls by their text, which changes when a callback inside is broken.
- **Not checked.** Whether the calls given back resolve to the right function; they go through the same resolver as others.

### X-23 — Linking only the files that use a member that was renamed, added or removed — shipped 2026-12-24 as T-27

- **Question.** After T-26, renaming a member of a class still links nearly every user of its file again. Why, and can it be narrowed?
- **Why: two causes, and removing one alone gains little.** (1) The rules for importers cut `Class.member` to `Class` and
  queue every file that declares or imports it, or a class below it. (2) The edge that says a class has a member
  was filed under the class in the face, so one renamed member made the class and all its members count as changed.
  Filtering (1) alone: 1,188 files to 1,120. The first guess at (2), that `implements` was the cause, was wrong.
- **Prototype** (`spikes/s22-changed-members/prototype.diff`, on fa417b3). A changed member counts only for files that contain
  its name, and the edge is filed under the member. The text is read from disk and trusted only when its hash is the
  indexed one; otherwise the file counts. Members that code reaches without naming them, `constructor` and `then`, count for the whole class.
- **Two holes, found and closed.** `const open = box.open.bind(box)`: a file calling `open()` never names the member
  when the constant is called something else, so importers of bound constants are followed (found by `only-tie.mjs`). `await x` calls `then` (found by
  mast's own `awaited-receiver-edges.test.ts`).
- **A check that proved too little.** `member-grid.mjs`, 66 edits, passed even with a filter that rejected every file: its files had
  other ties to the class. `only-tie.mjs` uses files whose only tie is one call, and counts files that go from no link to one, so it can fail.
- **How common.** `member-edits.mjs`, last 60 commits, edits to a file that add, remove or rename a member: vscode 24 of 207, n8n 29 of 456. Edits
  that change a class's or interface's recorded fields and no member: 26 and 33. Those still link all users of the class again; not attempted.
- **Time.** Renaming `extname` in `resources.ts` on vscode, command line, load 33 to 46, so elapsed times settle nothing.
  Files linked again 1,188 to 63; user CPU 47 to 74 s before, 8.1 to 9.2 s now (three runs). The first edit to a file whose face was stored by an older build links all again, once.
  Undone, the graph equals the original.
- **Checks of the final prototype, all equal to a full index.** Replays: mast 100 commits, 12,663 rows; n8n 60, 495,163; vscode 40,
  1,700,996. 402 generated sequences (seeds 100-300, 1000-1200). `member-grid.mjs`, 66 edits there and back, run again after the fix for `then`.
  mast's own suite: 3,832 passed and 2 failed, both in `stopped-while-linking.test.ts` (a 60 s limit under load, and its clean-up). That file alone passes.
- **Questions to a running server** (`s21/ask-change.mjs`, vscode, shipped prototype prototype shipped, load 14 to 17), straight after the method
  `extname` of `resources.ts` was renamed. None of the three asked about changed. Callers found, and time:

  | Asked | Settled | Shipped | Prototype |
  |---|---|---|---|
  | `ExtUri.basename`, first | 474 | 46 and 85, in 12.1 and 5.7 s | 474 and 474, in 4.0 and 3.9 s |
  | `ExtUri.joinPath` | 410 | 70 and 147, in 4.9 and 1.5 s | 410 and 410, in 0.7 and 2.7 s |
  | `ExtUri.isEqual` | 1,265 | 157 and 244, in 3.4 and 1.8 s | 1,265 and 1,265, in 1.4 and 1.8 s |

  Files waiting after the first answer: 1,001 and 969, against 27 and 42. The shipped answers say they are incomplete.
- **Two results thrown away.** Two copies of the timing script ran on one index at once. A first server run asked for `basename`, a constant,
  which has 0 callers at any time: it showed nothing about completeness, and led to D341.
- **The shipped build (d9b2a45), all equal to a full index.** n8n 60 commits, 495,170 rows; vscode 40, 1,701,055; 402 generated
  sequences (seeds 100-300, 1000-1200). mast 100 commits, 12,663 rows, on
  27c6091, which also holds the fix for D342.
- **The same questions to the shipped build**, one run, on a loaded machine: 474, 410 and 1,265 callers after the rename, in 4.4, 7.8 and
  6.6 s, with 42, 28 and 1 files waiting. The times are longer than the prototype's and settle nothing at that load. Straight after
  the rename was undone, `ExtUri.basename` took 12.0 s and found 473 of 474, with 1 file waiting, and said so.

### X-22 — Linking only the files that use what changed — shipped 2026-12-24 as T-26

- **Question.** When an edit does change what others see, every file with a link into it is linked again. How many of
  them have a link to the declaration that changed, or to its class or another member of it?
- **How.** `spikes/s21-changed-names/changed-names.mjs`, last 60 commits, links as in the index of the newest one.
- **Result.** vscode: 33 such edits, 610 files linked again, 97 of them use what changed. n8n: 69 edits, 418
  files, 228. For `languages.ts` on vscode it is 2 of 123.
- **What this does not show.** These are upper bounds on the saving. A name that was removed or renamed is gone from the newest index,
  so its users are not counted. Nor are files that only read the declaration on the way to
  another one (`chain_reads`), or that reach it through a parent class. A build has to link those too.
- **Counted again with those** (`affected.mjs`), in an index from before the commits. By member, so that a changed method
  affects its own users and a changed class line all of it: vscode 603 files to 54 (32 edits), n8n 406 to 260 (67). By
  whole class: 181 and 277.
- **Prototype** (`prototype.diff`, on 0612ac4). Each entry of a face also says which name it is about. Links to names whose
  entries are all still there are put back; users of the others are queued, by every table that points at a row. A
  changed parent or re-export counts for the whole file.
- **A hole, found by the equivalence tests and closed.** With `export { a as b }` a caller of `b` has its edge
  on `a`. When `b` moved to `c`, only `b` had changed, and nobody was recorded as using it. The recorded target is not
  always the name a caller went through. Re-exports and renamed exports therefore count for the whole file.
- **Looking for more of that kind.** `grid.mjs`: 29 files that each reach the declarations of one module another way, and two behind a subclass, 89 edits to one
  declaration each, there and back: 178 comparisons with a full index, no difference. 620 files linked again, 2,713 by the
  shipped code. It can fail: with `chain_reads` left out of the lookup, 4 of the 60 tried differ.
- **Other checks.** The 38 edits of X-21 and 402 generated sequences (seeds 100-300, 1000-1200) equal a full index. So do the
  replays: mast 100 commits, 14,072 rows; n8n 60, 495,163; vscode 40, 1,700,996.
- **Time**, vscode, one edit to `resources.ts` from the command line (`time-change.sh`, old new new old, load 11 to 17). Undone, all equal the original.

  | Change | Shipped | Prototype | Files linked again |
  |---|---|---|---|
  | Signature of `extname` | 29.9 to 31.6 s | 3.5 to 4.7 s | 1,123 to 40 |
  | Signature of `joinPath` | 28.9 to 37.5 s | 6.8 to 8.9 s | 1,123 to 220 |
  | A method renamed | 38.6 to 41.4 s | 37.3 to 38.8 s | 1,190 to 1,188 |

- **No gain when a member goes or is renamed.** An older rule, separate from this one, links every importer of a class whose members changed.
- **Tests.** 5 existing ones fail: each expects users of an untouched declaration to be queued. The one that stopped before
  its comparison with a full index passes it.
- **Changed for the build.** A face now starts with its layout: one of the old layout can be as long as two
  entries of the new, and would then have kept every link. A name counts as changed with any name around it, not only the first.
- **Questions to a running server** (`ask-change.mjs`, vscode, old new new old, load 12 to 26). "Who calls this?" straight
  after the signature of `extname` changed, then about `basename`, which did not:

  | Question | Before | Now |
  |---|---|---|
  | `extname`, 48 callers | 5.9 to 9.6 s, 16 found, 29 files that name it left | 1.9 to 3.0 s, 25 found, 17 left |
  | `basename`, 474 callers | 1.9 to 2.0 s, 97 found, 278 left | 2.7 to 3.0 s, all found, 0 left |
  | `basename` after the edit was undone, 6 s later | 1.9 to 2.0 s, 76 to 102 found | 0.4 s, all found |

  The answer still says how many files are left. Of the 40 files to link, the first
  question leaves 17: it links for 700 ms at most (`WAITING_FILES_BUDGET_MS`), a limit set when hundreds waited. Not tried: a longer one.
- **The shipped code, checked again.** Real commits replayed one at a time, then compared with a full index: mast 100
  (12,663 rows), n8n 60 (495,163), vscode 40 (1,700,996), no row different. 402 random edit sequences pass (seeds 100-300
  and 1000-1200). The command-line times above are the prototype's; they were not taken again.
- **The tests, tried on eight broken versions.** The 89 edits are now tests. Caught: old layout accepted, `chain_reads` left out, only the
  exact name compared, a re-export counted by name, every link kept (by a test added for it), and the code before. Not caught: `member_types`
  left out, and a parent counted by name. Other rules cover both today; they stay as a second guard.

### X-21 — Keeping the links into a file whose outward face did not change — shipped 2026-12-24 as T-25
- **Idea.** Re-writing a file deletes the links into it, so every file that holds one is linked again. When
  everything other files can see of it (declarations, what they are made of, re-exports; not bodies or
  lines) is still there, put the links back by kind and name, as D326 does for stored types, and queue
  nobody. A new table `file_faces` holds a hash per outward fact; an index without it behaves as before.
- **Not the idea rejected in June** (keeping row ids), though it has the same aim. `--checker` results, one
  reason then, are now cleared by every write.
- **How often it applies** (`spikes/s20-keep-links/face.mjs`, last 60 commits, edits to files others link to).
  vscode 71 of 104 edits, 63% of the files that would be linked again; n8n 94 of 163, and 57%.
- **A narrower name filter would not help.** Of 371 waiting files with `basename` in their text, 289 call it.
- **One edit to `resources.ts`, command line, one run each.** 26.6 s and 1,188 files linked again without, 2.6 s and
  38 with. The two graphs are equal, 500,654 links.
- **`resources.ts`, then `agentService.ts`, then who calls `ExtUri.basename`** (`pair3.mjs`, same build with the change
  off and on, two runs each in turns, load 4 to 5). 3.06 and 2.87 s with 245 files naming it unlinked; 1.31 and
  1.41 s with none. Server memory 1,304 and 1,277 MB; 760 and 767 MB.
- **First try had no effect in the server.** After an interrupted run, the check for changed classes ran before
  the file's own types were back, took all of them for dropped, and queued about 1,000 files. Linking such a
  file in the first pass fixes it. Today's code has the same order, hidden because those files are queued anyway.
- **Accuracy.** `eval-suite/replay-check.mjs` with the prototype, real commits indexed one at a time and then compared with
  a full index: mast 100 commits, 13,718 rows; n8n 60, 481,178 rows; vscode 40, 1,689,210 rows. No difference in
  any. `spikes/s20-keep-links/attack.mjs`, 21 edits made to turn a kept link wrong: all equal to a full index,
  10 of them edits that do change the caller's answer.
- **Tests.** 35 failed, not the 25 first counted, which left out `src/mcp/tools`. Each was read: all but the
  table inventory used a body edit to put files on the waiting list, and now change a declaration.
- **17 more edits, that add something,** since an addition counts as no change: equal to a full index, all 17.
  All 38 are now cases of `links-kept.test.ts`.
- **What the prototype had wrong.** Its face held the file each specifier leads to, which changes when another
  file is created or deleted, so the stored face went out of date without its file being written. The links were
  still right in every case. Found by adding the face to the dumps the equivalence tests compare: 47 tests
  failed. The face now depends on the text of the file only.
- **The final code, timed.** Same two edits and questions, the build before and the final one, two runs each in turns,
  load 5.6 to 6: 3.3 and 3.2 s with 251 files naming the function unlinked; 2.1 and 2.2 s with none. Server memory 1,387
  and 1,312 MB; 868 and 873 MB. The prototype, run again beside it, also took 2.1 s, so the 1.3 to 1.4 s
  above was a faster moment, not faster code. With the edits undone, the index equals the original.
- **Still slow.** Taking a declaration away again, even one nobody uses, links all users of the file again: 29.7 s
  and 1,415 files for those two edits undone.
- **The final code, replayed.** The same commits, faces compared too: mast 14,011 rows, n8n 495,163, vscode
  1,700,996. No difference.
- **An index built before the change** (nest) opens without a rebuild. The first edit to a file with 120 users linked
  them again and stored its face; the second linked none, 603 ms and 80 ms. The result equals a full index.
- **The final code, generated edits.** 201 random edit sequences (`MAST_GENERATED_SEEDS=100-300`) equal a full index.
- **Cost.** Index 0.5% larger on vscode; one full index took 113 s, from 110 s.

## 2026-12-23, T-21

### X-20 — The benchmark again, after T-19 to T-23 — faster everywhere
- **Setup.** `eval-suite/benchmark.mjs` on commit `0eb29fb`, three runs of each repository, one after the other. Other
  programs used 1 to 3 of 12 cores; the first run had 1.5 to 5, so part of the gain may be the quieter machine.
- **Full index.** nest 3.6 → 2.5 s, n8n 75 → 38 s, vscode 226 → 110 s. Peak memory on vscode 2.6 → 2.0 GB.
- **Index on disk.** 18 → 15, 441 → 352 and 1,382 → 1,121 MB; this does not depend on load.
- **Search right after an edit, median / slowest of 10.** nest 170 / 310 → 50 / 86 ms, n8n 611 / 759 → 443 / 503 ms,
  vscode 1.1 / 7.2 s → 0.50 / 0.96 s.
- **"Who calls this?" straight after `resources.ts` and then `agentService.ts`, vscode, three runs** (`spikes/s14-after-an-edit/pair3.mjs`).
  3.1, 2.9 and 2.8 s, against 9.9 to 10.4 s before. Not complete: 251 files naming the function were still waiting,
  239 when it was asked again, and the answer reports the count. This is the next thing worth working on.
- A run started earlier the same evening was thrown away for vscode: a Rust build on the machine took up to 8.6 cores.

### X-19 — Does starting mast through `npx` slow its answers? — no; it can slow the start
- **Why.** A committed `.mcp.json` that runs `npx -y @spikedpunch/mast@<version> serve` works in a new worktree with
  nothing installed. The question was whether it delays queries.
- **Setup.** `spikes/s19-npx-start/npx-cost.mjs`: published 0.6.0, the same files each way, a nest worktree, two runs
  each in the order a b c c b a, load 10 to 14. Every answer checked, 866 KB of them in each run.
- **150 questions.** Direct: median 28.1 and 29.7 ms, p95 35.7 and 39.2. `npx`: 28.0 and 30.1, p95 36.6 and 44.4.
  `npx --offline`: 28.4 and 30.9, p95 32.8 and 41.6. First question 326 to 376 ms for all three.
- **Until ready.** Direct 0.56 and 0.64 s; `npx` 7.0 and 8.4 s; offline 6.4 and 6.9 s.
- **Where that goes.** npm reads every globally installed package first, and this machine's global folder is slow to
  read. `--version` three times each, in turns: 6.2, 5.4, 6.0 s; with an empty global folder 0.80, 0.68, 0.67 s.
- **Memory.** `npx` stays running beside mast: 349 to 526 MB for the two together, 201 and 210 MB for mast alone.
  Not measured with an empty global folder.
- **Nothing was left running** after the client closed, in any run.
- **Not measured.** The first download on a normal connection beyond one run (14 s), Linux, Windows.
- **Trap.** A first version of this test had no index to answer from and looked the same. Check the answers.

### X-18 — Read the index file through when the first question arrives — kept, for large indexes
- **Why.** In X-17 two questions made the same 29,400 SQL calls, in 5.1 s and in 1.3 s. A copied index, which is what
  a new worktree gets, starts with nothing of it in memory.
- **Trial**, vscode, index of 1.2 GB, order cold, warm, warm, cold, load 8 to 12, with the SQL timer loaded. File read
  through beforehand (0.26 s): first question 3.7 and 3.8 s, from 5.2 and 4.9 s; second 1.8 and 1.7 s, from 2.2 and 2.4 s.
- **As built** (`first-questions.mjs`), four each in the order a b b a a b b a, a fresh copy and a new server each time,
  the edit and the question sent before anything else, so the read runs beside the question:
  - vscode, load 7 to 13. First callers 9.4, 6.4, 6.6, 6.0 s before; 5.5, 6.2, 5.1, 5.3 s after. The search after it 1.14,
    0.75, 0.80, 0.95 s; 0.69, 0.73, 0.61, 0.59 s. The next two callers: no clear difference (means 3.8 and 3.6 s).
  - n8n, 366 MB, load 8 to 12. First callers 2.8, 1.8, 1.8, 2.0 s before; 2.8, 2.0, 1.9, 1.6 s after: no effect found.
- **Not measured.** An index pushed out of memory by other programs later in a session: it is read once per server.
- **Trap: never read or copy `graph.db` inside a process that has it open.** Closing any handle on a file drops every
  POSIX lock the process holds on it. `dropped-locks.mjs`, on macOS with SQLite 3.53.2: after `copyFileSync` or a read,
  the lock on `graph.db` is gone, and none of the three things tried by another process did damage. After a recursive
  copy of the folder, which takes `-shm` too, another process that closes the index deletes the live log, and a later
  write reports success and is seen by nobody. mast copies in this way only the index baked into a Docker image, which
  nothing has open; the copy for a worktree leaves `-shm` out. The read is therefore made by a process of its own.

### X-17 — What could writing only the changed links save? — dropped before building
- **Setup.** `relink.mjs`, T-5e build, vscode, four edits with 6 s between them, load 10 to 14, one run.
- **Results.** Deleting from and inserting into `edges` took 291 of 7,955 ms, 578 of 8,897, 460 of 4,447 and 205 of
  2,093. All commits of the question, whatever they write, took 950, 461, 272 and 142 ms.
- **What it showed instead.** Questions 2 and 4 made 29,451 and 29,440 calls, in 5,072 and 1,263 ms. That led to X-18.

### X-16 — One commit for a batch of files, as built for `mast index` (T-5e) — kept
- **Why.** X-11 found it with a throwaway build, in runs side by side; X-15 then showed that such runs hide elapsed
  time. This is the built change against the build before it (`f82e4ac`), in turns, with `spikes/s17-one-commit-per-batch/turns.sh`.
- **What differs from X-11.** Only a build with no finished index under it is grouped, writing and linking alike. There
  is no savepoint for each file: when one fails, the batch is undone and each of its files written by itself.
- **nest, full index**, four each, order a b b a a b b a, load about 8, a large deletion running throughout: 3.6, 3.6, 3.7,
  3.5 s before; 2.6, 2.9, 3.2, 2.9 s after. System time 1.7 to 1.8 s and 1.2 to 1.5 s.
- **n8n, full index**, two each, order a b b a, load about 6: 48.0 and 54.7 s before; 41.2 and 40.8 s after. System time
  19.3 and 23.9 s; 14.9 and 16.2 s. User CPU 59.5 and 61.3 s; 56.6 and 57.7 s. Peak memory 1,125 and 1,246 MB; 1,032
  and 1,313 MB.
- **Graphs** are equal on both.
- **Not measured.** vscode; writing and linking apart; a full run over a finished index, which is not grouped.

### X-15 — The text index reading `chunks`, in the whole of mast (T-22) — smaller, not faster
- **Why.** X-14 found it on bare tables; this is the built change against the build before it (`ef8a2d1`).
- **Size of `graph.db`.** nest 19.1 to 15.8 MB, n8n 462.7 to 368.8 MB, vscode 1,449 to 1,175 MB: 17 to 20% less.
- **Answers.** Graphs equal on nest and n8n. Whole searches identical, scores and snippets included: nest 205 of 205,
  n8n 151 of 151 (after 111 files were written again and put back), vscode 61 of 61. The integrity check passes on
  n8n and vscode after the edits.
- **Time: no gain found.** Load 9 to 26 throughout.
  - Full index. nest, three each in turns: 3.80, 2.68, 2.63 s before; 3.38, 2.58, 2.95 s after. n8n at the same
    time: 197.7 and 196.8 s, user CPU 86.1 and 86.1 s.
  - 131 n8n files written again, in turns: 4.80, 4.58, 3.97, 4.82 s before; 4.73, 4.32, 5.05, 4.89 s after. User CPU
    5.3 to 5.6 s and 5.5 to 5.9 s.
  - Callers after an edit on vscode, four in a row, twice in turns: 6.5 3.0 4.4 4.4 and 3.7 3.7 3.3 3.2 s before;
    7.7 5.3 6.1 3.8 and 3.3 2.8 3.0 3.2 s after. The order of the pair decides which looks better.
- **Why X-14 did not carry over.** Not measured. X-14 timed only the text-index writes, which are a small part of
  what mast does for a file.
- **Trap.** Two builds started together ended within milliseconds of each other on n8n, three times: most likely
  they wait for the same disk. That comparison shows CPU, not elapsed time. `rewrite.sh` takes turns.

### X-14 — A text index that reads the `chunks` table (FTS5 external content) — led to X-15
- **Why.** Every chunk's text is stored twice: 92.8 MB in `chunks` and 89.6 MB in `chunk_fts`'s own copy, of the
  441 MB n8n index.
- **Setup.** `spikes/s15-text-index/ftsext.mjs`: 15,000 n8n chunks, load about 15. One run, with four rounds of
  writing 113 files again, alternating which goes first.
- **Results.** 347 of 347 queries equal in rows, order, score and snippet; the integrity check against the table
  passes. Size of table and index 71.6 to 56.2 MB. Writing again: 1,006, 1,316, 844 and 661 ms with its own copy;
  258, 1,003, 267 and 155 ms without. First write 4.5 and 3.2 s. Query time equal.
- **It needs** a stable integer key on `chunks`, and the old text handed over when a row is deleted, before the
  `chunks` row goes. A wrong hand-over corrupts the index silently, so a test has to run the integrity check.
- **Not measured.** The whole of mast with it: these are bare tables.

### X-13 — A text index without any copy (FTS5 contentless, `contentless_delete`) — rejected
- **Setup.** `ftsopt.mjs` and `ftsdiff.mjs`, SQLite 3.53.2.
- **Results.** `chunk_fts` 239 to 162 MB and `identifier_fts` 51 to 22 MB. Fresh, all queries are equal. After a
  tenth of the files were written again, 207 of 347 scores differ and 8 orders.
- **Why.** The stored row count, which bm25 uses, is not reduced by a delete: 16,433 against 15,000. `optimize`
  does not mend it. An index that has seen edits would rank differently from a full one. It cannot give the
  snippet either.

### X-12 — Would another local database suit mast better? — no, by reasoning; not benchmarked
- **Needs.** Many tiny lookups, small frequent writes, text search, several processes on one file, no server.
- **Measured here.** Common lookups take 3 to 7 microseconds. SQL was 1.15 s of a 2.56 s question after an edit
  (X-07), so an instant database would save under half of it.
- **From general knowledge, not tested.** DuckDB is built for scans and not for several writing processes; LMDB
  and RocksDB have no queries or text search; Tantivy would be a second store that can disagree with the first
  after a crash (ADR 006 is why there is one). The spec records that SQLite replaced KuzuDB.
- **Look again if** questions start following long call chains, or repositories are many times vscode's size. Try
  the graph in memory with SQLite on disk first.

### X-11 — Fewer commits: files grouped when written and when linked — open, promising
- **Found by** sampling a full n8n index: the main thread was in `pwrite` for 34% of samples and `fsync` for 10%.
  A file is one commit when written; when linked there is no transaction, so each insert and delete is one.
- **Setup.** A throwaway build of ef8a2d1. Writing: one commit for each batch of 16 files, a savepoint for each
  file. Linking: one commit for each file, or for each batch of 16.
- **nest, full index**, two rounds, load rising to 23, user CPU: as it is 5.6 and 6.0 s; linking by file 6.1 and
  6.0; linking by batch 5.7 and 5.9; writing by batch 5.3 and 5.5; both by batch 5.1 and 4.2.
- **n8n, full index**, one run side by side: 82.5 s as it is and 73.9 s with both by batch; system time 37.9 and
  32.3 s; user CPU 70.7 and 70.0 s; peak memory 1,064 and 1,177 MB. All graphs are equal.
- **Inside a server it fails.** The same build answering `mast_callers` after an edit on vscode stopped with
  "cannot start a transaction within a transaction" and "database is locked", and answered from stored rows. Its
  times there mean nothing. Only the standalone `mast index` can use it.
- **Before building.** Writing by batch is unsafe inside a server (T-5e). Linking by batch holds SQLite's write
  lock for longer, so the effect on a question that refreshes one file meanwhile has to be checked.

### X-10 — A larger cache, or memory-mapping, for a full `mast index` — dropped, no effect
- **Question.** A full n8n index uses 37 to 57 s of system time. Is it SQLite reading pages back through its
  default cache of 16 MB? s08 had answered for the server only; E1-AB in `FINDINGS.md` found about 2%.
- **Setup.** Build ef8a2d1, three full indexes side by side, load about 16, the existing `mast index` flags.
- **Result.** Default 153.5 s, system 56.9 s, peak 817 MB. `--cache-size-mib 256`: 159.3 s, 59.3 s, 1,265 MB.
  `--mmap-size-mib 1024`: 145.5 s, 57.1 s, 976 MB. All three graphs are equal.
- **Verdict.** System time did not move, so it comes from something else.

### X-09 — A larger SQLite log before it is copied back (`wal_autocheckpoint`) — dropped, no effect
- **Question.** Commits are 0.14 to 0.2 s of a question after an edit. SQLite copies its log into the
  database after every 1,000 pages (4 MB), inside whichever commit crosses that. Would less often be faster?
- **This was a repeat.** s04, s06 and s08 had each tested it with the same answer, and only ADR 013, which
  calls it untried, was read first. That is why this log exists.
- **nest, full index**, three runs each, load 17 to 21, user CPU: 4.6 to 5.1 s at 1,000 pages, 4.4 to 5.6 s
  at 4,000, 4.4 to 5.8 s at 16,000. No effect; its database is small.
- **n8n, full index**, side by side, one run each: 99.7 s at 1,000 pages and 96.8 s at 16,000; user CPU 76.7
  and 78.4 s, system 39.3 and 37.0 s. The graphs are equal.
- **vscode, after an edit**, alternating, load 17 falling to 9: at 1,000 pages 6.2 3.6 3.2 and 4.8 2.9 2.6 s; at
  16,000 pages 4.5 2.8 2.4 and 4.2 3.3 4.2 s. All with 0 left unlinked. The ranges overlap.
- **Verdict.** 3% on one pair is within the noise, and the log would grow from 4 to 64 MB for each index.

### X-08 — Faster full-text deletes on the first edit — dropped
0.4 s of the first question on vscode. The delete already goes by row range, so what is left is reading
those rows from disk once per session. Nothing to gain by changing the query.

### X-07 — Where a question after an edit spends its time now — informs what is next
Build ef8a2d1, vscode, third edit, load about 20. 28,836 queries, 1.15 s of SQL in 2.56 s. The largest: commits
215 ms, edge inserts 155, edge deletes 147, import inserts 82, chain-read inserts 75, member-type deletes 57.
The CPU profile is flat. Repeated lookups are no longer the cost; writing is.

### X-06 — Copying the syntax tree into plain objects — kept
Extraction takes less than half the time, with identical output for 27,476 files. Numbers and the one known
difference are in `spikes/s13-copied-tree/RESULTS.md`. Answers after an edit, build before and after,
alternating, load 16 to 18: before 11.0/10 13.3/0 8.0/0 and 7.4/10 7.7/10 15.9/0; after 9.1/10 5.3/0 4.4/0 and
10.8/10 8.1/10 9.7/0. The ranges overlap, so elapsed time does not settle it. Later runs of the new build alone:
5.6/0 3.7/0 3.0/0 and 5.1/0 3.0/0 3.1/0.

### X-05 — One tokenizer per process — kept
The tokenizer package builds a new one for each count. 304 texts: 7,814 ms before and 601 ms after, no count
different. Every tool answer saves at least 24 ms.

### X-04 — Not counting every chunk on each run — kept
0.17 to 0.25 s of each question on vscode. An incremental run now adjusts the stored number, and status counts
the table. After four edits and an incremental run the stored number was 239,241, equal to the table.

### X-03 — Remembering lookups within one locked batch — kept
Queries for one question went from 68,174 to 29,860 and process CPU from 2.7 to 2.1 s. The memory is emptied
when a batch ends, since another process may write between batches. vscode after four undone edits equalled
the index before them: 500,654 edges, 128,838 imports, 104 star rows, 194,962 symbols, 0 different.

### X-02 — Reading class parents only for the files touched — kept
Replaced reading every parent edge in the graph, and made the index added for that read unnecessary, so it
was removed before any release. `whole-table-reads.test.ts` fails if a query scans a table again.

### X-01 — What extraction spends its time on — led to X-06
1.7 to 2.2 ms per KB whatever the size of the file, so nothing in it grows faster than the file. Parsing is
0.078 ms per KB. Calls into the tree-sitter binding were 30 to 33% of the CPU and garbage collection 23%.

## Before this log

| What was tried | Result | Verdict | Where |
|---|---|---|---|
| Copying the main checkout's index into a new worktree | Same graph as a full index on n8n and vscode | kept | s08, s10 |
| Reading each node through the binding once | vscode extraction 22.6 to 13.0 s | kept, replaced by X-06 | s04 |
| Letting the question choose which files to link | 40 of 40 and 31 of 31 symbols right; median 0.87 s on n8n | kept | s05, s07 |
| Compiling each SQL text once | n8n changed files about 15 to 13 s | kept | s06 |
| Parsing in four threads | n8n catch-up 46.9 to 23.7 s with the row above; peak memory 1.46 to 1.92 GB | kept | s06 |
| Taking file hashes from git for a new worktree | 13,985 n8n files: 0.9 to 1.4 s from git, 25 to 26 s reading them; all hashes agree | kept | s08 |
| Answering a search before linking | Kept, though it did not meet the 10 s limit alone | kept | s09 |
| Preparing recent worktrees in the background | First question on n8n from refused at 10 s to 0.9 and 1.1 s | kept | s10 |
| An index on declaration names | One word 52 to 13 ms, first read 1,206 to 17 ms | kept | s11 |
| Walking the tree once per question | n8n median about 0.65 to 0.41 s | kept | s11 |
| Letting a search interrupt linking (T-19) | vscode slowest search 7.0 to 1.6 s; the callers question after it takes longer | kept | `TASKS.md` |
| Keeping parsed records of files that re-export (T-20) | 0.96 s of parsing saved per edit | kept | `TASKS.md` |
| TypeScript 7 behind `--checker` | n8n 94 to 103 s down to 41 to 44 s | kept | s12, ADR 025 |

**Profiling trap.** `node --cpu-prof` can hang the extraction threads as they start (s10). Profile the main
thread through the inspector instead, as `profmain.mjs` does.

Experiments older than ADR 024 are in `FINDINGS.md`, which lists the refuted hypotheses.
