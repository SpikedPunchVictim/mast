# s08 — a new worktree's first question, and many worktrees in one server

2026-12-23, n8n at 9d9e9bf97e, worktrees 50 commits back: 251 files differ of 13,957. The machine was
in use by other programs (load 7 to 26), so times are given as ranges.

## The hash of every file, from git

`hashcost.mjs`, 13,985 files: reading and hashing them took 24.9 and 26.2 s; `git ls-files --stage`
0.9 and 1.4 s and `git diff-files` under 0.1 s. The hashes agreed for all 13,985 files.

With git asked, the walk phase of the first run took 1.5 to 4.8 s, from 43.2 s. Three test processes
left over from earlier work were using the disk during the 43.2 s and 4.8 s runs.

## The first run after the copy

`first.mjs`: copying took 0.5 to 0.9 s. The run took 13.1, 14.2 and 15.5 s (`cache-ab.out.txt`, the
`default` rows without tests beside them): writing 6.5 to 6.8 s, linking 3.8 to 5.9 s, the walk 1.5 to 2.8 s. **Over the limit
of 10 s for a first question.** The 1,706 unchanged files left waiting are not part of it.

## The seeded graph against a full index

`equal.mjs`, n8n 50 commits back: seeded and caught up in full (251 files indexed, 62 s) against a
full index of the same commit (13,957 files, 284 s). **Identical**: 470,635 lines each, 0 missing,
0 extra. Not repeated on vscode with this build.

## A larger SQLite page cache: not taken

Four runs one after another seemed to show 9.4 to 9.8 s with 256 MiB against 12.9 to 16.3 s without.
Taken in turns, four runs each (`cache-ab.out.txt`), the default was no slower: 13.1, 14.2, 15.5 and
34.7 s, against 20.1, 20.7, 41.4 and 55.2 s with the larger cache. The slowest three ran beside
tests and are no measure of either, but none of the pairs favours the larger cache.
The first result was load falling
while it ran. It agrees with E1-AB, where the cache moved a full index by about 2%.

## Checkpoints and index merges at commit: not tuned

373 commits took 3.4 s of one first run on n8n, about 9 ms each, where a commit of one 20 kB row takes
0.2 ms. `commit-arm.mjs` turned off the automatic WAL checkpoint, the FTS5 automerge, or both, twice
each in the order A B C D D C B A (`commit-arms.out.txt`, load 20 to 35):

| | Time in commits | CPU of the whole run |
|---|---|---|
| Default | 4.2, 5.4 s | 22.7, 23.2 s |
| No checkpoint | 2.6, 2.2 s | 24.6, 23.7 s |
| No automerge | 2.4, 3.4 s | 20.1, 25.7 s |
| Neither | 1.4, 1.5 s | 23.2, 23.3 s |

The commits get cheaper and the run does not. Elapsed times (23.9 to 47.4 s) followed the load and
order nothing. `wal_autocheckpoint` stays untuned, as ADR 013 left it.

## One server, many worktrees

`accept.mjs`, one `mast serve --no-watch`. Single runs, load 20 to 45 from other programs, so the
times are upper bounds and the differences between runs are not a benchmark.

20 worktrees of this repository, 10 commits back:

| | Neither change | Spare work waits its turn | And closing is not waited for |
|---|---|---|---|
| Output | `accept-mast-20-before-turns.out.txt` | `accept-mast-20-turns-only.out.txt` | `accept-mast-20.out.txt` |
| First question, median / longest | 8.4 / 14.3 s | 8.3 / 28.1 s | 7.3 / 10.7 s |
| First questions refused after 10 s | 6 of 20 | 6 of 20 | **3 of 20** |
| Same question again, median | 328 ms | 1,230 ms | 392 ms |
| After one edited file, median / longest | 340 / 903 ms | 1,083 / 2,974 ms | 413 / 733 ms |
| Wrong answers after an edit | 0 of 40 | 0 of 40 | 0 of 40 |

In the last run: no FSEvents stream; 0.07 s of CPU in 10 idle seconds; 37 MB resident when idle; no
`SQLITE_BUSY`; a root outside the repository refused. A first question used 4.2 to 6.0 s of CPU.

3 worktrees of n8n, 50 commits back (`accept-n8n-3.out.txt`, without the last change): **all three
first questions were refused after 10 s**. The script counts 3 of 6 answers after an edit as wrong;
they are the three `MISSING` lines, which are the same refusal and not a wrong answer.

## Again, on the build of commit 96d82b0

2026-12-23, the same 20 worktrees, load 10 to 15 (`accept-mast-20-final.out.txt`). Lighter load than
the runs above, so not all of the difference is the code's.

| | |
|---|---|
| First question, median / longest | 2.3 / 3.1 s |
| First questions refused | **0 of 20** |
| Same question again, median | 97 ms |
| After one edited file, median / longest | 194 / 265 ms |
| Wrong, warned or refused after an edit | 0 of 40 |

No FSEvents stream and no `SQLITE_BUSY`. That run showed 0.47 s of CPU in 10 s called idle, so idling was measured for
longer (`idle.mjs`, `idle-mast-20.out.txt`): preparing the 20 worktrees kept about one core busy for
70 s, and after that each 10 s took 0.00 to 0.29 s, usually 0.01 s. Memory was 279 to 385 MB just
after the questions; what it settles to was not measured again.
