# worktree-index — instruments

M7 of release 0.5.0 (`adr/proposals/release-0.5.0/TRACKER.md`): a git worktree gets a mast of its own without a file watcher per worktree. No decision recorded yet.

## s01 — clone the main checkout's index into a worktree (`spikes/s01-clone-seed/`)

| Instrument | What it does |
|---|---|
| `spike.sh` | On nest-ref: full index, `git worktree add`, `cp -c -R` of the state, incremental catch-up in the worktree from the clone, full index of the worktree; times each. |
| `dump.mjs` | Dumps two state dirs as `eval-suite/replay-check.mjs`'s `linesOf` lines and diffs them. |

Result: `findings.txt`. The cloned-then-caught-up graph equals a full index (0 lines differ of 21,306), but the catch-up took 8.4 s against 6.5 s for a full index, because checkout changes every mtime and the incremental run re-parses every file. Seeding pays only with a content-hash skip, which is not built.
