# s10 — worktrees prepared before anyone asks (T-17)

2026-12-23, commit ff15cd6. Same machine as s08, with other programs running: load averages 12 to 31.
Elapsed times are pessimistic; one run each unless stated.

## First question in a prepared worktree (`prepared.mjs`)

| | mast, 3 worktrees, 10 commits back | n8n, 2 worktrees, 50 commits back |
|---|---|---|
| Index ready after | 5.7, 7.7, 9.8 s | 19.0, 56.0 s |
| First question | 427, 389, 363 ms | 1,090, 884 ms |
| Then "who calls" | 60, 30, 41 ms | 1,024, 670 ms |
| After one edited file | 250, 215, 310 ms | 2,449, 2,412 ms |
| Refused, warned, silently wrong | 0, 0, 0 | 0, 0, 0 |
| Main checkout asked meanwhile | median 125, max 488 ms | median 630, max 1,390 ms |
| Peak memory | 756 MB | 1,443 MB |

Without preparation every first question on n8n was refused after 10 s (s09). The limit after one
edit, 1 s, is **not met** on n8n here; s11 found why, and fixed it. Files were still waiting for their links in the background
at that point (15 s of CPU in the 10 s that followed), so this is not the time on a quiet index.

## Same graph as a full index (`prepared-equal.mjs`)

With a pretended question of 150 ms every 300 ms, so the run paused throughout:
mast 11,840 lines, n8n 470,635 and vscode 1,669,276, 0 missing and 0 extra in all three. Paused 5, 63
and 235 times. Preparing the vscode worktree took 197 s.

## Parsing ahead was thrown away (`timeline.mjs`, `read-ahead-n8n.out.txt`)

One n8n worktree, nobody asking, two runs each in turn. Server CPU until nothing waits:

| | run 1 | run 2 |
|---|---|---|
| Parse 64 files, link until 1 s is up | 124 s | 68 s |
| Parse 16, link 16, until 1 s is up | 58 s | 64 s |

The first run had the higher load. The gain is in the bad case: a slice that links 16 of the 64 it
parsed. When a slice gets through all 64 the two cost the same.

## A trap for whoever profiles this next

`node --cpu-prof` can hang the extraction threads as they start: all four waited for a lock inside
OpenSSL, for good. Starting four threads at once hung in 24 of 105 processes with the profiler and
in 0 of 322 without it, so it is the profiler and not mast.

## Not measured

The cut-off of three days for an abandoned worktree is a guess. `prepared.mjs` was not run on vscode.
