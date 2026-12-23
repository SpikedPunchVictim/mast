# s06 — indexing the changed files

A first query waits for this step whatever it asks. n8n, 50 commits behind: 251 files written, 120
resolved again, no time given to other repairs. One machine, other programs running, one or two runs
per row, so differences under about 2 s mean little.

## Where the time goes

About 14 s: parsing 4.0 s, writing 4.9 to 6.2 s, linking 3.8 to 4.9 s, walking 0.6 to 0.8 s. Across
those, 372 commits take 1.7 to 2.2 s and compiling 106,967 statements about 1 s.

## What was tried

| Change | Total | Verdict |
|---|---|---|
| None | 13.7, 13.9, 15.5, 16.1 s | |
| One statement kept per SQL text (prototype, no limit) | 12.7 s | taken |
| The same, as built, 256 kept | 13.1, 13.0 s | built (T-5d); graph identical, 469,317 lines |
| `wal_autocheckpoint = 0` | 15.6 s | **refuted**: commits fall from 2.2 to 0.7 s, and about 1.4 s moves to closing the database |

Pragmas are never kept: `busy_timeout` takes effect when SQLite compiles it, not when it runs.

## Extraction in worker threads

The prototype. `parallel-extract.mjs` includes the time to start the threads and compares every result
with the one from the main thread. No result differed.

| Files | Main thread | 4 threads | 6 threads | 8 threads |
|---|---|---|---|---|
| n8n, 388 in the diff (more than mast's scope indexes) | 7.4 s | 2.1 s | 1.9 s | 1.7 s |
| n8n, 1,706 unchanged and waiting | 16.7 s | 5.5 s | 3.8 s | 4.4 s |
| vscode, 1,153 (changed, and one in twelve others) | 37.5 s | 15.0 s | 7.5 s | |
| n8n, 1 | 61 ms | 103 ms with 1 thread | | |

## As built (T-5b), with T-5d

| 50 commits behind | Before | After |
|---|---|---|
| n8n, changed files only | 12.0, 12.1 s (T-5d alone) | 8.5, 7.1 s |
| n8n, everything | 46.9 s (before T-5d) | 23.7 s, graph identical, 470,635 lines |
| vscode, changed files only | 35.6 s (before T-5d) | 26.2 s |
| vscode, everything | 435 s (before T-5d and T-5f, other work running) | 156.5 s, graph identical, 1,669,276 lines |

Parsing is now 0.3 s of the n8n step, because threads work while the main thread writes. In vscode's
step linking takes 14.0 s and writing 8.7 s.

Peak memory on n8n: 0.61 and 0.66 GB to 0.95 and 0.94 GB for the changed files; 1.46 to 1.92 GB for
a full catch-up of 4,302 files (one run each). vscode's full catch-up peaked at 3.07 GB; there is no
figure from before to compare it with.

One edited file on n8n, every repair done before returning: 0.68 s (`start.ts`), 0.92 s
(`user.service.ts`, 14 files resolved again), 23.1 s (`interfaces.ts`, 3,079 resolved again). With
nothing changed, 0.54 s.

## Not checked

The first query end to end; a full index with either change; memory with several worktrees catching
up at once; a machine with fewer than twelve processors.
