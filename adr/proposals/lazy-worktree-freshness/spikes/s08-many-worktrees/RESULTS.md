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
